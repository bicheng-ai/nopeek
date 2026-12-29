import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createSteal, type Saved, type Theft } from '../src/steal/flow.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));
let calls: string[];
let seen: string[];
let online: boolean;
let elsewhere: string[];
let result: { accepted: bigint; held: bigint };
let fail: Partial<Record<'ready' | 'pay' | 'open' | 'veto', Error>>;
let stored: string | null;
let keep: { get: () => string | null; set: (text: string | null) => void };
const KEY = `0x${'ab'.repeat(32)}` as const;
const TX = `0x${'1'.repeat(64)}` as const;

function start(options: { missing?: boolean } = {}) {
  const step = async (name: keyof typeof fail) => {
    calls.push(name);
    await tick();
    if (fail[name]) throw fail[name];
  };
  const flow = createSteal({
    load: () =>
      options.missing
        ? Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x/desk.js'))
        : Promise.resolve({
            startTheft(amount: number, saved?: Saved): Theft {
              calls.push(`start ${amount}${saved ? ` with ${JSON.stringify(saved)}` : ''}`);
              let index = saved?.index;
              return {
                ready: () => step('ready'),
                pay: async (signed) => {
                  signed();
                  await step('pay');
                  index = 7;
                  return { index: 7n, tx: TX };
                },
                save: () => (index === undefined ? { key: KEY, paying: { hash: '0x5' } } : { key: KEY, index }),
                open: async () => {
                  await step('open');
                  return result;
                },
                veto: async () => {
                  await step('veto');
                  return '0x2' as const;
                },
                end: () => void calls.push('end'),
              };
            },
          }),
    online: () => online,
    reload: () => void elsewhere.push('reload'),
    record: () => void elsewhere.push('record'),
    keep,
    changed: () => {
      if (seen.at(-1) !== flow?.now.phase && flow) seen.push(flow.now.phase);
    },
    amounts: [5, 40, 60],
    start: 40,
  });
  return flow;
}

beforeEach(() => {
  calls = [];
  seen = [];
  online = true;
  elsewhere = [];
  result = { accepted: 40_000_000n, held: 40_000_000n };
  fail = {};
  stored = null;
  keep = { get: () => stored, set: (text) => void (stored = text) };
});

test('a big theft is held, and the same visitor takes it back', async () => {
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'held');
  assert.equal(flow.now.payTx, TX);
  await flow.press();
  assert.equal(flow.now.phase, 'stopped');
  assert.equal(flow.now.vetoTx, '0x2');
  assert.deepEqual(seen, ['locking', 'sending', 'opening', 'held', 'stopping', 'stopped']);
});

test('only what the chain accepted and held decides the ending', async () => {
  for (const [accepted, held, phase] of [
    [5n, 0n, 'gone'],
    [0n, 0n, 'over'],
    [5n, 5n, 'held'],
  ] as const) {
    result = { accepted, held };
    const flow = start();
    await flow.press();
    assert.equal(flow.now.phase, phase);
  }
});

test('after an ending the button starts over with the amount that gets caught', async () => {
  result = { accepted: 5n, held: 0n };
  const flow = start();
  flow.pick(5);
  await flow.press();
  assert.equal(flow.now.phase, 'gone');
  await flow.press();
  assert.equal(flow.now.phase, 'idle');
  assert.equal(flow.now.amount, 40);
});

test('the amount cannot change while a theft is on its way or held', async () => {
  const flow = start();
  const pressed = flow.press();
  flow.pick(5);
  assert.equal(flow.now.amount, 40);
  await pressed;
  flow.pick(5);
  assert.equal(flow.now.amount, 40);
  assert.equal(flow.now.phase, 'held');
});

test('encrypting ahead is used by the press, once, and thrown away when the amount changes', async () => {
  const flow = start();
  flow.warm();
  await tick();
  flow.warm();
  await tick();
  assert.equal(calls.filter((c) => c.startsWith('start')).length, 1);
  assert.equal(flow.now.phase, 'idle', 'nobody sees it');
  await flow.press();
  assert.equal(calls.filter((c) => c.startsWith('start')).length, 1);

  stored = null;
  const other = start();
  calls = [];
  other.warm();
  await tick();
  other.pick(60);
  await other.press();
  assert.deepEqual(
    calls.filter((c) => c.startsWith('start') || c === 'end'),
    ['start 40', 'end', 'start 60'],
  );
});

test('encrypting ahead that failed is not kept: the press tries again', async () => {
  fail.ready = new Error('relayer down');
  const flow = start();
  flow.warm();
  await tick();
  await tick();
  assert.equal(flow.now.phase, 'idle');
  fail = {};
  await flow.press();
  assert.equal(flow.now.phase, 'held');
});

test('encrypting that only took too long is not thrown away: the next press waits for the same one', async () => {
  const late = Object.assign(new Error('encrypt: no answer within 300 s'), { late: true });
  for (const warm of [false, true]) {
    calls = [];
    stored = null;
    fail.ready = late;
    const flow = start();
    if (warm) flow.warm();
    await flow.press();
    assert.equal(flow.now.phase, 'failed');
    fail = {};
    await flow.press();
    assert.equal(flow.now.phase, 'held');
    assert.deepEqual(
      calls.filter((c) => c.startsWith('start') || c === 'end'),
      ['start 40'],
    );
  }
});

