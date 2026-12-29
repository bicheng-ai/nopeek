// The real chain and the real wallet behind flow.ts: AgentBudget and the test money on BSC testnet, through viem, and
// Zama's SDK for what is encrypted. The wallet signs, this page never sees a key.
import { approveContract, confidentialTransferAndCallContract, wrapContract, ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  createWalletClient,
  custom,
  encodeAbiParameters,
  getAddress,
  isAddressEqual,
  multicall3Abi,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
} from 'viem';
import { fheChain, publicClient } from '../chain.ts';
import record from '../desk.json' with { type: 'json' };
import type { Chain, Wallet } from './flow.ts';
import { sentBut, type Account, type Payment } from './rules.ts';
import { isTestnet, toTestnet, type Provider } from './wallet.ts';

const BUDGET = record.agentBudget as Address;
const TOKEN: Address = '0xbD875FBC6048461f703691793049Da082CeF9e78'; // official cUSDCMock
const USDC: Address = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC'; // official USDCMock: anyone can mint
const MULTICALL = publicClient.chain.contracts.multicall3.address;

export const budgetAbi = parseAbi([
  'function accountCount() view returns (uint256)',
  'function accountInfo(uint256 id) view returns (address owner, address agent, address auditor, bool paused)',
  'function accountHandles(uint256 id) view returns (bytes32 balance, bytes32 spent, bytes32 perTxCap)',
  'function policy(uint256 id) view returns (bytes32 periodCap, bytes32 periodSpent, uint32 periodLength, uint64 periodIndex, bytes32 holdThreshold, uint32 holdSeconds)',
  'function holdWindow(uint256 id) view returns (bytes32 unheld, uint32 window, uint64 index)',
  'function refusals(uint256 id) view returns (bytes32 count, bytes32 limit)',
  'function paymentCount(uint256 id) view returns (uint256)',
  'function payments(uint256 id, uint256 index) view returns (address vendor, uint64 timestamp, bytes32 amount, bytes32 memo, bytes32 held, uint64 releaseAt, uint8 status)',
  'function isVendor(uint256 id, address vendor) view returns (bool)',
  'function openAccount(address agent, address auditor) returns (uint256 id)',
  'function setVendor(uint256 id, address vendor, bool allowed)',
  'function setPaused(uint256 id, bool paused)',
  'function setAgent(uint256 id, address agent)',
  'function setAuditor(uint256 id, address auditor)',
  'function setPerTxCap(uint256 id, bytes32 encCap, bytes proof)',
  'function setPeriodCap(uint256 id, bytes32 encCap, bytes proof, uint32 periodLength)',
  'function setHoldPolicy(uint256 id, bytes32 encThreshold, bytes proof, uint32 holdSeconds, uint32 windowSeconds)',
  'function setRefusalLimit(uint256 id, bytes32 encLimit, bytes proof)',
  'function veto(uint256 id, uint256 index)',
  'function reclaim(uint256 id, bytes32 encAmount, bytes proof)',
  'function shareWithAuditor(uint256 id, uint256[] indexes)',
  'function shareTotals(uint256 id)',
  'event AccountOpened(uint256 indexed id, address indexed owner, address indexed agent, address auditor)',
]);
const usdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function balanceOf(address who) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
]);
const tokenAbi = parseAbi(['function confidentialBalanceOf(address who) view returns (bytes32)']);

const budget = { address: BUDGET, abi: budgetAbi } as const;
/** Many reads in one request, 200 at a time: the public node refuses larger ones. */
const together = { allowFailure: false, batchSize: 14_000 } as const;
const upTo = (n: bigint, from = 0) => Array.from({ length: Math.max(0, Number(n) - from) }, (_, i) => from + i);

