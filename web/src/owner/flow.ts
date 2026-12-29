// The owner's page, without the page: a wallet comes in, its account is read, set up, watched and changed. The chain and
// the wallet are handed in (see chain.ts), so every step can be tried without them.
import type { Address, Hex } from 'viem';
import { filePartLost } from '../lost.ts';
import {
  badAddress,
  BULK,
  judge,
  limitCalls,
  locked,
  moneyCalls,
  open,
  parseMoney,
  returned,
  sentBut,
  toAddress,
  unfinished,
  unread,
  why,
  type Account,
  type Call,
  type Field,
  type Payment,
  type Reason,
  type Typed,
} from './rules.ts';

/** Reads. No wallet, nothing to sign. */
export interface Chain {
  /** The accounts of this owner, oldest first. */
  find: (owner: Address) => Promise<bigint[]>;
  /** `vendors`: the addresses to ask the list about. Those that are paid already are added. */
  read: (id: bigint, owner: Address, vendors: Address[], before?: Account) => Promise<Account>;
  /** What the owner has for fees. */
  gas: (owner: Address) => Promise<bigint>;
}
/** One account of the owner's own wallet. Only `switchChain`, `permit` and `send` may ask the person something. */
export interface Wallet {
  address: Address;
  onChain: () => Promise<boolean>;
  switchChain: () => Promise<void>;
  permitted: () => Promise<boolean>;
  permit: () => Promise<void>;
  /** All of them or an error. Only after `permitted`: without a permit the SDK opens the wallet by itself. */
  decrypt: (handles: { handle: Hex; token: boolean }[]) => Promise<ReadonlyMap<Hex, bigint>>;
  /** One proof for all values. */
  encrypt: (to: 'budget' | 'token', values: bigint[]) => Promise<{ handles: Hex[]; proof: Hex }>;
  /** Done when it is on chain. `sent` runs when the person has said yes. `id` is that of a new account. */
  send: (name: string, args: unknown[], sent: () => void) => Promise<{ id?: bigint }>;
  forget: () => Promise<void>;
}
/** What this browser remembers of an owner. Nothing secret: all of it is public on the chain. */
export interface Kept {
  id?: string;
  vendors?: Address[];
}
interface Options<Source> {
  /** Fetches the part of the program that talks to the chain. */
  load: () => Promise<{ chain: Chain; connect: (source: Source, ask: boolean) => Promise<Wallet> }>;
  online: () => boolean;
  keep: { get: (owner: string) => Kept | undefined; set: (owner: string, value: Kept) => void };
  changed: () => void;
  /** Payments that need an answer and were not there the last time. */
  arrived: (payments: Payment[]) => void;
}

export type Job =
  | 'connect'
  | 'switch'
  | 'find'
  | 'unseal'
  | 'open'
  | 'vendor'
  | 'limits'
  | 'money'
  | 'no'
  | 'pause'
  | 'unlock'
  | 'agent'
  | 'auditor'
  | 'share'
  | 'back';
export interface Problem {
  job: Job;
  /** `late`: the payment was gone before the no. `field`: something in the form, see `field`. */
  why: Reason | 'late' | 'field';
  field?: Field | 'address' | 'own' | 'amount' | 'more' | 'unread' | 'auditor' | 'none';
}
interface Now {
  view: 'start' | 'wait' | 'wrong' | 'lost' | 'open' | 'setup' | 'main';
  owner?: Address;
  ids: bigint[];
  account?: Account;
  clear: Map<Hex, bigint>;
  /** The owner has not signed for reading yet. */
  sealed: boolean;
  /** An amount is being opened right now. */
  opening: boolean;
  /** Something could not be decrypted the last time. */
  lag: boolean;
  /** Because a part of the SDK did not download: only loading the page again mends that. */
  partLost: boolean;
  /** The last look failed: what is on screen can be old. */
  stale: boolean;
  /** So many of the last payments are in the list. */
  shown: number;
  /** Question n of so many in the wallet. */
  busy?: { job: Job; at: 'start' | 'encrypting' | 'wallet' | 'chain'; n: number; of: number };
  problem?: Problem;
  done?: Job;
  /** For the console only. */
  reason?: string;
}
export interface Scene {
  is: 'held' | 'blind' | 'sealed' | 'stopped' | 'calm';
  payment?: Payment;
  /** After a no: what came back. 0 when it had been paid before, undefined when it cannot be read. */
  back?: bigint;
}