test('out of test gas has an ending of its own, for the payment and for the no, and the button leads to the record', async () => {
  const dry = Object.assign(new Error('AA21'), { dry: true });
  for (const step of ['pay', 'veto'] as const) {
    calls = [];
    fail = {};
    const flow = start();
    if (step === 'veto') await flow.press();
    fail = { [step]: dry };
    await flow.press();
    assert.equal(flow.now.phase, 'dry');
    assert.equal(calls.at(-1), 'end');
    elsewhere = [];
    await flow.press();
    assert.deepEqual(elsewhere, ['record']);
    assert.equal(calls.filter((c) => c === step).length, 1);
  }
});

test('sent, but no answer: not called a failure, and the button asks about the same payment', async () => {
  fail.pay = Object.assign(new Error('no receipt'), { unsure: true });
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'unsure');
  assert.ok(!calls.includes('end'));
  online = false;
  await flow.press();
  assert.deepEqual([flow.now.phase, flow.now.offline], ['unsure', true]);
  online = true;
  fail = {};
  await flow.press();
  assert.equal(flow.now.phase, 'held');
  assert.equal(calls.filter((c) => c.startsWith('start')).length, 1);
});

test('the desk is full: said as such, not as a fault', async () => {
  fail.pay = Object.assign(new Error('AA23'), { full: true });
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'full');
});

test('a payment that failed to send starts over with a new theft', async () => {
  fail.pay = new Error('busy');
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'failed');
  fail = {};
  await flow.press();
  assert.equal(calls.filter((c) => c.startsWith('start')).length, 2);
  assert.equal(flow.now.phase, 'held');
});

test('when the result cannot be read, the no still works, and nobody claims to know the amount', async () => {
  fail.open = new Error('relayer down');
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'unread');
  await flow.press();
  assert.equal(flow.now.phase, 'stopped');
  assert.equal(flow.now.known, false);
  assert.equal(calls.filter((c) => c === 'pay').length, 1);

  fail = {};
  const other = start();
  await other.press();
  await other.press();
  assert.equal(other.now.known, true);
});

test('a no that did not get through is asked again, and never shown as a no', async () => {
  const flow = start();
  await flow.press();
  fail.veto = new Error('busy');
  await flow.press();
  assert.equal(flow.now.phase, 'unstopped');
  assert.ok(!seen.includes('stopped'));
  fail = {};
  await flow.press();
  assert.equal(flow.now.phase, 'stopped');
});

test('offline is said, and nothing is started', async () => {
  online = false;
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'failed');
  assert.equal(flow.now.offline, true);
  assert.deepEqual(calls, []);
});

test('a missing part of the page: asking again cannot mend it, so the button loads the page again', async () => {
  const flow = start({ missing: true });
  await flow.press();
  assert.equal(flow.now.phase, 'failed');
  assert.equal(flow.now.needsReload, true);
  await flow.press();
  assert.deepEqual(elsewhere, ['reload']);
  online = false;
  await flow.press();
  assert.deepEqual(elsewhere, ['reload'], 'offline there is nothing to load');
  assert.equal(flow.now.offline, true);
});

test('a missing part of the SDK is said too, but never takes the no away: only this page has the key', async () => {
  const lost = new Error('encrypting failed', { cause: new TypeError('Importing a module script failed.') });
  fail.ready = lost;
  const flow = start();
  await flow.press();
  assert.equal(flow.now.needsReload, true);

  fail = { open: lost };
  const other = start();
  await other.press();
  assert.equal(other.now.phase, 'unread');
  assert.equal(other.now.needsReload, true);
  await other.press();
  assert.equal(other.now.phase, 'stopped');
  assert.deepEqual(elsewhere, []);
});

test('a second press while it runs does nothing', async () => {
  const flow = start();
  await Promise.all([flow.press(), flow.press()]);
  assert.equal(calls.filter((c) => c === 'pay').length, 1);
});

test('a reload while the payment is held: the same payment, the same button, and nothing runs before the press', async () => {
  const flow = start();
  await flow.press();
  const { paidAt } = flow.now;
  calls = [];
  const again = start();
  assert.deepEqual(
    [again.now.phase, again.now.amount, again.now.payTx, again.now.known, again.now.paidAt],
    ['held', 40, TX, true, paidAt],
  );
  again.warm();
  await tick();
  assert.deepEqual(calls, []);
  await again.press();
  assert.equal(again.now.phase, 'stopped');
  assert.deepEqual(calls, [`start 40 with {"key":"${KEY}","index":7}`, 'veto', 'end']);
  assert.equal(stored, null);
});

test('a reload before the result is read: on chain, not called held, and the no works', async () => {
  fail.open = new Error('relayer down');
  await start().press();
  const again = start();
  assert.deepEqual([again.now.phase, again.now.known], ['unread', false]);
  await again.press();
  assert.equal(again.now.phase, 'stopped');
});

