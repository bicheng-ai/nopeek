// The agent's payment program for AgentBudget on BSC testnet. It runs on the agent key alone, nobody clicks anything:
// pay every bill of a list (amounts encrypted), check what was really accepted, wait out the hold time, release.
// Run from the repository root: node scripts/agent-pay.ts <accountId> <bills.json>     The key comes from .env only, or from
// the file named in DOTENV_CONFIG_PATH. It stops if the owner's key is there too.
// A bill whose memo is on chain for this account is not sent again, and nothing is paid if one vendor of the list is not
// allowed. What was sent leaves a file in evidence/ai-sent/ (see pay-guard.ts): do not delete that folder.
// Known limit: a bill that throws, for example because the token blocks its vendor, stops the run: what was paid just
// before it is released by the next run.
// Exit code 1 when a bill was refused or vetoed, now or in an earlier run, a signed one is not on chain, or a payment is
// not released.
// Pattern: zama-ai/sdk v3.10.0 examples/node-viem and guides/encrypt-decrypt.md.
import 'dotenv/config';
import { existsSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { MemoryStorage, NotEntitledError, ZamaSDK, type Address } from '@zama-fhe/sdk';
import { bscTestnet, type FheChain } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  isAddressEqual,
  keccak256,
  parseEther,
  parseEventLogs,
  stringToHex,
  WaitForTransactionReceiptTimeoutError,
  type Abi,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBscTestnet } from 'viem/chains';

import { BillList, Bills, submittedMemos } from './ai-approver.ts';
import { checkVendors, oneAtATime, payOnce, readJson, sentFile, unsettled, type BeforeSend } from './pay-guard.ts';

const GAS_PRICE = 100_000_000n; // 0.1 gwei, fixed
const MIN_BALANCE = parseEther('0.02'); // a wallet below this stops instead of running dry in the middle of a batch
// Room above our most expensive call, releaseMany of 8 payments: 2,535,593 on testnet, and 7,491,343 on the local chain
// with the changed contract and no optimizer. With the margin on top a wrong node can cost at most 0.0012 tBNB.
const MAX_GAS = 10_000_000n;
const [PENDING, VETOED] = [1, 3]; // AgentBudget.HoldStatus
export const STATUS = ['none', 'pending', 'released', 'vetoed']; // the same, in words

