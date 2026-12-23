// The agent's payment program for AgentBudget on BSC testnet. It runs on the agent key alone, nobody clicks anything:
// pay every bill of a list (amounts encrypted), check what was really accepted, wait out the hold time, release.
// Run from the repository root: node scripts/agent-pay.ts <accountId> [bills.json]     The key comes from .env only.
// Known limits: every run pays the whole list again (a bill paid before is not skipped), and a bill that throws
// stops the run before the release step. Exit code 1 when a bill was refused.
// Pattern: zama-ai/sdk v3.10.0 examples/node-viem and guides/encrypt-decrypt.md.
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { MemoryStorage, ZamaSDK, type Address } from '@zama-fhe/sdk';
import { bscTestnet, type FheChain } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  parseEventLogs,
  stringToHex,
  type Abi,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBscTestnet } from 'viem/chains';

const GAS_PRICE = 100_000_000n; // 0.1 gwei, fixed
const MIN_BALANCE = parseEther('0.02'); // a wallet below this stops instead of running dry in the middle of a batch
const PENDING = 1; // AgentBudget.HoldStatus

const RPC = process.env.BSC_TESTNET_RPC_URL;
if (!RPC) throw new Error('Missing BSC_TESTNET_RPC_URL in .env');
const transport = http(RPC);
export const publicClient = createPublicClient({ chain: viemBscTestnet, transport });
if ((await publicClient.getChainId()) !== 97) throw new Error('Not BSC testnet (chainId 97): stopping');
export const fheChain = { ...bscTestnet, network: RPC } as const satisfies FheChain;

