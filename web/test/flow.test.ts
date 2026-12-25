// The steps of "Check it yourself". The one rule: only a real refusal by the access list may look like a refusal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as Chain from '../src/chain.ts';
import { createFlow } from '../src/check/flow.ts';

type Paid = Awaited<ReturnType<typeof Chain.readPayment>>;
const paid = (index: number) => ({ status: 'released', amountHandle: `0x${index}` }) as unknown as Paid;
const answer = (result: string, more = {}) => ({ account: '0x', result, ...more }) as Chain.DecryptAttempt;
const settle = () => new Promise((r) => setTimeout(r, 5));

function setup(
  o: {
    read?: (i: number) => Promise<Paid>;
    attempt?: () => Promise<Chain.DecryptAttempt>;
    load?: () => Promise<never>;
  } = {},
) {
  let online = true;
  let reloads = 0;
  const seen: string[] = [];
  const flow = createFlow({
    load:
      o.load ??
      (async () => ({
        readPayment: o.read ?? (async (i) => paid(i)),
        tryDecrypt: o.attempt ?? (async () => answer('refused')),
      })),
    online: () => online,
    reload: () => reloads++,
    changed: () => seen.push(flow.now.phase),
    count: 3,
    start: 1,
    readLimit: 20,
  });
  return { flow, seen, reloads: () => reloads, cut: () => (online = false) };
}

test('read, try, refused, then on to the next payment, and round to the first', async () => {
  const { flow, seen } = setup();
  assert.equal(flow.now.phase, 'idle');
  await flow.press();
  assert.equal(flow.now.phase, 'read');
  assert.equal(flow.now.payment?.amountHandle, '0x1');
  await flow.press();
  assert.equal(flow.now.phase, 'refused');
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.index, flow.now.payment?.amountHandle], ['read', 2, '0x2']);
  await flow.press();
  await flow.press();
  assert.equal(flow.now.index, 0);
  assert.deepEqual(seen.slice(0, 5), ['reading', 'read', 'trying', 'refused', 'reading']);
});

test('no failure of any kind ever becomes "refused"', async () => {
  const fail = () => Promise.reject(new Error('down'));
  const failing = {
    'the program part does not load': [{ load: fail }, 'readFailed'],
    'the node is down': [{ read: fail }, 'readFailed'],
    'the node never answers': [{ read: () => new Promise<never>(() => {}) }, 'readFailed'],
    'the attempt throws': [{ attempt: fail }, 'unavailable'],
    'the attempt gets no answer': [{ attempt: async () => answer('unavailable', { reason: 'x' }) }, 'unavailable'],
    'the attempt opens it': [{ attempt: async () => answer('decrypted', { value: 5n }) }, 'opened'],
  } as const;
  for (const [name, [o, end]] of Object.entries(failing)) {
    const { flow, seen } = setup(o as never);
    await flow.press();
    if (flow.now.phase === 'read') await flow.press();
    assert.equal(flow.now.phase, end, name);
    assert.ok(!seen.includes('refused'), name);
  }
});

test('after a failure the same step is tried again, and what was read is kept', async () => {
  let up = false;
  const { flow } = setup({ attempt: async () => answer(up ? 'refused' : 'unavailable', { reason: 'x' }) });
  await flow.press();
  await flow.press();
  assert.equal(flow.now.phase, 'unavailable');
  assert.equal(flow.now.payment?.amountHandle, '0x1');
  up = true;
  await flow.press();
  assert.equal(flow.now.phase, 'refused');
});

test('a part of the SDK that did not load: the button reloads the page, because asking again cannot work', async () => {
  let asked = 0;
  const { flow, seen, reloads, cut } = setup({
    attempt: async () => (asked++, answer('unavailable', { reason: 'x', needsReload: true })),
  });
  await flow.press();
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.needsReload], ['unavailable', true]);
  await flow.press();
  assert.deepEqual([asked, reloads()], [1, 1]);
  cut(); // without a network a reload would lose the page
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.offline, reloads()], ['unavailable', true, 1]);
  assert.ok(!seen.includes('refused'));
  flow.pick(0);
  assert.equal(flow.now.needsReload, false);
});

test('the page was updated and its files are gone: the button reloads; a node that is down is only asked again', async () => {
  const gone = setup({ load: () => Promise.reject(new Error('Failed to fetch dynamically imported module')) });
  await gone.flow.press();
  assert.deepEqual([gone.flow.now.phase, gone.flow.now.needsReload], ['readFailed', true]);
  await gone.flow.press();
  assert.equal(gone.reloads(), 1);
  const down = setup({ read: () => Promise.reject(new Error('down')) });
  await down.flow.press();
  await down.flow.press();
  assert.deepEqual([down.flow.now.phase, down.flow.now.needsReload, down.reloads()], ['readFailed', false, 0]);
});

test('offline: nothing is asked, and it says offline', async () => {
  let asked = 0;
  const { flow, cut } = setup({ attempt: async () => (asked++, answer('refused')) });
  await flow.press();
  cut();
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.offline, asked], ['unavailable', true, 0]);
  flow.pick(2);
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.offline], ['readFailed', true]);
});

test('a late answer for a payment the visitor left is dropped', async () => {
  let done = (_: Chain.DecryptAttempt) => {};
  const { flow } = setup({ attempt: () => new Promise((r) => (done = r)) });
  await flow.press();
  void flow.press();
  await settle();
  assert.equal(flow.now.phase, 'trying');
  void flow.press(); // pressing while waiting does nothing
  assert.equal(flow.now.phase, 'trying');
  flow.pick(0);
  done(answer('refused'));
  await settle();
  assert.deepEqual([flow.now.phase, flow.now.index, flow.now.payment], ['idle', 0, undefined]);
});