const SETTINGS = process.env.DOTENV_CONFIG_PATH ?? '.env'; // for the messages
const RPC = process.env.BSC_TESTNET_RPC_URL;
if (!RPC) throw new Error(`Missing BSC_TESTNET_RPC_URL in ${SETTINGS}`);
// Errors of viem and the SDK quote the RPC address, and a provider puts its key in there or quotes the key alone: print
// them without the address and without any longer piece of it, in every way to write it. The longest goes first.
const decoded = (piece: string) => {
  try {
    return decodeURIComponent(piece);
  } catch {
    return piece;
  }
};
const RPC_PIECES = [RPC, ...RPC.split(/[/?&=@:#]+/).filter((piece) => piece.length >= 8)]
  .flatMap((piece) => [piece, decoded(piece), encodeURIComponent(piece)])
  .sort((a, b) => b.length - a.length)
  .map((piece) => new RegExp(piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
// Control characters go too: a node could rewrite the screen with them.
export const withoutRpc = (text: string) =>
  RPC_PIECES.reduce((rest, piece) => rest.replace(piece, '[RPC]'), text).replace(/[^\P{C}\n]/gu, ' ');
process.on('uncaughtException', (e) => {
  try {
    writeSync(2, withoutRpc(e.stack ?? String(e)) + '\n');
  } catch {
    // nobody reads the errors any more
  }
  process.exit(1);
});
const transport = http(RPC);
export const publicClient = createPublicClient({ chain: viemBscTestnet, transport });
if ((await publicClient.getChainId()) !== 97) throw new Error('Not BSC testnet (chainId 97): stopping');
export const fheChain = { ...bscTestnet, network: RPC } as const satisfies FheChain;

const deployment = (file: string) => {
  const path = join(import.meta.dirname, '../ignition/deployments/chain-97', file);
  if (!existsSync(path))
    throw new Error(
      `There is no ${path}: copy the whole folder ignition/deployments/chain-97 from the computer that deployed the ` +
        "contract. It holds no key. Do not deploy again here, and never bring the owner's key to this computer. " +
        'For the contract of this repository, run: git restore ignition',
    );
  return readJson(path) as Record<string, unknown>;
};
export const BUDGET = deployment('deployed_addresses.json')['AgentBudgetModule#AgentBudget'] as Address;
export const budgetAbi = deployment('artifacts/AgentBudgetModule#AgentBudget.json').abi as Abi;

/** A wallet from `<NAME>_PRIVATE_KEY` in .env, with its own SDK instance (its own decrypt permits and cache). */
export function party(name: string) {
  const key = process.env[`${name.toUpperCase()}_PRIVATE_KEY`];
  if (!key) throw new Error(`Missing ${name.toUpperCase()}_PRIVATE_KEY in ${SETTINGS}`);
  // nonceManager: the public RPC is several nodes, one of them may still report the previous nonce.
  const account = privateKeyToAccount(key as Hex, { nonceManager });
  const wallet = createWalletClient({ account, chain: viemBscTestnet, transport });
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient: wallet,
      storage: new MemoryStorage(),
      relayers: { [fheChain.id]: node() },
    }),
  );
  return { name, address: account.address as Address, wallet, sdk };
}
export type Party = ReturnType<typeof party>;

/** The agent's wallet, for the programs that run unattended. The limits and the veto only protect the owner while the
 *  owner's key is somewhere else: whoever gets into this program could read it from the same file. */
export async function agentAlone(id: bigint) {
  if (process.env.OWNER_PRIVATE_KEY)
    throw new Error(
      "The owner's key is in the settings of the agent program: stopping. Keep it on another computer, or at least put " +
        'BSC_TESTNET_RPC_URL and AGENT_PRIVATE_KEY alone in agent.env and set DOTENV_CONFIG_PATH=agent.env',
    );
  const agent = party('agent');
  const [owner] = (await read('accountInfo', [id])) as [Address];
  if (isAddressEqual(owner, agent.address))
    throw new Error(
      `The agent wallet is the owner of account ${String(id)}: stopping. The limits and the veto would protect nothing. ` +
        'Give the agent a wallet of its own (setAgent)',
    );
  return agent;
}

export type Call = { address: Address; abi: Abi | readonly unknown[]; functionName: string; args: readonly unknown[] };
export const budget = (functionName: string, args: readonly unknown[] = []): Call => ({
  address: BUDGET,
  abi: budgetAbi,
  functionName,
  args,
});
export const read = (functionName: string, args?: readonly unknown[]) =>
  publicClient.readContract(budget(functionName, args) as Call & { abi: Abi });

// payments(id, index): the amount and held handles are [2] and [4], releaseAt is [5], status is [6].
type PaymentRecord = readonly [Address, bigint, Hex, Hex, Hex, bigint, number];
export async function payment(id: bigint, index: bigint) {
  const record = (await read('payments', [id, index])) as PaymentRecord;
  if (!STATUS[record[6]])
    throw new Error(`payment ${String(index)} has the unknown status ${String(record[6])}: the node may be wrong`);
  return record;
}
/** The payments of the account in order, all of them or those after the first `from`. */
export async function readPayments(id: bigint, from = 0) {
  const payments: PaymentRecord[] = [];
  const count = (await read('paymentCount', [id])) as bigint;
  for (let i = BigInt(from); i < count; i++) payments.push(await payment(id, i));
  return payments;
}

/** The arguments of our event `eventName` with these `args` in a receipt (a transaction cannot return the new id or
 *  index), undefined if there is none. Only what our contract said counts: the token runs in the same transaction and
 *  could write an event that looks like ours. */
export const eventArgs = (receipt: TransactionReceipt, eventName: string, args: Record<string, unknown> = {}) => {
  const logs = receipt.logs.filter((log) => isAddressEqual(log.address, BUDGET));
  const [event] = parseEventLogs({ abi: budgetAbi, eventName, logs, args }) as { args?: Record<string, unknown> }[];
  return event?.args;
};

async function stopIfPoor(from: Party) {
  if ((await publicClient.getBalance({ address: from.address })) < MIN_BALANCE)
    throw new Error(`${from.name} has less than 0.02 tBNB: stopping`);
}

// Next to the notes of what was sent. Per wallet: two programs that ask for the nonce at once are told the same one.
const lockFile = (wallet: Address) => join(import.meta.dirname, `../evidence/ai-sent/${wallet}.lock`);

// The last nonce that went out, per wallet. A node that has not seen it yet would give it out again.
const lastSent = new Map<Address, number>();

/** Sends one transaction at the fixed gas price and waits for it. Stops if it reverts or the wallet is nearly empty.
 *  It is complete and signed here before `beforeSend`: viem would let the node fill in the fee, and whatever can fail
 *  without sending anything has failed by then. */
export async function send(from: Party, call: Call, beforeSend: BeforeSend = () => Promise.resolve()) {
  await stopIfPoor(from);
  const typed = call as Call & { abi: Abi };
  const estimate = await publicClient.estimateContractGas({ ...typed, account: from.address });
  if (estimate > MAX_GAS)
    throw new Error(`${call.functionName}: the node asks for ${String(estimate)} gas, more than ${String(MAX_GAS)}`);
  const [who, chainId] = [from.address, viemBscTestnet.id];
  const hash = await oneAtATime(lockFile(who), async () => {
    const next = await nonceManager.consume({ address: who, chainId, client: publicClient });
    const nonce = Math.max(next, (lastSent.get(who) ?? -1) + 1);
    try {
      const signed = await from.wallet.account.signTransaction({
        type: 'legacy',
        chainId,
        nonce,
        gas: (estimate * 12n) / 10n, // the first payment of a new period costs more, and it can begin in between
        gasPrice: GAS_PRICE,
        to: call.address,
        data: encodeFunctionData(typed),
      });
      const tx = keccak256(signed);
      await beforeSend({ tx, nonce });
      await publicClient.sendRawTransaction({ serializedTransaction: signed });
      lastSent.set(who, nonce);
      return tx;
    } catch (e) {
      nonceManager.reset({ address: who, chainId }); // or the next one would wait for this nonce for ever
      throw e;
    }
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 }).catch((e: unknown) => {
    if (!(e instanceof WaitForTransactionReceiptTimeoutError)) throw e;
    // The node may have dropped it, and then everything after it would wait for this nonce. If it is only late, one of the
    // two transactions with the same nonce fails, never both go through.
    nonceManager.reset({ address: who, chainId });
    lastSent.delete(who);
    throw new Error(`${call.functionName} ${hash} was sent but is not on chain after 3 minutes. It may still arrive`, {
      cause: e,
    });
  });
  // viem returns the receipt of another transaction when that one took our nonce: it says nothing about this call.
  if (receipt.transactionHash !== hash)
    throw new Error(`${call.functionName} ${hash} was replaced by ${receipt.transactionHash}`);
  if (receipt.status !== 'success') throw new Error(`${call.functionName} reverted: ${hash}`);
  console.log(`${from.name}: ${call.functionName} ${hash} gas ${String(receipt.gasUsed)}`);
  return receipt;
}

// The relayer answers late now and then, and a fresh handle cannot be decrypted before the coprocessors computed it.
// `stop` tells which errors are final.
async function retry<T>(what: string, fn: () => Promise<T>, stop = (_e: unknown) => false, tries = 20): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || stop(e)) throw e;
      console.log(`  ${what}: ${(e as Error).name}, retry ${String(i)}/${String(tries)}`);
      await sleep(6000);
    }
  }
}