/** The newest block this page knows of. The public address is several nodes, and some are behind. */
let newest = 0n;
export const mined = (block: bigint) => void (newest = block > newest ? block : newest);
/** Reads everything at one block, never one from before a transaction of this page. */
async function atOneBlock<T>(read: (blockNumber: bigint) => Promise<T>) {
  for (let left = 4; ; left--) {
    try {
      mined((await publicClient.getBlockNumber({ cacheTime: 0 })) - 3n); // most nodes have that one
      return await read(newest);
    } catch (e) {
      if (left === 0) throw e;
      await new Promise((next) => setTimeout(next, 700));
    }
  }
}

export const chain: Chain = {
  // Without events: public nodes answer them for a short range of blocks only.
  // shortcut: one read per account there is, about 5000 are fine; more need an index.
  async find(owner) {
    const ids = upTo(await publicClient.readContract({ ...budget, functionName: 'accountCount' })).map((i) =>
      BigInt(i + 1),
    );
    const infos = await publicClient.multicall({
      ...together,
      contracts: ids.map((id) => ({ ...budget, functionName: 'accountInfo', args: [id] }) as const),
    });
    return ids.filter((_, i) => isAddressEqual(infos[i]![0], owner));
  },
  read: (id, owner, vendors, before) =>
    atOneBlock(async (blockNumber) => {
      const at = { ...together, blockNumber } as const;
      const one = { ...budget, args: [id] } as const;
      const [info, [balance, spent, perPay], policy, [, windowSeconds], [refused, refusalLimit], count, time, usdc, allowance, sealed] = // prettier-ignore
        await publicClient.multicall({
          ...at,
          contracts: [
            { ...one, functionName: 'accountInfo' },
            { ...one, functionName: 'accountHandles' },
            { ...one, functionName: 'policy' },
            { ...one, functionName: 'holdWindow' },
            { ...one, functionName: 'refusals' },
            { ...one, functionName: 'paymentCount' },
            { address: MULTICALL, abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp' },
            { address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [owner] },
            { address: USDC, abi: usdcAbi, functionName: 'allowance', args: [owner, TOKEN] },
            { address: TOKEN, abi: tokenAbi, functionName: 'confidentialBalanceOf', args: [owner] },
          ],
        });
      const [perDay, , periodSeconds, , free, holdSeconds] = policy;
      // A payment that is over never changes again: only the pending ones and the new ones are read.
      const settled = new Map(before?.payments.filter((p) => p.status !== 1).map((p) => [p.index, p]));
      const wanted = upTo(count).filter((i) => !settled.has(i));
      const read = await publicClient.multicall({
        ...at,
        contracts: wanted.map((i) => ({ ...budget, functionName: 'payments', args: [id, BigInt(i)] }) as const),
      });
      wanted.forEach((index, i) => {
        const [vendor, paidAt, amount, memo, held, releaseAt, status] = read[i]!;
        settled.set(index, {
          index,
          vendor,
          at: Number(paidAt),
          amount,
          memo,
          held,
          releaseAt: Number(releaseAt),
          status,
        });
      });
      const payments = upTo(count).map((i): Payment => settled.get(i)!);
      const known = [...new Set([...vendors, ...payments.map((p) => p.vendor)].map((v) => getAddress(v)))];
      const listed = await publicClient.multicall({
        ...at,
        contracts: known.map((vendor) => ({ ...budget, functionName: 'isVendor', args: [id, vendor] }) as const),
      });
      const [, agent, auditor, paused] = info;
      return {
        ...{ id, owner: info[0], agent, auditor, paused, balance, spent, perPay, perDay, free },
        ...{ periodSeconds, holdSeconds, windowSeconds, refused, refusalLimit, payments },
        vendors: known.filter((_, i) => listed[i]),
        cash: { usdc, allowance, sealed },
        time: Number(time),
      } satisfies Account;
    }),
  gas: (owner) => publicClient.getBalance({ address: owner }),
};

/** One transaction by its name in flow.ts. The names of AgentBudget are its own. */
export function transaction(owner: Address, name: string, args: unknown[]) {
  switch (name) {
    case 'mint':
      return { address: USDC, abi: usdcAbi, functionName: name, args: [owner, args[0]] };
    case 'approve':
      return approveContract(USDC, TOKEN, args[0] as bigint);
    case 'wrap':
      return wrapContract(TOKEN, owner, args[0] as bigint);
    case 'fund': {
      const [id, handle, proof] = args as [bigint, Hex, Hex];
      const data = encodeAbiParameters([{ type: 'uint256' }], [id]);
      return confidentialTransferAndCallContract(TOKEN, BUDGET, handle, proof, data);
    }
    default:
      return { ...budget, functionName: name, args };
  }
}

const LIMIT = 180_000; // ms for encrypting: three amounts on a slow computer
const PATIENCE = 20_000; // ms for decrypting: the page asks again
const inTime = <T>(ms: number, answer: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    const late = Object.assign(new Error(`No answer within ${ms / 1000} s`), { name: 'TimeoutError' });
    timer = setTimeout(() => reject(late), ms);
  });
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
};