const deployment = (file: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../ignition/deployments/chain-97', file), 'utf8')) as Record<
    string,
    unknown
  >;
export const BUDGET = deployment('deployed_addresses.json')['AgentBudgetModule#AgentBudget'] as Address;
const budgetAbi = deployment('artifacts/AgentBudgetModule#AgentBudget.json').abi as Abi;

/** A wallet from `<NAME>_PRIVATE_KEY` in .env, with its own SDK instance (its own decrypt permits and cache). */
export function party(name: string) {
  const key = process.env[`${name.toUpperCase()}_PRIVATE_KEY`];
  if (!key) throw new Error(`Missing ${name.toUpperCase()}_PRIVATE_KEY in .env`);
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
export const payment = (id: bigint, index: bigint) => read('payments', [id, index]) as Promise<PaymentRecord>;

/** The arguments of our event `eventName` in a receipt (a transaction cannot return the new id or index). */
export const eventArgs = (receipt: TransactionReceipt, eventName: string) =>
  (parseEventLogs({ abi: budgetAbi, eventName, logs: receipt.logs })[0] as unknown as { args: Record<string, unknown> })
    .args;

/** Sends one transaction at the fixed gas price and waits for it. Stops if it reverts or the wallet is nearly empty. */
export async function send(from: Party, call: Call) {
  if ((await publicClient.getBalance({ address: from.address })) < MIN_BALANCE)
    throw new Error(`${from.name} has less than 0.02 tBNB: stopping`);
  const hash = await from.wallet.writeContract({ ...(call as Call & { abi: Abi }), gasPrice: GAS_PRICE });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${call.functionName} reverted: ${hash}`);
  console.log(`${from.name}: ${call.functionName} ${hash} gas ${String(receipt.gasUsed)}`);
  return receipt;
}

// The relayer answers late now and then, and a fresh handle cannot be decrypted before the coprocessors computed it.
async function retry<T>(what: string, fn: () => Promise<T>, tries = 20): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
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

/** Decrypts handles of `contract` that `who` has access to. */
export async function decrypt(who: Party, contract: Address, handles: Hex[]) {
  const clear = await retry('decrypt', () =>
    who.sdk.decryption.decryptValues(handles.map((h) => ({ encryptedValue: h, contractAddress: contract }))),
  );
  return handles.map((h) => clear[h] as bigint);
}

/** Sleeps until the chain clock reaches `timestamp` (seconds). */
export async function waitUntil(timestamp: bigint) {
  for (;;) {
    const now = (await publicClient.getBlock()).timestamp;
    if (now >= timestamp) return;
    // Node timers take at most 2^31-1 ms (24.8 days): a longer one fires at once and this loop would hammer the node.
    await sleep(Math.min(Number(timestamp - now) * 1000 + 1000, 2 ** 31 - 1));
  }
}

export type Bill = { vendor: Address; amount: string; memo: string }; // amount in the token's base units

/** Pays one bill: encrypts the amount for (AgentBudget, agent) and calls pay. Returns the index of the new payment. */
export async function payBill(agent: Party, id: bigint, bill: Bill) {
  const amount = BigInt(bill.amount);
  if (amount <= 0n) throw new Error(`Bill ${bill.memo}: the amount must be positive`);
  const receipt = await send(
    agent,
    budget('pay', [id, bill.vendor, ...(await encrypt(agent, BUDGET, amount)), stringToHex(bill.memo, { size: 32 })]),
  );
  return { index: eventArgs(receipt, 'Paid').index as bigint, receipt };
}

/** Releases every payment whose hold time is over: all of them, not only the ones that were really held. The agent
 *  cannot tell which were, and picking would show everyone (docs/PRIVACY.md). */
export async function releaseDue(agent: Party, id: bigint) {
  const max = Number(await read('MAX_RELEASE_BATCH'));
  const done: { indexes: bigint[]; receipt: TransactionReceipt }[] = [];
  for (let attempt = 1; ; attempt++) {
    try {
      const now = (await publicClient.getBlock()).timestamp;
      const count = (await read('paymentCount', [id])) as bigint;
      const due: bigint[] = [];
      // shortcut: reads every payment of the account each time, remember the first pending index once accounts get long
      for (let i = 0n; i < count; i++) {
        const p = await payment(id, i);
        if (p[6] === PENDING && p[5] <= now) due.push(i);
      }
      for (let i = 0; i < due.length; i += max) {
        const indexes = due.slice(i, i + max);
        done.push({ indexes, receipt: await send(agent, budget('releaseMany', [id, indexes])) });
      }
      return done;
    } catch (e) {
      // A batch fails as a whole when someone released or vetoed one of its payments first: read the state again.
      if (attempt >= 3) throw e;
      console.log(`  releaseMany: ${(e as Error).name}, reading the payments again`);
      await sleep(3000);
    }
  }
}

/** The whole unattended run: pay the bills, see what was accepted, wait for the hold time, release.
 *  `pay` sends one bill: a caller can put its own checks and records around payBill. */
export async function runAgent<B extends Bill>(
  agent: Party,
  id: bigint,
  bills: B[],
  pay: (agent: Party, id: bigint, bill: B) => ReturnType<typeof payBill> = payBill,
) {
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
  for (const [i, p] of paid.entries())
    console.log(
      `${p.bill.memo}: ${accepted[i] === 0n ? 'REFUSED, nothing was paid' : `accepted ${String(accepted[i])}`}`,
    );
  // Accepted is not yet received: above the owner's hidden threshold the money waits in the contract until released.
  await waitUntil(records.reduce((latest, r) => (r[5] > latest ? r[5] : latest), 0n));
  const releases = await releaseDue(agent, id);
  return { payments: paid.map((p, i) => ({ ...p, accepted: accepted[i] })), releases };
}

if (import.meta.main) {
  const [id, file = join(import.meta.dirname, 'bills.json')] = process.argv.slice(2);
  if (!id) throw new Error('Usage: node scripts/agent-pay.ts <accountId> [bills.json]');
  const agent = party('agent');
  const { payments } = await runAgent(agent, BigInt(id), JSON.parse(readFileSync(file, 'utf8')) as Bill[]);
  agent.sdk.terminate();
  if (payments.some((p) => p.accepted === 0n)) process.exitCode = 1; // lets a scheduler see that a bill was refused
}
