// desk.ts without the network: node, bundler and Zama's SDK are played here. Sends nothing.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  createWalletClient,
  encodeAbiParameters,
  encodeEventTopics,
  numberToHex,
  pad,
  parseAbi,
  parseAbiParameters,
  toHex,
  zeroAddress,
  type Hex,
} from 'viem';
import { entryPoint07Address } from 'viem/account-abstraction';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { fheChain, publicClient, transport } from '../src/chain.ts';
import { startTheft } from '../src/desk.ts';
import record from '../src/desk.json' with { type: 'json' };

const word = (n: number) => toHex(n, { size: 32 });
const TX = word(7);
const [AMOUNT, HELD] = [word(10), word(11)];
const BLOCK = { number: '0x64', timestamp: '0x6950a000', transactions: [] };
const EMPTY = { error: { code: -32500, message: "UserOperation reverted with reason: AA21 didn't pay prefund" } };
type Answer = { result: unknown } | { error: { code: number; message: string } };
/** What a method answers in place of the usual. */
let odd: Record<string, () => Answer | undefined>;
let encrypt: ReturnType<typeof mock.method>;

const event = parseAbi(['event GuestPaid(address indexed guest, uint256 index)']);
function usual(method: string, params: any[]): unknown {
  const receipt = { transactionHash: TX, blockNumber: '0x60', blockHash: TX, status: '0x1', logs: [], type: '0x2' };
  switch (method) {
    case 'pimlico_getUserOperationGasPrice':
      return { standard: { maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1' } };
    case 'eth_getBlockByNumber':
      return BLOCK;
    case 'eth_blockNumber':
      return '0x64';
    case 'eth_sendUserOperation':
      guest = numberToHex(BigInt(params[0].nonce) >> 64n, { size: 20 });
      return TX;
    case 'eth_getUserOperationReceipt': {
      const topics = encodeEventTopics({ abi: event, eventName: 'GuestPaid', args: { guest } });
      const log = { address: record.guestDesk, topics, data: word(3), blockNumber: '0x60', logIndex: '0x0', transactionIndex: '0x0', transactionHash: TX, blockHash: TX, removed: false }; // prettier-ignore
      return { success: true, userOpHash: TX, nonce: '0x0', actualGasCost: '0x1', actualGasUsed: '0x1', logs: [log], receipt }; // prettier-ignore
    }
    case 'eth_getTransactionReceipt':
      return receipt;
    case 'eth_call':
      if (params[0].to.toLowerCase() === entryPoint07Address.toLowerCase()) return word(minedOps);
      if (params[0].to.toLowerCase() === record.guestDesk.toLowerCase()) return pad(vetoLeft ? guest : zeroAddress);
      return encodeAbiParameters(parseAbiParameters('address, uint64, bytes32, bytes32, bytes32, uint64, uint8'), [
        record.guestDesk as Hex,
        1n,
        AMOUNT,
        word(1),
        HELD,
        2n,
        1,
      ]);
  }
  throw new Error(`not expected: ${method}`);
}
let guest: Hex;
let minedOps: number; // of the key, as the entry point counts them
let vetoLeft: boolean; // the desk forgets the guest of a payment with the first no

beforeEach(() => {
  odd = {};
  minedOps = 0;
  vetoLeft = true;
  mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init!.body));
    return Response.json({ jsonrpc: '2.0', id, ...(odd[method]?.() ?? { result: usual(method, params) }) });
  });
  // With the four letters of the entry point's error in it: the bundler client quotes what was sent.
  const sealed = { encryptedValues: [word(5)], inputProof: '0x00AA21aa2100' };
  encrypt = mock.method(ZamaSDK.prototype, 'encrypt', async () => sealed);
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

test('encrypting has five minutes, and when they are over the same work goes on for the next press', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: (sealed: unknown) => void;
  encrypt.mock.mockImplementation(() => new Promise((done) => (finish = done)));
  const theft = startTheft(40);
  let end: unknown;
  const first = theft.ready().catch((e) => (end = e));
  mock.timers.tick(299_000);
  await new Promise(setImmediate);
  assert.equal(end, undefined);
  mock.timers.tick(1_000);
  await first;
  assert.equal((end as { late?: boolean }).late, true);
  const second = theft.ready();
  finish({ encryptedValues: [word(5)], inputProof: '0x00' });
  await second;
  assert.equal(encrypt.mock.callCount(), 1);
  theft.end();
});