/** `ask` false: only when the person has let this page in before. */
export async function connect(provider: Provider, ask: boolean): Promise<Wallet> {
  const [first] = await provider.request({ method: ask ? 'eth_requestAccounts' : 'eth_accounts' });
  if (!first) throw new Error('The wallet shows no account');
  const address = getAddress(first);
  const walletClient = createWalletClient({
    account: address,
    chain: publicClient.chain,
    transport: custom(provider, { retryCount: 0 }), // or a question that was refused comes back
  });
  // The permit and its key pair stay in this browser (IndexedDB): one signature a week, not one per visit.
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient,
      relayers: { [fheChain.id]: web() },
      permitTTL: 7,
    }),
  );
  const readable = [BUDGET, TOKEN];
  return {
    address,
    onChain: () => isTestnet(provider),
    switchChain: () => toTestnet(provider),
    permitted: () => inTime(PATIENCE, sdk.permits.hasPermit(readable)),
    permit: () => sdk.permits.grantPermit(readable),
    async decrypt(handles) {
      const ask = handles.map(({ handle, token }) => ({
        encryptedValue: handle,
        contractAddress: token ? TOKEN : BUDGET,
      }));
      const signal = AbortSignal.timeout(PATIENCE);
      const clear = await inTime(PATIENCE, sdk.decryption.decryptValues(ask, { signal }));
      return new Map(handles.map(({ handle }) => [handle, clear[handle] as bigint]));
    },
    async encrypt(to, values) {
      const { encryptedValues, inputProof } = await inTime(
        LIMIT,
        sdk.encrypt({
          values: values.map((value) => ({ value, type: 'euint64' as const })),
          contractAddress: to === 'token' ? TOKEN : BUDGET,
          userAddress: address,
        }),
      );
      return { handles: [...encryptedValues], proof: inputProof };
    },
    async send(name, args, sent) {
      const call = transaction(address, name, args) as Parameters<typeof walletClient.writeContract>[0];
      // Tried on the public node first: what would fail is said here, not by the wallet after a fee.
      const gas = await publicClient.estimateContractGas({ ...call, account: address });
      const hash = await walletClient.writeContract({ ...call, gas: (gas * 12n) / 10n });
      sent();
      let cancelled = false;
      const receipt = await publicClient
        .waitForTransactionReceipt({
          hash,
          confirmations: 3, // the next question may go to a slower node
          pollingInterval: 1000,
          timeout: 120_000,
          onReplaced: ({ reason }) => (cancelled = reason !== 'repriced'),
        })
        .catch((e: unknown) => {
          throw sentBut(e);
        });
      if (cancelled) throw Object.assign(new Error('Cancelled in the wallet'), { code: 4001 });
      if (receipt.status !== 'success') throw Object.assign(new Error(name), { name: 'RevertError' });
      mined(receipt.blockNumber);
      const logs = receipt.logs.filter((log) => isAddressEqual(log.address, BUDGET));
      return { id: parseEventLogs({ abi: budgetAbi, eventName: 'AccountOpened', logs })[0]?.args.id };
    },
    async forget() {
      await sdk.permits.clear();
      sdk.terminate();
    },
  };
}