/** Encrypts an amount that `from` will send to `contract`. Returns [handle, proof], the order the contracts take. */
export async function encrypt(from: Party, contract: Address, value: bigint) {
  const { encryptedValues, inputProof } = await retry('encrypt', () =>
    from.sdk.encrypt({ values: [{ value, type: 'euint64' }], contractAddress: contract, userAddress: from.address }),
  );
  return [encryptedValues[0]!, inputProof] as const;
}

const notEntitled = (e: unknown) => e instanceof NotEntitledError;

/** Decrypts handles of `contract` that `who` has access to. For a fresh handle a "not entitled" is asked again, because a
 *  node can be behind; with `old` it is final. */
export async function decrypt(who: Party, contract: Address, handles: Hex[], old = false) {
  const clear = await retry(
    'decrypt',
    () => who.sdk.decryption.decryptValues(handles.map((h) => ({ encryptedValue: h, contractAddress: contract }))),
    old ? notEntitled : undefined,
  );
  return handles.map((h) => clear[h] as bigint);
}

/** Sleeps until the chain clock reaches `timestamp` (seconds). Returns what the clock says then. */
export async function waitUntil(timestamp: bigint) {
  for (;;) {
    const now = (await publicClient.getBlock()).timestamp;
    if (now >= timestamp) return now;
    // Node timers take at most 2^31-1 ms (24.8 days): a longer one fires at once and this loop would hammer the node.
    await sleep(Math.min(Number(timestamp - now) * 1000 + 1000, 2 ** 31 - 1));
  }
}

