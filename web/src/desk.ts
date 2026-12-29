// The website's side of GuestDesk (contracts/GuestDesk.sol): a visitor without a wallet and without gas sends real
// testnet transactions. A key made here signs; the desk pays the fee; a public bundler sends it. This tab keeps the key
// while its payment may be held (steal/flow.ts), and nobody else gets it.
// Same steps as scripts/guest-try.ts.
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  BaseError,
  createClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEventLogs,
  RpcRequestError,
  type Address,
  type Hex,
} from 'viem';
import {
  bundlerActions,
  entryPoint07Address,
  formatUserOperationRequest,
  getUserOperationHash,
  type GetUserOperationReceiptReturnType,
} from 'viem/account-abstraction';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { budgetAbi, fheChain, publicClient, transport } from './chain.ts';
import record from './desk.json' with { type: 'json' };
import type { Saved, Theft } from './steal/flow.ts';

const DESK = record.guestDesk as Address;
const BUDGET = record.agentBudget as Address;
const ACCOUNT = BigInt(record.accountId);
const [RELEASED, VETOED] = [2, 3]; // AgentBudget.HoldStatus
const DAY_FULL = 'a7903f27'; // the error DayFull() of the desk, as the bundler quotes it
const EXPIRED = /\bAA22\b/; // the entry point's error: the day in the call data is over
const NO_GAS = /\bAA21\b/; // the entry point's error: the deposit of the desk does not cover the fee
const LIMIT = 90_000; // ms, for every step that waits for somebody else
const ENCRYPTING = 300_000; // ms: a slow computer or a phone does this by itself
const PATIENCE = 20_000; // ms for the result: the visitor can say no without it
const abi = parseAbi([
  'function guestPay(address guest, uint24 day, bytes32 encAmount, bytes proof)',
  'function guestVeto(address guest, uint24 day, uint256 index)',
  'function guestOf(uint256 index) view returns (address)',
  'function getNonce(address sender, uint192 key) view returns (uint256)',
  'event GuestPaid(address indexed guest, uint256 index)',
]);
// It takes 20 questions a minute from one address. Too many, and the browser sees no answer at all.
const POLL = 4000; // ms
const bundler = createClient({ transport: http('https://public.pimlico.io/v2/97/rpc', { retryCount: 0 }) }).extend(
  bundlerActions,
);

