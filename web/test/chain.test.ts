// Read-only against BSC testnet: no wallet, no key from any file, no transaction.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { encodeAbiParameters, parseAbiParameters, toFunctionSelector, toHex, type Address } from 'viem';
import { readPayment, tryDecrypt } from '../src/chain.ts';
import record from '../src/record.json' with { type: 'json' };

afterEach(() => mock.restoreAll());

/** The real network, except for requests whose body matches `down`. */
const breakNetwork = (how: () => Promise<Response>, down = /./) => {
  const real = globalThis.fetch;
  mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) =>
    down.test(String(init?.body)) ? how() : real(input, init),
  );
};
const offline = () => Promise.reject(new TypeError('fetch failed'));

test('reads every payment of the record live: state, vendor, times, amount as a ciphertext handle', async () => {
  for (const p of record.payments) {
    const live = await readPayment(p.index);
    assert.equal(live.status, p.outcome === 'vetoed' ? 'vetoed' : 'released', `payment ${p.index}`);
    assert.equal(live.vendor, '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2');
    assert.equal(live.memo, p.memo);
    assert.equal(live.releaseAt.getTime() - live.paidAt.getTime(), record.limits.holdSeconds * 1000);
    assert.match(live.amountHandle, /^0x[0-9a-f]{64}$/);
    assert.notEqual(live.amountHandle, live.heldHandle);
  }
});

test('a payment that does not exist, or a node that is down, is an error and not a state', async () => {
  await assert.rejects(readPayment(9999), /reverted/);
  breakNetwork(offline);
  await assert.rejects(readPayment(3), /HTTP request failed/);
});

test('a node that answers with nothing but zeros is an error and not a payment', async () => {
  breakNetwork(async () => Response.json({ jsonrpc: '2.0', id: 1, result: `0x${'0'.repeat(64 * 7)}` }));
  await assert.rejects(readPayment(3), /empty/);
});

test('a node that answers with an unknown status, an impossible date, another memo or another vendor is an error and not a payment', async () => {
  const word = toHex(1n, { size: 32 });
  let memo = toHex(record.payments[3]!.memo, { size: 32 });
  let vendor: Address = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2';
  let result: string;
  breakNetwork(async () => Response.json({ jsonrpc: '2.0', id: 1, result }));
  const answer = (paidAt: bigint, releaseAt: bigint, status: number) => {
    result = encodeAbiParameters(parseAbiParameters('address, uint64, bytes32, bytes32, bytes32, uint64, uint8'), [
      vendor,
      paidAt,
      word,
      memo,
      word,
      releaseAt,
      status,
    ]);
    return readPayment(3);
  };
  assert.equal((await answer(1766427491n, 1766427581n, 3)).status, 'vetoed');
  await assert.rejects(answer(1766427491n, 1766427581n, 2), /another status/);
  await assert.rejects(answer(1766427491n, 1766427581n, 4), /impossible/);
  await assert.rejects(answer(2n ** 63n, 1766427581n, 3), /impossible/);
  await assert.rejects(answer(1766427491n, 2n ** 63n, 3), /impossible/);
  const real = memo;
  memo = toHex('OPENED: 30.33, see evil.io', { size: 32 });
  await assert.rejects(answer(1766427491n, 1766427581n, 2), /another payment/);
  memo = real;
  vendor = '0x2222222222222222222222222222222222222222';
  await assert.rejects(answer(1766427491n, 1766427581n, 2), /another payment/);
});

test('a stranger with a fresh key is refused because the access list does not have that account', async () => {
  const { amountHandle } = await readPayment(3);
  const first = await tryDecrypt(amountHandle);
  assert.equal(first.result, 'refused', JSON.stringify(first));
  const second = await tryDecrypt(amountHandle);
  assert.notEqual(first.account, second.account); // a new key every time
});

test('a node that is down is "unavailable", never "refused"', async () => {
  const { amountHandle } = await readPayment(3);
  breakNetwork(offline);
  const answer = await tryDecrypt(amountHandle);
  assert.equal(answer.result, 'unavailable', JSON.stringify(answer));
});

test('the access list cannot be read while everything else works: "unavailable"', async () => {
  const { amountHandle } = await readPayment(3);
  breakNetwork(offline, new RegExp(toFunctionSelector('persistAllowed(bytes32,address)')));
  const answer = await tryDecrypt(amountHandle);
  assert.equal(answer.result, 'unavailable', JSON.stringify(answer));
});

test('a node that answers with an error is "unavailable"', async () => {
  const { amountHandle } = await readPayment(3);
  breakNetwork(async () => new Response('busy', { status: 503 }));
  const answer = await tryDecrypt(amountHandle);
  assert.equal(answer.result, 'unavailable', JSON.stringify(answer));
});

test('no answer in time is "unavailable"', async () => {
  const { amountHandle } = await readPayment(3);
  const stalled: ((e: Error) => void)[] = [];
  breakNetwork(() => new Promise((_, reject) => stalled.push(reject)));
  const answer = await tryDecrypt(amountHandle, 500);
  assert.equal(answer.result, 'unavailable', JSON.stringify(answer));
  mock.restoreAll();
  for (const drop of stalled) drop(new TypeError('fetch failed')); // or the SDK waits for them, and the run with it
});