export type Bill = { vendor: Address; amount: string; memo: string }; // amount in the token's base units

/** Pays one bill: encrypts the amount for (AgentBudget, agent) and calls pay. Returns the index of the new payment. */
export async function payBill(agent: Party, id: bigint, bill: Bill, beforeSend?: BeforeSend) {
  const amount = BigInt(bill.amount);
  if (amount <= 0n) throw new Error(`Bill ${bill.memo}: the amount must be positive`);
  const encrypted = await encrypt(agent, BUDGET, amount);
  const memo = stringToHex(bill.memo, { size: 32 });
  const call = budget('pay', [id, bill.vendor, ...encrypted, memo]);
  const receipt = await send(agent, call, beforeSend);
  const paid = eventArgs(receipt, 'Paid', { id, vendor: bill.vendor, memo });
  if (!paid)
    throw new Error(
      `${receipt.transactionHash} has no Paid event for ${bill.memo}: the node may be wrong. Look at it with another node`,
    );
  return { index: paid.index as bigint, receipt };
}

/** Releases every payment whose hold time is over: all of them, not only the ones that were really held. The agent
 *  cannot tell which were, and picking would show everyone (docs/PRIVACY.md). Payments that cannot be released are
 *  listed and set exit code 1, the others still go out. So does money whose time is not over yet.
 *  `reached`: a time the chain clock is known to have reached, for a public node that is a few seconds behind.
 *  `last`: false when the caller comes back later, which reports what is left then. */
export async function releaseDue(agent: Party, id: bigint, reached = 0n, last = true) {
  const max = Number(await read('MAX_RELEASE_BATCH'));
  if (max < 1) throw new Error(`The node says MAX_RELEASE_BATCH is ${String(max)}: stopping`);
  const done: { indexes: bigint[]; receipt: TransactionReceipt }[] = [];
  const { timestamp } = await publicClient.getBlock();
  const now = timestamp > reached ? timestamp : reached;
  const count = (await read('paymentCount', [id])) as bigint;
  const due: bigint[] = [];
  const held: bigint[] = []; // the times
  // shortcut: reads every payment of the account each time, remember the first pending index once accounts get long
  for (let i = 0n; i < count; i++) {
    const p = await payment(id, i);
    if (p[6] === PENDING) {
      if (p[5] <= now) due.push(i);
      else held.push(p[5]);
    }
  }
  if (last && held.length > 0) {
    const until = held.reduce((a, b) => (a > b ? a : b));
    const date = new Date(Math.min(Number(until) * 1000, 8.64e15)); // the last date JavaScript can print
    console.log(`STILL HELD: ${String(held.length)} payments. Run again after ${date.toISOString()}`);
    process.exitCode = 1;
  }
  // The next ones would wait for this one: leave the rest to the next run.
  const unconfirmed = (e: unknown) => {
    if (!((e as Error).cause instanceof WaitForTransactionReceiptTimeoutError)) return false;
    console.log(`NOT CONFIRMED: ${(e as Error).message}. Run again later`);
    process.exitCode = 1;
    return true;
  };
  for (let i = 0; i < due.length; i += max) {
    const indexes = due.slice(i, i + max);
    try {
      done.push({ indexes, receipt: await send(agent, budget('releaseMany', [id, indexes])) });
    } catch (e) {
      if (unconfirmed(e)) return done;
      // One payment fails the whole batch: its vendor is blocked by the token, or someone released or vetoed it first.
      console.log(`  releaseMany: ${(e as Error).name}, releasing one by one`);
      await sleep(3000);
      for (const index of indexes) {
        try {
          done.push({ indexes: [index], receipt: await send(agent, budget('release', [id, index])) });
        } catch (e) {
          if (unconfirmed(e)) return done;
          if (!last || (await payment(id, index))[6] !== PENDING) continue; // released or vetoed by someone else
          console.log(
            `NOT RELEASED: payment ${String(index)}. ${withoutRpc((e as Error).message.split('\n').slice(0, 2).join(' '))}`,
          );
          process.exitCode = 1;
        }
      }
    }
  }
  return done;
}