const PAGE = 20; // payments in the list, and so many more each time
const LEAST_GAS = 10n ** 14n; // one million gas at 0.1 gwei: less is as good as nothing
const WITHOUT_ID = ['openAccount', 'mint', 'approve', 'wrap'];
const empty = () => ({
  owner: undefined,
  ids: [],
  account: undefined,
  clear: new Map<Hex, bigint>(),
  sealed: true,
  opening: false,
  lag: false,
  stale: false,
  shown: PAGE,
  busy: undefined,
  problem: undefined,
  done: undefined,
});

export function createOwner<Source>({ load, online, keep, changed, arrived }: Options<Source>) {
  const now: Now = { view: 'start', partLost: false, ...empty() };
  let chain: Chain;
  let wallet: Wallet | undefined;
  let source: Source | undefined;
  let visit = 0; // another wallet, another visit: answers for the one before are dropped
  let turn = 0; // of two readings only the later one counts
  let picked: number | undefined;
  let stopped: number | undefined;
  let seen: Set<number> | undefined;
  let wrapped = false;

  const set = (more: Partial<Now>) => {
    Object.assign(now, more);
    changed();
  };
  const fresh = (view: Now['view']) => {
    visit++;
    turn++;
    picked = stopped = seen = undefined;
    wrapped = false;
    set({ view, ...empty() });
  };
  const missed = (e: unknown) => {
    now.reason = String(e);
    now.partLost ||= filePartLost(e);
  };
  const waiting = () => (now.account ? open(now.account, now.clear) : []);

  function scene(): Scene {
    const { account, clear } = now;
    const gone = stopped === undefined ? undefined : account?.payments[stopped];
    if (gone) return { is: 'stopped', payment: gone, back: returned(gone, clear) };
    const list = waiting();
    const chosen = list.find((p) => p.index === picked);
    const payment = chosen ?? list[0];
    if (!payment) return { is: 'calm' };
    if (now.sealed && !chosen) return { is: 'sealed' };
    return { is: judge(payment, clear) === 'waiting' ? 'held' : 'blind', payment };
  }

  /* ---------- reading ---------- */

  /** Decrypts what is missing into `clear`. True when something stayed shut. */
  async function decrypt(account: Account, clear: Map<Hex, bigint>) {
    const ask = async (handles: Hex[]): Promise<boolean> => {
      if (handles.length === 0) return false;
      try {
        const got = await wallet!.decrypt(handles.map((x) => ({ handle: x, token: x === account.cash.sealed })));
        for (const [handle, value] of got) clear.set(handle, value);
        return false;
      } catch (e) {
        missed(e);
        if (handles.length === 1) return true;
        // One fresh amount spoils the whole request, and the others may be the ones that matter.
        const half = Math.ceil(handles.length / 2);
        await Promise.all([ask(handles.slice(0, half)), ask(handles.slice(half))]);
        return handles.some((x) => !clear.has(x));
      }
    };
    return (await Promise.all(unread(account, clear, now.shown).map(ask))).some(Boolean);
  }
  /** Reads the account again. `quiet`: nothing changes on screen before the amounts are there too. */
  async function refresh(id: bigint, quiet = false) {
    const [mine, owner] = [++turn, wallet!.address];
    const kept = keep.get(owner)?.vendors ?? [];
    const before = now.account?.id === id ? now.account : undefined;
    const asked = [...new Set([...kept, ...(before?.vendors ?? [])])];
    const account = await chain.read(id, owner, asked, before);
    if (mine !== turn) return;
    if (wrapped && !now.clear.has(account.cash.sealed)) now.clear.set(account.cash.sealed, BULK); // at least that much
    // Also those the chain says no to: a slow node may only not know yet, and nobody else can name them again.
    keep.set(owner, { id: String(id), vendors: [...new Set([...asked, ...account.vendors])] });
    const show = () =>
      set({ account, stale: false, view: unfinished(account) && account.payments.length === 0 ? 'setup' : 'main' });
    if (!quiet) show();
    return async () => {
      let [sealed, lag] = [now.sealed, false];
      const clear = new Map(now.clear);
      try {
        sealed = !(await wallet!.permitted());
        if (!sealed) {
          if (!quiet && mine === turn) set({ sealed, opening: true });
          lag = await decrypt(account, clear);
        }
      } catch (e) {
        missed(e);
        lag = true;
      }
      if (mine !== turn) return;
      Object.assign(now, { sealed, lag, clear, opening: false });
      show();
      if (sealed) return;
      const list = waiting();
      picked = scene().payment?.index; // stays where it is until it is settled
      const news = list.filter((p) => seen && !seen.has(p.index));
      seen = new Set([...(seen ?? []), ...list.map((p) => p.index)]);
      if (news.length > 0) arrived(news);
    };
  }

  /* ---------- doing ---------- */

  /** Runs one job. Whatever it throws ends in `problem`, and the account is read again either way. */
  async function run(job: Job, work: () => Promise<void>, after?: () => void) {
    if (now.busy) return;
    if (!online()) return set({ problem: { job, why: 'offline' }, done: undefined });
    const mine = visit;
    set({ busy: { job, at: 'start', n: 0, of: 0 }, problem: undefined, done: undefined, reason: undefined });
    let [problem, reason]: [Problem?, string?] = [];
    try {
      if (!(await wallet!.onChain())) await wallet!.switchChain();
      await work();
    } catch (e) {
      const found = why(e);
      problem = { job, why: online() || found === 'slow' ? found : 'offline' }; // what was sent stays sent
      reason = String(e);
    }
    if (mine !== visit) return;
    const then = now.account && (await refresh(now.account.id).catch(() => void (now.stale = true)));
    if (mine !== visit) return;
    set({ busy: undefined, problem, reason, done: problem ? undefined : job });
    after?.();
    await then?.();
  }
  /** Encrypts what has to be, all in one proof, then sends one transaction after the other. */
  async function send(calls: Call[]) {
    if (calls.length === 0) return;
    const { job } = now.busy!;
    const gas = await chain.gas(wallet!.address).catch(() => LEAST_GAS); // no answer is no reason to stop a no
    if (gas < LEAST_GAS) throw new Error('insufficient funds');
    const values = calls.flatMap((c) => (c.value === undefined ? [] : [c.value]));
    const step = (at: 'encrypting' | 'wallet' | 'chain', n: number) => set({ busy: { job, at, n, of: calls.length } });
    if (values.length > 0) step('encrypting', 0);
    const sealed = values.length > 0 ? await wallet!.encrypt(job === 'money' ? 'token' : 'budget', values) : undefined;
    let next = 0;
    let id: bigint | undefined;
    for (const [i, { name, value, rest }] of calls.entries()) {
      step('wallet', i + 1);
      const args = value === undefined ? rest : [sealed!.handles[next++], sealed!.proof, ...rest];
      const all = WITHOUT_ID.includes(name) ? args : [now.account!.id, ...args];
      ({ id } = await wallet!.send(name, all, () => step('chain', i + 1)));
      if (name === 'wrap') wrapped = true;
      if (name === 'fund') wrapped = false;
    }
    return id;
  }
  const act = (job: Job, name: string, ...rest: unknown[]) => run(job, async () => void (await send([{ name, rest }])));
  const wrongField = (job: Job, field: Problem['field']) =>
    now.busy ? undefined : set({ problem: { job, why: 'field', field }, done: undefined });

  /** Everything between "here is a wallet" and "here is its account". */
  async function enter() {
    const mine = visit;
    const owner = wallet!.address;
    set({ view: 'wait', owner, problem: undefined });
    let job: Job = 'switch';
    try {
      if (!(await wallet!.onChain())) await wallet!.switchChain();
      job = 'find';
      const ids = await chain.find(owner);
      if (mine !== visit) return;
      if (ids.length === 0) return set({ ids, view: 'open' });
      now.ids = ids;
      const last = keep.get(owner)?.id;
      const then = await refresh(ids.find((id) => String(id) === last) ?? ids.at(-1)!);
      await then?.();
    } catch (e) {
      if (mine !== visit) return;
      const problem = { job, why: online() ? why(e) : 'offline' } as Problem;
      set({ view: job === 'switch' ? 'wrong' : 'lost', problem, reason: String(e) });
    }
  }
  /** `ask` false: only when this page was allowed in before, without opening the wallet. */
  async function connect(from: Source, ask = true) {
    fresh('wait');
    const mine = visit;
    source = from;
    try {
      const parts = await load();
      const next = await parts.connect(from, ask);
      if (mine !== visit) return;
      [chain, wallet] = [parts.chain, next];
    } catch (e) {
      if (mine !== visit) return;
      const problem: Problem = { job: 'connect', why: online() ? why(e) : 'offline' };
      return set({ view: 'start', problem: ask ? problem : undefined, reason: String(e) });
    }
    await enter();
  }

  /** Looks again, without a word when nothing happened. */
  async function look() {
    if (!wallet || !now.account || now.busy || !online() || !['main', 'setup'].includes(now.view)) return;
    const mine = visit;
    try {
      await (
        await refresh(now.account.id, true)
      )?.();
    } catch (e) {
      if (mine === visit) set({ stale: true, reason: String(e) });
    }
  }

  return {
    now: now as Readonly<Now>,
    scene,
    open: waiting,
    step: () => now.account && unfinished(now.account),
    connect,
    /** The way on from `wrong` and `lost`. */
    retry: () => (wallet && now.owner ? enter() : source === undefined ? undefined : connect(source)),
    /** Forgets this owner: what was read, and the permission to read. */
    async leave() {
      const gone = wallet;
      wallet = undefined;
      fresh('start');
      await gone?.forget().catch(() => undefined);
    },
    look,
    older() {
      set({ shown: now.shown + PAGE });
      return look();
    },
    /** The wallet says that it is on another chain now. */
    async moved() {
      if (!wallet || now.busy || now.view === 'wait') return;
      const [mine, right] = [visit, await wallet.onChain()];
      if (mine !== visit || now.busy) return;
      if (!right) {
        turn++; // an answer on its way does not cover this up
        set({ view: 'wrong', problem: undefined });
      } else if (now.view === 'wrong') await enter();
    },
    async pick(id: bigint) {
      if (now.busy) return;
      fresh('wait');
      const owner = wallet!.address;
      keep.set(owner, { ...keep.get(owner), id: String(id) });
      await enter();
    },
    another: () => (now.busy ? undefined : set({ view: 'open', problem: undefined, done: undefined })),

    openAccount(agent: string, auditor: string) {
      const me = wallet!.address;
      const bad = badAddress(agent, [me]);
      if (bad) return wrongField('open', bad);
      if (auditor.trim() && badAddress(auditor, [])) return wrongField('open', 'auditor');
      let id: bigint | undefined;
      return run('open', async () => {
        now.account = undefined;
        id = await send([{ name: 'openAccount', rest: [toAddress(agent), auditor.trim() ? toAddress(auditor) : me] }]);
        keep.set(me, { id: String(id) });
        now.ids = [...now.ids, id!];
        now.account = await chain.read(id!, me, []).catch((e: unknown) => {
          throw sentBut(e);
        });
      });
    },
    allow(vendor: string) {
      const bad = badAddress(vendor, [now.account!.agent]); // an agent that may pay itself has no limits worth the name
      if (bad) return wrongField('vendor', bad);
      const address = toAddress(vendor);
      return run('vendor', async () => {
        const { vendors } = await chain.read(now.account!.id, wallet!.address, [address]);
        if (!vendors.includes(address)) await send([{ name: 'setVendor', rest: [address, true] }]);
        now.account = { ...now.account!, vendors: [...now.account!.vendors, address] }; // the next look asks about it
      });
    },
    remove: (vendor: Address) => act('vendor', 'setVendor', vendor, false),
    setLimits(typed: Typed) {
      const { calls, bad } = limitCalls(now.account!, now.clear, typed);
      if (!calls) return wrongField('limits', bad);
      return run('limits', async () => void (await send(calls)));
    },
    addMoney(text: string) {
      const amount = parseMoney(text);
      if (!amount || amount > BULK) return wrongField('money', 'amount');
      return run('money', async () => void (await send(moneyCalls(now.account!, now.clear, amount))));
    },
    takeBack(text: string) {
      const there = now.clear.get(now.account!.balance);
      const amount = text === 'all' ? there : parseMoney(text);
      if (text === 'all' && there === undefined) return wrongField('back', 'unread');
      if (!amount) return wrongField('back', 'amount');
      if (there !== undefined && amount > there) return wrongField('back', 'more'); // it would move 0
      return run('back', async () => void (await send([{ name: 'reclaim', value: amount, rest: [] }])));
    },
    pause: (paused: boolean) => act('pause', 'setPaused', paused),
    /** Sets the same number of tries again, which starts the count from 0. A limit of 0 would lock at once. */
    unlock: () => {
      const tries = locked(now.account!, now.clear);
      if (tries === undefined) return;
      return run(
        'unlock',
        async () => void (await send([{ name: 'setRefusalLimit', value: BigInt(tries || 5), rest: [] }])),
      );
    },
    replaceAgent(agent: string) {
      const bad = badAddress(agent, [now.account!.owner]);
      return bad ? wrongField('agent', bad) : act('agent', 'setAgent', toAddress(agent));
    },
    setAuditor(auditor: string) {
      const bad = badAddress(auditor, [now.account!.owner]);
      return bad ? wrongField('auditor', bad) : act('auditor', 'setAuditor', toAddress(auditor));
    },
    share(what: number[] | 'totals') {
      if (now.account!.auditor === now.account!.owner) return wrongField('share', 'auditor');
      if (what === 'totals') return act('share', 'shareTotals');
      return what.length === 0 ? wrongField('share', 'none') : act('share', 'shareWithAuditor', what.map(BigInt));
    },

    unseal: () => run('unseal', () => wallet!.permit()),
    choose(index: number) {
      if (now.busy) return;
      picked = index;
      stopped = undefined;
      set({ problem: undefined });
    },
    async no() {
      const { payment } = scene();
      if (!payment || stopped !== undefined) return;
      const { index } = payment;
      let through = false;
      await run(
        'no',
        async () => {
          await send([{ name: 'veto', rest: [BigInt(index)] }]);
          through = true;
        },
        () => {
          // The chain has the last word, also when the wallet or the node lost the answer on the way.
          const status = now.account!.payments[index]!.status;
          if (through || status === 3) {
            stopped = index;
            set({ problem: undefined, done: 'no' });
          } else if (status === 2) set({ problem: { job: 'no', why: 'late' } });
        },
      );
    },
    dismiss() {
      stopped = picked = undefined;
      set({ problem: undefined, done: undefined });
    },
  };
}
