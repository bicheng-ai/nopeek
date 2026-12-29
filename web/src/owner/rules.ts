// What the owner's page makes of an account, without the page and without the chain: what waits, what is missing, what a
// form asks for, what went wrong. An amount counts only when it was decrypted.
import { getAddress, hexToBytes, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import { filePartLost } from '../lost.ts';

const DAY = 86_400; // seconds
const UNIT = 1_000_000n; // 6 decimals, USDC and cUSDC
/** The most one mint gives. All of it is converted, whatever goes to the agent: converting is public, the rest is not. */
export const BULK = 1_000_000n * UNIT;
/** A number of refused tries nobody reaches. The contract has no other way to take a lock off again. */
const NEVER = 2n ** 64n - 1n;

export interface Payment {
  index: number;
  vendor: Address;
  /** Seconds, as every time here. */
  at: number;
  memo: Hex;
  amount: Hex;
  held: Hex;
  releaseAt: number;
  /** AgentBudget.HoldStatus: 0 no hold policy, 1 pending, 2 released, 3 vetoed */
  status: number;
}
export interface Account {
  id: bigint;
  owner: Address;
  agent: Address;
  auditor: Address;
  paused: boolean;
  balance: Hex;
  spent: Hex;
  perPay: Hex;
  perDay: Hex;
  /** What may leave in one window without waiting. */
  free: Hex;
  periodSeconds: number;
  holdSeconds: number;
  windowSeconds: number;
  refused: Hex;
  /** So many refused payments lock the agent out. */
  refusalLimit: Hex;
  payments: Payment[];
  /** Those we know of and that are on the list: the chain has no list to read, only yes or no for an address. */
  vendors: Address[];
  /** The owner's own test money: plain, allowed to be converted, and converted (encrypted). */
  cash: { usdc: bigint; allowance: bigint; sealed: Hex };
  /** The clock of the chain. */
  time: number;
}
/** Every handle that was decrypted. A handle never changes its value. */
export type Clear = ReadonlyMap<Hex, bigint>;

const isSet = (handle: Hex) => BigInt(handle) !== 0n;

/* ---------- money, memos, time ---------- */

/** Exact, or undefined. "1,5" could be 1.5 or 15: not read. */
export function parseMoney(text: string) {
  const found = /^(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!found) return undefined;
  return BigInt(found[1]!.replaceAll(',', '')) * UNIT + BigInt((found[2] ?? '').padEnd(6, '0'));
}
export function money(value: bigint) {
  const rest = (value % UNIT).toString().padStart(6, '0');
  return `${(value / UNIT).toLocaleString('en-US')}.${rest.slice(0, 2)}${rest.slice(2).replace(/0+$/, '')}`;
}
/** Written by the agent, so by whoever has its key. It is only ever used as text; this keeps it on one line. */
export const memoText = (memo: Hex) =>
  new TextDecoder()
    .decode(hexToBytes(memo))
    .replace(/[\p{C}\p{Z}\uFFFD]+/gu, ' ')
    .trim();

export function timeLeft(until: number, now: number) {
  const s = Math.floor(until - now);
  if (s <= 0) return undefined;
  if (s < 60) return { n: s, unit: 's' as const };
  if (s < 2 * 3600) return { n: Math.floor(s / 60), unit: 'min' as const };
  if (s < 2 * DAY) return { n: Math.floor(s / 3600), unit: 'h' as const };
  return { n: Math.floor(s / DAY), unit: 'd' as const };
}

/** The length of a period, exact. Undefined for a day, and before there is one. */
export function period(seconds: number) {
  if (seconds === 0 || seconds === DAY) return undefined;
  if (seconds % DAY === 0) return { n: seconds / DAY, unit: 'd' as const };
  if (seconds % 3600 === 0) return { n: seconds / 3600, unit: 'h' as const };
  if (seconds % 60 === 0) return { n: seconds / 60, unit: 'min' as const };
  return { n: seconds, unit: 's' as const };
}

/* ---------- payments ---------- */

export type Verdict =
  | 'waiting' // held, and still here
  | 'unread' // pending, and nobody can say yet whether anything is held
  | 'paid'
  | 'refused' // over a limit: 0 moved
  | 'vetoed'
  | 'closed'; // over, amount not read

export function judge(p: Payment, clear: Clear): Verdict {
  const held = isSet(p.held) ? clear.get(p.held) : 0n;
  if (p.status === 3 && held !== 0n) return 'vetoed'; // with nothing held the no came too late
  if (p.status === 1 && held !== 0n) return held === undefined ? 'unread' : 'waiting';
  const amount = clear.get(p.amount);
  return amount === undefined ? 'closed' : amount > 0n ? 'paid' : 'refused';
}
/** What a no brought back, undefined while it cannot be read. */
export const returned = (p: Payment, clear: Clear) => clear.get(p.held);

/** The payments that need an answer: what is held, the next one to leave first, then what cannot be read. */
export function open(account: Account, clear: Clear) {
  const rank = (p: Payment) => ['waiting', 'unread'].indexOf(judge(p, clear));
  return account.payments
    .filter((p) => rank(p) >= 0)
    .sort((a, b) => rank(a) - rank(b) || a.releaseAt - b.releaseAt || a.index - b.index);
}
/** The number of tries that locked the agent out, undefined while it is not locked, or nobody can say. */
export function locked(a: Account, clear: Clear) {
  const [refused, limit] = [clear.get(a.refused), clear.get(a.refusalLimit)];
  return refused !== undefined && limit !== undefined && refused >= limit ? Number(limit) : undefined;
}
/** The tries it takes, undefined for never and for not known. */
export function triesUntilLock(a: Account, clear: Clear) {
  const limit = clear.get(a.refusalLimit);
  return limit === undefined || limit === NEVER ? undefined : Number(limit);
}

/** What is still to decrypt, in three requests: one that fails does not take the others with it. */
export function unread(a: Account, clear: Clear, shown: number): Hex[][] {
  const missing = (handles: Hex[]) => [...new Set(handles)].filter((x) => isSet(x) && !clear.has(x));
  const both = (list: Payment[]) => missing(list.flatMap((p) => [p.amount, p.held]));
  return [
    both(a.payments.filter((p) => p.status === 1)),
    missing([a.balance, a.spent, a.perPay, a.perDay, a.free, a.refused, a.refusalLimit, a.cash.sealed]),
    both(a.payments.slice(-shown).filter((p) => p.status !== 1)),
  ];
}

/* ---------- setting up and changing ---------- */

/** The first step that is not done, read from the chain: setup can stop anywhere and go on in another browser. */
export function unfinished(a: Account) {
  const limited = [a.perPay, a.perDay, a.free].every(isSet);
  // The list of vendors cannot be read, only guessed at. The limits come after it, so with limits it is behind us.
  if (!limited) return a.vendors.length > 0 || isSet(a.perPay) || isSet(a.refusalLimit) ? 'limits' : 'vendor';
  // openAccount gives balance and spent total the same encrypted 0. The first money makes them two.
  return a.balance === a.spent ? 'money' : undefined;
}

/** One transaction. `value` is encrypted and goes in front of `rest`, with its proof. */
export interface Call {
  name: string;
  value?: bigint;
  rest: unknown[];
}
export interface Typed {
  perPay: string;
  perDay: string;
  free: string;
  hours: string;
  lock: boolean;
  tries: string;
}
export type Field = 'perPay' | 'perDay' | 'free' | 'hours' | 'tries';

/** Left alone: nothing typed for a limit that is set, or the number it has. */
export function same(a: Account, clear: Clear, field: 'perPay' | 'perDay' | 'free', text: string) {
  if (!text.trim() && isSet(a[field])) return true;
  const value = parseMoney(text);
  return value !== undefined && value === clear.get(a[field]);
}
/** The transactions that make the limits what was typed, or the first field that needs another look. */
export function limitCalls(a: Account, clear: Clear, typed: Typed): { calls?: Call[]; bad?: Field } {
  const read = (field: 'perPay' | 'perDay' | 'free') => {
    const kept = same(a, clear, field, typed[field]);
    const value = kept ? clear.get(a[field]) : parseMoney(typed[field]);
    return { value, same: kept, bad: !kept && value === undefined };
  };
  const [perPay, perDay, free] = [read('perPay'), read('perDay'), read('free')];
  if (perPay.bad) return { bad: 'perPay' };
  if (perDay.bad) return { bad: 'perDay' };
  // Set by another program for some other time, the limit keeps that time until its number is changed.
  const days = perDay.same ? a.periodSeconds / DAY : 1;
  // With as much free as the day allows, nothing would ever wait for the owner.
  const tooFree = days >= 1 && free.value !== undefined && perDay.value !== undefined && free.value >= perDay.value;
  if (free.bad || tooFree) return { bad: 'free' };
  const hours = Number(typed.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 8760) return { bad: 'hours' };

  const calls: Call[] = [];
  const lock = isSet(a.refusalLimit) ? clear.get(a.refusalLimit) : NEVER;
  const tries = typed.lock ? typed.tries.trim() : String(NEVER);
  const leave = tries === '' && isSet(a.refusalLimit);
  if (typed.lock && !leave && !/^[1-9]\d{0,3}$/.test(tries)) return { bad: 'tries' };
  // First, because setup is over with the last of the three amounts: a lock that failed after it would be forgotten.
  if (!leave && lock !== BigInt(tries)) calls.push({ name: 'setRefusalLimit', value: BigInt(tries), rest: [] });
  if (!perPay.same) calls.push({ name: 'setPerTxCap', value: perPay.value, rest: [] });
  if (!perDay.same) calls.push({ name: 'setPeriodCap', value: perDay.value, rest: [DAY] });
  if (!free.same || a.holdSeconds !== hours * 3600 || a.windowSeconds !== DAY) {
    if (free.value === undefined) return { bad: 'free' }; // the chain takes amount and time together
    calls.push({ name: 'setHoldPolicy', value: free.value, rest: [hours * 3600, DAY] });
  }
  return { calls };
}

/** From nothing to money in the account, leaving out what an earlier try has done. */
export function moneyCalls({ cash }: Account, clear: Clear, amount: bigint): Call[] {
  const calls: Call[] = [];
  if ((clear.get(cash.sealed) ?? 0n) < amount) {
    if (cash.usdc < BULK) calls.push({ name: 'mint', rest: [BULK - cash.usdc] });
    if (cash.allowance < BULK) calls.push({ name: 'approve', rest: [BULK] });
    calls.push({ name: 'wrap', rest: [BULK] });
  }
  return [...calls, { name: 'fund', value: amount, rest: [] }];
}

export function badAddress(text: string, not: Address[]): 'address' | 'own' | undefined {
  const address = text.trim();
  if (!isAddress(address) || isAddressEqual(address, zeroAddress)) return 'address';
  return not.some((x) => isAddressEqual(x, address)) ? 'own' : undefined;
}
export const toAddress = (text: string) => getAddress(text.trim());

export const mcpConfig = (id: bigint) =>
  JSON.stringify(
    {
      mcpServers: {
        nopeek: {
          command: 'node',
          args: ['<folder>/scripts/mcp.ts', String(id)],
          env: { DOTENV_CONFIG_PATH: '<folder>/agent.env' },
        },
      },
    },
    null,
    2,
  );

/* ---------- what went wrong ---------- */

const REASONS = [
  ['rejected', /^4001$|^(UserRejectedRequestError|SigningRejectedError)$|user (rejected|denied)/i],
  ['open', /^-32002$/], // the wallet still shows an earlier question
  ['poor', /insufficient funds|exceeds the balance of the account/i],
  ['chain', /^(ChainMismatchError)$/],
  ['slow', /^WaitForTransactionReceiptTimeoutError$/], // sent, and it may still arrive
  ['reverted', /Reverted?Error$|execution reverted/],
  ['network', /^(HttpRequestError|TimeoutError|RpcRequestError|LimitExceededRpcError|RpcRateLimitError)$/],
] as const;
export type Reason = (typeof REASONS)[number][0] | 'part' | 'failed' | 'offline';

/** Sent, and then something failed. It may still arrive, or already has: "try again" would send it a second time. */
export const sentBut = (e: unknown) =>
  Object.assign(new Error(String(e)), { name: 'WaitForTransactionReceiptTimeoutError' });

/** viem and the SDK wrap errors in errors: the first reason that fits anywhere in the chain of causes. */
export function why(error: unknown): Reason {
  if (filePartLost(error)) return 'part';
  const said: string[] = [];
  for (let e = error as Error & { code?: unknown }; e instanceof Object && said.length < 60; e = e.cause as typeof e)
    said.push(String(e.code), String(e.name), String(e.message));
  return REASONS.find(([, sign]) => said.some((x) => sign.test(x)))?.[0] ?? 'failed';
}