test('an empty gas deposit is told apart from every other refusal, for the payment and for the no', async () => {
  const theft = startTheft(40);
  await theft.ready();
  odd.eth_sendUserOperation = () => EMPTY;
  await assert.rejects(
    theft.pay(() => undefined),
    { dry: true },
  );
  odd.eth_sendUserOperation = () => ({ error: { code: -32500, message: 'reverted: 0xa7903f27' } });
  await assert.rejects(
    theft.pay(() => undefined),
    { dry: false, full: true },
  );
  odd.eth_sendUserOperation = () => ({ error: { code: -32602, message: 'busy' } });
  await assert.rejects(
    theft.pay(() => undefined),
    { dry: false, full: false },
  );
  delete odd.eth_sendUserOperation;
  await theft.pay(() => undefined);
  odd.eth_sendUserOperation = () => EMPTY;
  await assert.rejects(theft.veto(), { dry: true });
  theft.end();
});

test('a node that does not know the new payment yet is asked again', async () => {
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient: createWalletClient({
        account: privateKeyToAccount(generatePrivateKey()),
        chain: publicClient.chain,
        transport,
      }),
      storage: new MemoryStorage(),
      relayers: { [fheChain.id]: web() },
    }),
  );
  mock.method(Object.getPrototypeOf(sdk.decryption), 'decryptValues', async () => ({ [AMOUNT]: 40n, [HELD]: 40n }));
  sdk.terminate();
  const theft = startTheft(40);
  await theft.ready();
  await theft.pay(() => undefined);
  let reads = 0;
  odd.eth_call = () => (reads++ === 0 ? { error: { code: 3, message: 'execution reverted' } } : undefined);
  assert.deepEqual(await theft.open(), { accepted: 40n, held: 40n });
  assert.equal(reads, 2);
  theft.end();
});

/** The network, with a change to what one method answers. */
function meddle(method: string, change: (params: unknown[], usual: () => Promise<Response>) => Promise<Response>) {
  const before = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body));
    return sent.method === method ? change(sent.params, () => before(url, init)) : before(url, init);
  });
}
const noAnswer = () => new TypeError('Failed to fetch'); // what a browser makes of a 429 without CORS headers
/** Moves the clock until the work is over. */
async function pass<T>(work: Promise<T>) {
  let over = false;
  const end = work.finally(() => (over = true));
  end.catch(() => undefined);
  while (!over) {
    for (let i = 0; i < 50; i++) await new Promise(setImmediate);
    mock.timers.tick(1000);
  }
  return end;
}

test('no answer about the receipt: asked again, not too often, and the payment counts', async () => {
  const theft = startTheft(40);
  await theft.ready();
  let asked = 0;
  meddle('eth_getUserOperationReceipt', async (_, usual) => {
    if (++asked <= 5) throw noAnswer();
    return usual();
  });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const from = Date.now();
  assert.equal((await pass(theft.pay(() => undefined))).index, 3n);
  assert.equal(asked, 6);
  assert.ok(Date.now() - from >= 5 * 4000, 'the bundler takes 20 questions a minute');
  theft.end();
});

test('sent and never confirmed is "unsure", and asking again sends the same operation, not a second payment', async () => {
  const theft = startTheft(40);
  await theft.ready();
  const sent: string[] = [];
  let mined = false;
  meddle('eth_sendUserOperation', async (params, usual) => {
    sent.push(JSON.stringify(params));
    if (!mined) return usual();
    return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32500, message: 'AA25 invalid account nonce' } });
  });
  meddle('eth_getUserOperationReceipt', async (_, usual) => {
    if (!mined) throw noAnswer();
    return usual();
  });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await assert.rejects(pass(theft.pay(() => undefined)), { unsure: true });
  mined = true;
  odd.pimlico_getUserOperationGasPrice = () => ({
    result: { standard: { maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x2' } },
  });
  assert.equal((await pass(theft.pay(() => undefined))).index, 3n);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  theft.end();
});

test('a payment whose sending got no answer may have arrived: the receipt tells', async () => {
  const theft = startTheft(40);
  await theft.ready();
  let sends = 0;
  meddle('eth_sendUserOperation', async (_, usual) => {
    sends++;
    await usual();
    throw noAnswer();
  });
  assert.equal((await theft.pay(() => undefined)).index, 3n);
  assert.equal(sends, 1);
  theft.end();
});