// A new id or memo is paid without a look at the old one, so a person has to be sure first.
const BEFORE_NEW_ID =
  'Before you give it a new id, check this payment with another node or ask the owner: a wrong node can make a paid ' +
  'one look like 0.';
// A veto takes back only a held amount. A smaller one had already reached the vendor, and the agent cannot see which it was.
export const ASK_OWNER =
  'The vendor may have the money already: ask the owner to decrypt the held amount of this payment. 0 means the ' +
  'vendor was paid, do not pay it again.';

/** The whole unattended run: release what is due from earlier runs, pay the bills, see what was accepted, wait for the
 *  hold time, release. `pay` sends one bill: a caller can put its own checks and records around payBill. Nothing is paid
 *  if one bill of the list is malformed or a memo is in it twice. Sets exit code 1 when someone should look at a bill. */
export async function runAgent<B extends Bill>(
  agent: Party,
  id: bigint,
  bills: B[],
  pay: (agent: Party, id: bigint, bill: B) => ReturnType<typeof payBill> = payBill,
) {
  Bills.parse(bills);
  const earlier = await releaseDue(agent, id, 0n, false);
  const paid: (Awaited<ReturnType<typeof payBill>> & { bill: Bill })[] = [];
  for (const bill of bills) paid.push({ bill, ...(await pay(agent, id, bill)) });
  // A mined pay does not mean money moved: over a limit it moves 0. Only the decrypted record tells
  // (docs/PRIVACY.md).
  // shortcut: one decrypt request for the whole list, split it when a bill list grows past a few dozen
  const records = await Promise.all(paid.map((p) => payment(id, p.index)));
  const accepted = await decrypt(
    agent,
    BUDGET,
    records.map((r) => r[2]),
  );
  for (const [i, { bill }] of paid.entries()) {
    const sum = `accepted ${String(accepted[i])}`;
    let problem = '';
    if (accepted[i] === 0n) problem = `REFUSED, nothing was paid. ${BEFORE_NEW_ID}`;
    else if (accepted[i] !== BigInt(bill.amount)) problem = `WARNING, ${sum}, but the bill says ${bill.amount}`;
    if (problem) process.exitCode = 1;
    console.log(`${bill.memo}: ${problem || sum}`);
  }
  // Accepted is not yet received: above the owner's hidden threshold the money waits in the contract until released.
  const reached = await waitUntil(records.reduce((latest, r) => (r[5] > latest ? r[5] : latest), 0n));
  const releases = [...earlier, ...(await releaseDue(agent, id, reached))];
  // Read again: the owner can veto until the release.
  const now = await Promise.all(paid.map((p) => payment(id, p.index)));
  const payments = paid.map((p, i) => ({ ...p, accepted: accepted[i]!, status: now[i]![6] }));
  for (const { bill, accepted, status } of payments)
    if (status === VETOED || status === PENDING) {
      process.exitCode = 1;
      const vetoed = `VETOED by the owner during this run. ${accepted > 0n ? ASK_OWNER : BEFORE_NEW_ID}`;
      console.log(`${bill.memo}: ${status === VETOED ? vetoed : 'STILL HELD, or this node is behind. Run again'}`);
    }
  if (releases.length > 0)
    console.log('Released means that the contract sent the money on. Only the vendor can tell that it arrived.');
  return { payments, releases };
}

/** Where every payment program on this computer notes what it sends for the account (pay-guard.ts). */
export const sentFolder = (id: bigint) => join(import.meta.dirname, `../evidence/ai-sent/${BUDGET}-${String(id)}`);

/** Prints a warning for every signed bill that is not on chain, on the list or not, and sets exit code 1. Returns their
 *  memos: they must not be sent again. */
export function reportUnsettled(dir: string, onChain: readonly string[]) {
  const memos = unsettled(dir, onChain);
  for (const memo of memos) {
    process.exitCode = 1;
    console.log(
      `WARNING, ${memo} was signed before but is not on chain, so it is not sent now. It can still arrive, also when the ` +
        `explorer shows nothing. Do not pay it under a new id: both could be paid. The transaction and its nonce are in ` +
        `${sentFile(dir, memo)}. Delete that file only when the explorer shows a confirmed transaction of the agent ` +
        `wallet with this nonce that is another one, or that is this one and failed. If there is none, send one yourself ` +
        `first, for example 0 tBNB to your own address with this nonce.`,
    );
  }
  return memos;
}

