// One complete visit to GuestDesk on BSC testnet, the way the website does it: a throwaway key, no wallet, no gas. Pays
// (as the thief), says no (as the owner), then reads what had been held. Prints the time of every step.
// Run from the repository root after setup-desk.ts: node scripts/guest-try.ts [amount in USDC, default 40]
// Reads only BSC_TESTNET_RPC_URL from .env. An amount up to 10 is paid at once and one above 50 moves 0: then the veto
// has nothing to bring back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Address } from '@zama-fhe/sdk';
import {
  createClient,
  encodeFunctionData,
  formatEther,
  formatUnits,
  http,
  parseAbi,
  parseEventLogs,
  parseUnits,
  type Hex,
} from 'viem';
import {
  bundlerActions,
  entryPoint07Address,
  formatUserOperationRequest,
  getUserOperationHash,
} from 'viem/account-abstraction';
import { generatePrivateKey } from 'viem/accounts';

import { BUDGET, decrypt, encrypt, party, payment, publicClient } from './agent-pay.ts';

const setup = JSON.parse(readFileSync(join(import.meta.dirname, '../evidence/guest-desk.json'), 'utf8')) as {
  guestDesk: Address;
  agentBudget: Address;
  accountId: string;
};
assert.equal(setup.agentBudget, BUDGET, 'evidence/guest-desk.json belongs to another AgentBudget: run setup-desk.ts');
const DESK = setup.guestDesk;
const id = BigInt(setup.accountId);
const deskAbi = parseAbi([
  'function guestPay(address guest, uint24 day, bytes32 encAmount, bytes proof)',
  'function guestVeto(address guest, uint24 day, uint256 index)',
  'event GuestPaid(address indexed guest, uint256 index)',
]);
const VETOED = 3; // AgentBudget.HoldStatus

const bundler = createClient({ transport: http('https://public.pimlico.io/v2/97/rpc') }).extend(bundlerActions);
process.env.GUEST_PRIVATE_KEY = generatePrivateKey();
const guest = party('guest');
const amount = parseUnits(process.argv[2] ?? '40', 6);

const start = performance.now();
async function timed<T>(what: string, fn: () => Promise<T>) {
  const from = performance.now();
  const result = await fn();
  console.log(`${what}: ${((performance.now() - from) / 1000).toFixed(1)} s`);
  return result;
}
const today = async () => Math.floor(Number((await publicClient.getBlock()).timestamp) / 86_400);

/** Signs and sends operation number `sequence` of this guest and waits until it is mined. */
async function act(name: string, sequence: bigint, callData: Hex, callGasLimit: bigint) {
  const { standard } = await timed(`${name}: read the fee`, () =>
    bundler.request<{
      Method: 'pimlico_getUserOperationGasPrice';
      Parameters: [];
      ReturnType: { standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } };
    }>({ method: 'pimlico_getUserOperationGasPrice', params: [] }),
  );
  const operation = {
    sender: DESK,
    nonce: (BigInt(guest.address) << 64n) | sequence,
    callData,
    callGasLimit,
    verificationGasLimit: 100_000n,
    preVerificationGas: 60_000n,
    maxFeePerGas: BigInt(standard.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(standard.maxPriorityFeePerGas),
    signature: '0x' as Hex,
  };
  const raw = getUserOperationHash({
    chainId: 97,
    entryPointAddress: entryPoint07Address,
    entryPointVersion: '0.7',
    userOperation: operation,
  });
  operation.signature = await timed(`${name}: sign`, () => guest.wallet.account.signMessage({ message: { raw } }));
  const hash = await timed(`${name}: send`, () =>
    bundler.request({
      method: 'eth_sendUserOperation',
      params: [formatUserOperationRequest(operation), entryPoint07Address],
    }),
  );
  const result = await timed(`${name}: wait until it is mined`, () =>
    bundler.waitForUserOperationReceipt({ hash, timeout: 120_000 }),
  );
  console.log(
    `  ${result.receipt.transactionHash} gas ${String(result.actualGasUsed)}, ${formatEther(result.actualGasCost)} tBNB`,
  );
  if (!result.success) throw new Error(`${name} was mined but failed: ${result.reason ?? 'no reason given'}`);
  // Our node may be behind the one of the bundler.
  await publicClient.waitForTransactionReceipt({ hash: result.receipt.transactionHash });
  return result.logs;
}

const encrypted = await timed('encrypt', () => encrypt({ ...guest, address: DESK }, BUDGET, amount));
const logs = await act(
  'pay',
  0n,
  encodeFunctionData({
    abi: deskAbi,
    functionName: 'guestPay',
    args: [guest.address, await today(), encrypted[0], encrypted[1]],
  }),
  2_000_000n,
);
const { index } = parseEventLogs({ abi: deskAbi, eventName: 'GuestPaid', logs })[0]!.args;
const record = await payment(id, index);
await act(
  'veto',
  1n,
  encodeFunctionData({ abi: deskAbi, functionName: 'guestVeto', args: [guest.address, await today(), index] }),
  500_000n,
);
assert.equal((await payment(id, index))[6], VETOED, 'the payment is not vetoed');
console.log(`payment ${String(index)} vetoed, whole visit ${((performance.now() - start) / 1000).toFixed(1)} s`);
// Last on purpose: the veto must not wait for the decryption service.
const [accepted, held] = await timed('decrypt', () => decrypt(guest, BUDGET, [record[2], record[4]]));
console.log(
  `  asked for ${formatUnits(amount, 6)}, accepted ${formatUnits(accepted!, 6)}, held ${formatUnits(held!, 6)}`,
);
process.exit(0); // the SDK workers keep the process alive