const inTime = <T>(what: string, answer: Promise<T>, ms = LIMIT) => {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    const late = Object.assign(new Error(`${what}: no answer within ${ms / 1000} s`), { late: true });
    timer = setTimeout(() => reject(late), ms);
  });
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** `saved`: the payment of an earlier load of the page, to go on with. */
export function startTheft(amount: number, saved?: Saved): Theft {
  const key = saved?.key ?? generatePrivateKey();
  const guest = privateKeyToAccount(key);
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
  let index = saved?.index === undefined ? undefined : BigInt(saved.index);
  /** The payment, once signed. Sent again it is the same operation, so nothing is paid twice. */
  let paying = saved?.paying as Awaited<ReturnType<typeof sign>> | undefined;

  /** Signs operation number `sequence` of this key. */
  async function sign(sequence: bigint, gas: bigint, call: (day: number) => Hex) {
    const [{ standard }, { timestamp }] = await Promise.all([
      bundler.request<{
        Method: 'pimlico_getUserOperationGasPrice';
        Parameters: [];
        ReturnType: { standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } };
      }>({ method: 'pimlico_getUserOperationGasPrice', params: [] }, { retryCount: 3 }),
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
    const hash = getUserOperationHash({
      chainId: record.chainId,
      entryPointAddress: entryPoint07Address,
      entryPointVersion: '0.7',
      userOperation: operation,
    });
    operation.signature = await guest.signMessage({ message: { raw: hash } });
    return { operation: formatUserOperationRequest(operation), hash };
  }
  /** Whether the chain has the payment of this key, as the entry point counts. */
  const mined = async () => {
    const args = [DESK, BigInt(guest.address)] as const;
    const nonce = await publicClient.readContract({
      address: entryPoint07Address,
      abi,
      functionName: 'getNonce',
      args,
    });
    return BigInt.asUintN(64, nonce) > 0n;
  };
  /** Sends it and waits until it is mined. An error with `unsure: true`: it may have arrived, or still do. */
  async function send({ operation, hash }: Awaited<ReturnType<typeof sign>>, again = false) {
    let over: Error | undefined;
    await bundler
      .request({
        method: 'eth_sendUserOperation',
        params: [operation, entryPoint07Address],
      })
      .catch((e: Error) => {
        // Without an answer it may have arrived, and one that did is refused the second time: the receipt tells.
        if (!(e instanceof BaseError && e.walk((x) => x instanceof RpcRequestError))) return;
        const full = e.message.toLowerCase().includes(DAY_FULL);
        const dry = NO_GAS.test(e.message);
        Object.assign(e, { full, dry });
        if (!again) throw e;
        if (full || dry || EXPIRED.test(e.message)) over = e;
      });
    const unsure = (e: unknown) => Object.assign(new Error(`Sent, but no answer: ${e}`), { unsure: true });
    const end = Date.now() + LIMIT;
    let done: GetUserOperationReceiptReturnType | undefined;
    while (!done)
      try {
        done = await bundler.getUserOperationReceipt({ hash });
      } catch (e) {
        if (Date.now() > end) throw unsure(e);
        await sleep(POLL);
        if (over && !(await mined().catch(() => true))) throw over; // it never arrived, and now it cannot
      }
    if (!done.success) throw new Error(`Mined, but it failed: ${done.reason ?? 'no reason given'}`);
    await publicClient
      .waitForTransactionReceipt({ hash: done.receipt.transactionHash, timeout: LIMIT })
      .catch((e: unknown) => {
        throw unsure(e);
      });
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
      await inTime('encrypt', locked, ENCRYPTING);
    },
    async pay(signed) {
      const again = paying !== undefined;
      if (!paying) {
        const { encryptedValues, inputProof } = await locked!;
        paying = await sign(0n, 2_000_000n, (day) =>
          encodeFunctionData({
            abi,
            functionName: 'guestPay',
            args: [guest.address, day, encryptedValues[0] as Hex, inputProof as Hex],
          }),
        );
      }
      signed();
      const { tx, logs } = await send(paying, again).catch((e: unknown) => {
        if (!(e as { unsure?: boolean }).unsure) paying = undefined;
        throw e;
      });
      const own = logs.filter((log) => log.address.toLowerCase() === DESK.toLowerCase());
      const [paid] = parseEventLogs({ abi, eventName: 'GuestPaid', logs: own, args: { guest: guest.address } });
      if (!paid) throw new Error('The desk did not say which payment it made');
      index = paid.args.index;
      return { index, tx };
    },
    save: () => (index === undefined ? { key, paying } : { key, index: Number(index) }),
    async open() {
      // Asked again until the time is up: a slower node does not know the payment yet, a fresh amount is not ready at once,
      // and Zama refuses a permit "from the future" while the visitor's clock is a few seconds fast. The permit is kept,
      // so it is old enough the next time.
      const signal = AbortSignal.timeout(PATIENCE);
      for (;;)
        try {
          const [, , amountHandle, , heldHandle] = await payment();
          const ask = [amountHandle, heldHandle].map((encryptedValue) => ({ encryptedValue, contractAddress: BUDGET }));
          const clear = await inTime('decrypt', sdk.decryption.decryptValues(ask, { signal }));
          return { accepted: clear[amountHandle] as bigint, held: clear[heldHandle] as bigint };
        } catch (e) {
          if (signal.aborted) throw e;
          await sleep(2000);
        }
    },
    async veto() {
      const vetoed = async () => {
        const status = (await payment())[6];
        if (status === RELEASED) throw Object.assign(new Error('Released'), { missed: true });
        return status === VETOED;
      };
      const forWhom = await publicClient.readContract({ address: DESK, abi, functionName: 'guestOf', args: [index!] });
      if (await vetoed()) return undefined; // an earlier try did arrive
      // The desk takes one no for a payment. It was mined, and failed.
      if (forWhom !== guest.address) throw Object.assign(new Error('The no is used up'), { spent: true });
      const no = await sign(1n, 500_000n, (day) =>
        encodeFunctionData({ abi, functionName: 'guestVeto', args: [guest.address, day, index!] }),
      );
      const { tx } = await send(no).catch((e: unknown) => {
        if (!(e as { unsure?: boolean }).unsure) throw e;
        return { tx: undefined }; // the chain is asked, not the bundler
      });
      for (let tries = 0; !(await vetoed()); await sleep(1000))
        if (++tries > 10) throw new Error('The chain does not say vetoed');
      return tx;
    },
    end: () => sdk.terminate(),
  };
}
