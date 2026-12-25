// The website's side of GuestDesk (contracts/GuestDesk.sol): a visitor without a wallet and without gas sends real
// testnet transactions. A key made here, kept in memory only, signs; the desk pays the fee; a public bundler sends it.
// Same steps as scripts/guest-try.ts.
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  createClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
} from 'viem';
import {
  bundlerActions,
  entryPoint07Address,
  formatUserOperationRequest,
  getUserOperationHash,
} from 'viem/account-abstraction';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { budgetAbi, fheChain, publicClient, transport } from './chain.ts';
import record from './desk.json' with { type: 'json' };
import type { Theft } from './steal/flow.ts';

const DESK = record.guestDesk as Address;
const BUDGET = record.agentBudget as Address;
const ACCOUNT = BigInt(record.accountId);
const VETOED = 3; // AgentBudget.HoldStatus
const DAY_FULL = 'a7903f27'; // the error DayFull() of the desk, as the bundler quotes it
const LIMIT = 90_000; // ms, for every step that waits for somebody else
const PATIENCE = 20_000; // ms for the result: the visitor can say no without it
const abi = parseAbi([
  'function guestPay(address guest, uint24 day, bytes32 encAmount, bytes proof)',
  'function guestVeto(address guest, uint24 day, uint256 index)',
  'event GuestPaid(address indexed guest, uint256 index)',
]);
const bundler = createClient({ transport: http('https://public.pimlico.io/v2/97/rpc'), pollingInterval: 1500 }).extend(
  bundlerActions,
);

const inTime = <T>(what: string, answer: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer within ${LIMIT / 1000} s`)), LIMIT);
  });
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function startTheft(amount: number): Theft {
  const guest = privateKeyToAccount(generatePrivateKey());
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient: createWalletClient({ account: guest, chain: publicClient.chain, transport }),
      storage: new MemoryStorage(),
      relayers: { [fheChain.id]: web() },
    }),
  );
  let locked: ReturnType<typeof sdk.encrypt> | undefined;
  let index: bigint | undefined;

  /** Signs and sends operation number `sequence` of this key and waits until it is mined. */
  async function act(sequence: bigint, gas: bigint, call: (day: number) => Hex) {
    const [{ standard }, { timestamp }] = await Promise.all([
      bundler.request<{
        Method: 'pimlico_getUserOperationGasPrice';
        Parameters: [];
        ReturnType: { standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } };
      }>({ method: 'pimlico_getUserOperationGasPrice', params: [] }),
      publicClient.getBlock(), // the clock of the visitor can be wrong
    ]);
    const operation = {
      sender: DESK,
      nonce: (BigInt(guest.address) << 64n) | sequence,
      callData: call(Math.floor(Number(timestamp) / 86_400)),
      // Fixed: the desk refuses the high values that an estimate would try.
      callGasLimit: gas,
      verificationGasLimit: 100_000n,
      preVerificationGas: 60_000n,
      maxFeePerGas: BigInt(standard.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(standard.maxPriorityFeePerGas),
      signature: '0x' as Hex,
    };
    const raw = getUserOperationHash({
      chainId: record.chainId,
      entryPointAddress: entryPoint07Address,
      entryPointVersion: '0.7',
      userOperation: operation,
    });
    operation.signature = await guest.signMessage({ message: { raw } });
    const hash = await bundler.request({
      method: 'eth_sendUserOperation',
      params: [formatUserOperationRequest(operation), entryPoint07Address],
    });
    const done = await bundler.waitForUserOperationReceipt({ hash, timeout: LIMIT });
    if (!done.success) throw new Error(`Mined, but it failed: ${done.reason ?? 'no reason given'}`);
    await publicClient.waitForTransactionReceipt({ hash: done.receipt.transactionHash, timeout: LIMIT });
    return { tx: done.receipt.transactionHash, logs: done.logs };
  }
  const payment = () =>
    publicClient.readContract({
      address: BUDGET,
      abi: budgetAbi,
      functionName: 'payments',
      args: [ACCOUNT, index!],
    });

  return {
    async ready() {
      locked ??= sdk.encrypt({
        values: [{ value: BigInt(amount) * 10n ** BigInt(record.decimals), type: 'euint64' }],
        contractAddress: BUDGET,
        userAddress: DESK, // the desk pays, not the visitor
      });
      await inTime('encrypt', locked);
    },
    async pay() {
      const { encryptedValues, inputProof } = await locked!;
      const { tx, logs } = await act(0n, 2_000_000n, (day) =>
        encodeFunctionData({
          abi,
          functionName: 'guestPay',
          args: [guest.address, day, encryptedValues[0] as Hex, inputProof as Hex],
        }),
      ).catch((e: unknown) => {
        throw Object.assign(e as Error, {
          full: String((e as Error).message)
            .toLowerCase()
            .includes(DAY_FULL),
        });
      });
      const own = logs.filter((log) => log.address.toLowerCase() === DESK.toLowerCase());
      const [paid] = parseEventLogs({ abi, eventName: 'GuestPaid', logs: own, args: { guest: guest.address } });
      if (!paid) throw new Error('The desk did not say which payment it made');
      index = paid.args.index;
      return { index, tx };
    },
    async open() {
      const [, , amountHandle, , heldHandle] = await payment();
      const handles = [amountHandle, heldHandle];
      const ask = handles.map((encryptedValue) => ({ encryptedValue, contractAddress: BUDGET }));
      // Asked again until the time is up: a fresh amount is not ready at once, and Zama refuses a permit "from the future"
      // while the visitor's clock is a few seconds fast. The permit is kept, so it is old enough the next time.
      const signal = AbortSignal.timeout(PATIENCE);
      for (;;)
        try {
          const clear = await inTime('decrypt', sdk.decryption.decryptValues(ask, { signal }));
          return { accepted: clear[amountHandle] as bigint, held: clear[heldHandle] as bigint };
        } catch (e) {
          if (signal.aborted) throw e;
          await sleep(2000);
        }
    },
    async veto() {
      const vetoed = async () => (await payment())[6] === VETOED;
      if (await vetoed()) return undefined; // an earlier try did arrive
      const { tx } = await act(1n, 500_000n, (day) =>
        encodeFunctionData({ abi, functionName: 'guestVeto', args: [guest.address, day, index!] }),
      );
      for (let tries = 0; !(await vetoed()); await sleep(1000))
        if (++tries > 10) throw new Error('The chain does not say vetoed');
      return tx;
    },
    end: () => sdk.terminate(),
  };
}
