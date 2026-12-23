// Live, read-only look at the budget on BSC testnet for a visitor without a wallet. Sends no transaction.
import { MemoryStorage, NotEntitledError, ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet, type FheChain } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { createPublicClient, createWalletClient, hexToString, http, parseAbi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBscTestnet } from 'viem/chains';
import record from './record.json' with { type: 'json' };

const RPC = 'https://bsc-testnet-dataseed.bnbchain.org'; // public node
const BUDGET = record.agentBudget as Address;
const transport = http(RPC);
const publicClient = createPublicClient({ chain: viemBscTestnet, transport });
const fheChain = { ...bscTestnet, network: RPC } as const satisfies FheChain;

// The getter of AgentBudget.payments: struct Payment in order, handles as bytes32, HoldStatus as uint8.
const abi = parseAbi([
  'function payments(uint256 id, uint256 index) view returns (address vendor, uint64 timestamp, bytes32 amount, bytes32 memo, bytes32 held, uint64 releaseAt, uint8 status)',
]);
// AgentBudget.HoldStatus. `released` does not mean money moved: a refused payment is released too, with an encrypted 0.
const STATUS = ['paid', 'pending', 'released', 'vetoed'] as const;

/** One payment as it is on chain right now. Throws when the node does not answer, or answers with a payment that is not there. */
export async function readPayment(index: number) {
  const [vendor, timestamp, amountHandle, memo, heldHandle, releaseAt, status] = await publicClient.readContract({
    address: BUDGET,
    abi,
    functionName: 'payments',
    args: [BigInt(record.accountId), BigInt(index)],
  });
  // A real payment always has both. Zeros would later "decrypt" to 0 and look like a leak.
  if (!BigInt(vendor) || !BigInt(amountHandle)) throw new Error('The node answered with an empty payment');
  return {
    status: STATUS[status]!,
    vendor,
    memo: hexToString(memo, { size: 32 }),
    paidAt: new Date(Number(timestamp) * 1000),
    releaseAt: new Date(Number(releaseAt) * 1000),
    // All the public chain holds instead of an amount: the 32-byte name of a ciphertext.
    amountHandle,
    heldHandle,
  };
}

export type DecryptAttempt = { account: Address } & (
  | { result: 'refused' } // the on-chain access list was read and this account is not on it
  // node, relayer or SDK trouble: says nothing about access
  | { result: 'unavailable'; reason: string; needsReload: boolean }
  | { result: 'decrypted'; value: bigint }
);

/** A file of the SDK that did not download. The SDK keeps that failure for good ("Retry is not supported"). */
const filePartLost = (e: unknown): boolean =>
  e instanceof Error &&
  (/dynamically imported module|importing a module script failed/i.test(e.message) || filePartLost(e.cause));

/** A stranger tries to decrypt an amount: a key made here, kept in memory only, through the official SDK. */
export async function tryDecrypt(encryptedValue: Hex, timeoutMs = 60_000): Promise<DecryptAttempt> {
  const wallet = createWalletClient({
    account: privateKeyToAccount(generatePrivateKey()),
    chain: viemBscTestnet,
    transport,
  });
  const account = wallet.account.address;
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient: wallet,
      storage: new MemoryStorage(),
      relayers: { [fheChain.id]: web() },
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const clear = await Promise.race([
      sdk.decryption.decryptValues([{ encryptedValue, contractAddress: BUDGET }]),
      // The SDK itself waits up to an hour for the relayer, and has no limit on its start-up.
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`No answer within ${timeoutMs / 1000} s`)), timeoutMs);
      }),
    ]);
    return { account, result: 'decrypted', value: clear[encryptedValue] as bigint };
  } catch (e) {
    // Only the SDK's "not on the access list" counts as a refusal (as in scripts/run-bsc-testnet.ts).
    if (e instanceof NotEntitledError) return { account, result: 'refused' };
    const reason = `${(e as Error).name}: ${(e as Error).message.split('\n')[0]!}`;
    return { account, result: 'unavailable', reason, needsReload: filePartLost(e) };
  } finally {
    clearTimeout(timer);
    sdk.terminate();
  }
}