test('a reload after sending, before any answer: the button asks about the same payment', async () => {
  let kept: string | null | undefined;
  const flow = start();
  const { set } = keep;
  keep.set = (text) => (set(text), (kept ??= text));
  await flow.press();
  stored = kept!; // as it was right after signing
  const again = start();
  assert.deepEqual([again.now.phase, again.now.payTx], ['unsure', undefined]);
  calls = [];
  await again.press();
  assert.equal(again.now.phase, 'held');
  assert.deepEqual(calls, [`start 40 with {"key":"${KEY}","paying":{"hash":"0x5"}}`, 'pay', 'open']);
});

test('the key is thrown away as soon as nothing is held, or the visitor starts over', async () => {
  for (const [accepted, held] of [
    [5n, 0n],
    [0n, 0n],
  ] as const) {
    // prettier-ignore
    result = { accepted, held };
    await start().press();
    assert.equal(stored, null);
  }
  fail.pay = new Error('busy');
  await start().press();
  assert.equal(stored, null);
  fail.pay = Object.assign(new Error('no receipt'), { unsure: true });
  const flow = start();
  await flow.press();
  assert.ok(stored);
  flow.pick(5);
  assert.equal(stored, null);
});

test('no gas for the no: the payment is still held, so it is still there after a reload', async () => {
  const flow = start();
  await flow.press();
  fail.veto = Object.assign(new Error('AA21'), { dry: true });
  await flow.press();
  assert.equal(flow.now.phase, 'dry');
  assert.equal(start().now.phase, 'held');
});

test('somebody released it meanwhile: said as such, never as a no, and the button starts over', async () => {
  await start().press();
  const again = start();
  fail.veto = Object.assign(new Error('released'), { missed: true });
  seen = [];
  await again.press();
  assert.deepEqual(seen, ['stopping', 'missed']);
  assert.equal(again.now.vetoTx, undefined);
  assert.equal(stored, null);
  await again.press();
  assert.equal(again.now.phase, 'idle');
});

test('a browser that refuses to store anything: everything works as before', async () => {
  const no = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  keep = { get: no, set: no };
  const flow = start();
  assert.equal(flow.now.phase, 'idle');
  await flow.press();
  assert.equal(flow.now.phase, 'held');
  await flow.press();
  assert.equal(flow.now.phase, 'stopped');
});

test('rubbish in the store is the start screen', async () => {
  await start().press();
  const good = JSON.parse(stored!);
  assert.equal(start().now.phase, 'held');
  const bad = [
    { ...good, phase: 'stopped' },
    { ...good, phase: 'constructor' },
    { ...good, amount: 41 },
    { ...good, amount: '40' },
    { ...good, payTx: 'javascript:alert(1)' },
    { ...good, payTx: undefined },
    { ...good, paidAt: 'x' },
    { ...good, paidAt: 1e300 },
    { ...good, theft: undefined },
    { ...good, theft: { key: '0x1', index: 7 } },
    { ...good, theft: { key: KEY } },
    { ...good, theft: { key: KEY, index: -1 } },
    { ...good, phase: 'unsure', payTx: undefined },
  ].map((x) => JSON.stringify(x));
  for (const text of ['', '{', 'null', '7', '[]', '"held"', ...bad]) {
    stored = text;
    assert.equal(start().now.phase, 'idle', text);
  }
});

test('the page part is missing after a reload: the payment on its way is not given up, and the button loads the page again', async () => {
  fail.pay = Object.assign(new Error('no receipt'), { unsure: true });
  await start().press();
  const kept = stored;
  const again = start({ missing: true });
  await again.press();
  assert.deepEqual([again.now.phase, again.now.needsReload], ['unsure', true]);
  assert.equal(stored, kept);
  await again.press();
  assert.deepEqual(elsewhere, ['reload']);

  fail = {};
  stored = null;
  await start().press();
  const held = start({ missing: true });
  await held.press();
  assert.deepEqual([held.now.phase, held.now.needsReload], ['unstopped', true]);
  await held.press();
  assert.deepEqual(elsewhere, ['reload', 'reload']);
  assert.equal(start().now.phase, 'held');
});

test('no gas for the no: the amount stays locked, so that nobody throws the key of a held payment away', async () => {
  const flow = start();
  await flow.press();
  fail.veto = Object.assign(new Error('AA21'), { dry: true });
  await flow.press();
  assert.equal(flow.locked(), true);
  flow.pick(5);
  assert.equal(flow.now.phase, 'dry');
  assert.equal(start().now.phase, 'held');

  stored = null;
  fail = { pay: Object.assign(new Error('AA21'), { dry: true }) };
  const unpaid = start();
  await unpaid.press();
  assert.equal(unpaid.locked(), false);
});

test('a no that is used up: said as a failure, and the button starts over with nothing left of the old payment', async () => {
  await start().press();
  const flow = start();
  fail.veto = Object.assign(new Error('used up'), { spent: true });
  await flow.press();
  assert.equal(flow.now.phase, 'failed');
  assert.equal(stored, null);
  fail = {};
  const pressed = flow.press();
  assert.equal(flow.now.payTx, undefined);
  await pressed;
  assert.equal(flow.now.phase, 'held');
});