/** Prints the `refs` that are on chain already, with a warning and exit code 1 for one that was refused or vetoed, or
 *  that had another amount or vendor.
 *  shortcut: that one counts as sent too. To pay it on purpose, give it a new memo, after the check the warning names. */
export async function reportEarlier(agent: Party, refs: Bill[], recorded: PaymentRecord[]) {
  const earlier = recorded.flatMap((p, index) =>
    refs.filter((ref) => submittedMemos([ref], [p[3]]).length > 0).map((ref) => ({ ...ref, index, p })),
  );
  const handles = earlier.map(({ p }) => p[2]);
  const amounts: (bigint | undefined)[] = await decrypt(agent, BUDGET, handles, true).catch((e: unknown) => {
    if (!notEntitled(e)) throw e;
    // One of them belongs to an earlier agent key, and a new key cannot read the old records: ask one by one.
    const one = (handle: Hex) =>
      decrypt(agent, BUDGET, [handle], true).then(
        ([amount]) => amount,
        (e: unknown) => {
          if (notEntitled(e)) return undefined;
          throw e;
        },
      );
    return Promise.all(handles.map(one));
  });
  return earlier.map(({ memo, vendor, amount, index, p }, i) => {
    const [status, sum] = [STATUS[p[6]]!, amounts[i]];
    const accepted = sum === undefined ? 'unknown (this agent key cannot read it)' : String(sum);
    const vetoed = p[6] === VETOED;
    const same = isAddressEqual(p[0], vendor) && (!sum || vetoed || sum === BigInt(amount));
    const [warning, advice] = !same
      ? ['WARNING, another amount or vendor, NOT THIS BILL: ', '']
      : sum === undefined
        ? ['PLEASE CHECK with the owner what was paid, it may be nothing: ', '']
        : sum === 0n
          ? ['WARNING, REFUSED, nothing was paid: ', ` ${BEFORE_NEW_ID}`]
          : vetoed
            ? ['WARNING, VETOED: ', ` ${ASK_OWNER}`]
            : ['', ''];
    if (warning) process.exitCode = 1;
    console.log(
      `${warning}${memo} is already on chain as payment ${String(index)}, ` +
        `status ${status}, accepted ${accepted}. It is not sent again.${advice}`,
    );
    return { memo, index: String(index), status, accepted };
  });
}

/** Pays the bills of a list that were not sent before. Safe to run again with the same or a longer list. */
export async function payList(agent: Party, id: bigint, list: unknown, dir = sentFolder(id)) {
  const { contract, accountId, bills } = BillList.parse(list);
  if (!isAddressEqual(contract, BUDGET) || BigInt(accountId) !== id)
    throw new Error(
      `The list is for account ${accountId} of ${contract}, not ${String(id)} of ${BUDGET}: nothing is paid. Bills that ` +
        'were paid there would be paid again here',
    );
  const recorded = await readPayments(id);
  const onChain = recorded.map((p) => p[3]);
  const done = [...submittedMemos(bills, onChain), ...reportUnsettled(dir, onChain)];
  await reportEarlier(agent, bills, recorded);
  const open = bills.filter((bill) => !done.includes(bill.memo));
  const { refused } = await checkVendors(open, (vendor) => read('isVendor', [id, vendor]));
  if (refused[0]) throw new Error(`${refused[0].memo}: ${refused[0].problem}, nothing is paid`);
  return runAgent(agent, id, open, (from, account, bill) =>
    payOnce(
      dir,
      bill,
      async () => (await readPayments(account, recorded.length)).map((p) => p[3]),
      (beforeSend) => payBill(from, account, bill, beforeSend),
    ),
  );
}

if (import.meta.main) {
  const [id, file, ...rest] = process.argv.slice(2);
  if (!/^\d+$/.test(id ?? '') || !file || rest.length > 0)
    throw new Error('Usage: node scripts/agent-pay.ts <accountId> <bills.json>');
  const agent = await agentAlone(BigInt(id!));
  try {
    await payList(agent, BigInt(id!), readJson(file));
  } finally {
    agent.sdk.terminate();
  }
}