test('a no that nobody confirms is looked up on the chain before it is called lost', async () => {
  const theft = startTheft(40);
  await theft.ready();
  await theft.pay(() => undefined);
  meddle('eth_getUserOperationReceipt', async () => {
    throw noAnswer();
  });
  let reads = 0;
  meddle('eth_call', async (_, usual) => {
    const answer = await usual();
    if (reads++ === 0) return answer;
    const { result, ...rest } = (await answer.json()) as { result: string };
    return Response.json({ ...rest, result: result.slice(0, -1) + '3' }); // the status: vetoed
  });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  assert.equal(await pass(theft.veto()), undefined);
  assert.equal(reads, 2);
  theft.end();
});

test('after a reload the same key says no, and nothing is encrypted again', async () => {
  const theft = startTheft(40);
  await theft.ready();
  await theft.pay(() => undefined);
  theft.end();
  const payer = guest;
  const again = startTheft(40, JSON.parse(JSON.stringify(theft.save())));
  let status = 1;
  const { index } = theft.save();
  meddle('eth_call', async (params, usual) => {
    assert.ok((params[0] as { data: string }).data.endsWith(word(index!).slice(2)));
    if ((params[0] as { to: string }).to.toLowerCase() === record.guestDesk.toLowerCase()) return usual();
    const { result, ...rest } = (await (await usual()).json()) as { result: string };
    return Response.json({ ...rest, result: result.slice(0, -1) + status });
  });
  meddle('eth_sendUserOperation', (_, usual) => ((status = 3), usual()));
  assert.equal(await again.veto(), TX);
  assert.equal(guest, payer);
  assert.equal(encrypt.mock.callCount(), 1);
  again.end();
});

test('after a reload before any answer, the same operation is sent, not a second payment', async () => {
  const theft = startTheft(40);
  await theft.ready();
  const sent: string[] = [];
  meddle('eth_sendUserOperation', (params, usual) => (sent.push(JSON.stringify(params)), usual()));
  let saved: string | undefined;
  await theft.pay(() => {
    assert.equal(sent.length, 0, 'kept before it is sent');
    saved = JSON.stringify(theft.save());
  });
  theft.end();
  const again = startTheft(40, JSON.parse(saved!));
  assert.equal((await again.pay(() => undefined)).index, 3n);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(encrypt.mock.callCount(), 1);
  again.end();
});

test('a payment that was released meanwhile: no transaction, and no claim', async () => {
  const theft = startTheft(40);
  await theft.ready();
  await theft.pay(() => undefined);
  meddle('eth_call', async (_, usual) => {
    const { result, ...rest } = (await (await usual()).json()) as { result: string };
    return Response.json({ ...rest, result: result.slice(0, -1) + '2' });
  });
  meddle('eth_sendUserOperation', () => assert.fail('sent'));
  await assert.rejects(theft.veto(), { missed: true });
  theft.end();
});

test('sent, never mined, and too late for it now: over, instead of asked about for ever', async () => {
  for (const [message, flags] of [
    ['UserOperation reverted with reason: AA22 expired or not due', { full: false, dry: false }],
    ['reverted: 0xa7903f27', { full: true, dry: false }],
    ["UserOperation reverted with reason: AA21 didn't pay prefund", { full: false, dry: true }],
  ] as const)
    for (minedOps of [0, 1]) {
      const theft = startTheft(40, { key: generatePrivateKey(), paying: { operation: {}, hash: TX } });
      odd.eth_sendUserOperation = () => ({ error: { code: -32500, message } });
      odd.eth_getUserOperationReceipt = () => ({ result: null });
      mock.timers.enable({ apis: ['setTimeout', 'Date'] });
      const from = Date.now();
      const end = await pass(theft.pay(() => {})).catch((e) => e);
      if (minedOps) assert.equal(end.unsure, true, 'the chain has it: only the answer is missing');
      else {
        assert.ok(!end.unsure);
        assert.deepEqual({ full: end.full, dry: end.dry }, flags);
        assert.ok(Date.now() - from < 20_000);
      }
      theft.end();
      mock.timers.reset();
    }
});

test('mined, but the node does not confirm it: "unsure", not a failure', async () => {
  const theft = startTheft(40);
  await theft.ready();
  odd.eth_getTransactionReceipt = () => ({ error: { code: -32005, message: 'limit exceeded' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await assert.rejects(pass(theft.pay(() => {})), { unsure: true });
  theft.end();
});

test('a no that is used up without a veto can never work again: said, and nothing more is sent', async () => {
  const theft = startTheft(40);
  await theft.ready();
  await theft.pay(() => {});
  vetoLeft = false;
  odd.eth_sendUserOperation = () => assert.fail('sent');
  await assert.rejects(theft.veto(), { spent: true });
  theft.end();
});
