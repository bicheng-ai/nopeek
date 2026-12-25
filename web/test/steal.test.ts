import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createSteal, type Theft } from '../src/steal/flow.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));
let calls: string[];
let seen: string[];
let online: boolean;
let result: { accepted: bigint; held: bigint };
let fail: Partial<Record<'ready' | 'pay' | 'open' | 'veto', Error>>;

function start(options: { missing?: boolean } = {}) {
  const step = async (name: keyof typeof fail) => {
    calls.push(name);
    await tick();
    if (fail[name]) throw fail[name];
  };
  const flow = createSteal({
    load: () =>
      options.missing
        ? Promise.reject(new Error('gone'))
        : Promise.resolve({
            startTheft(amount: number): Theft {
              calls.push(`start ${amount}`);
              return {
                ready: () => step('ready'),
                pay: async () => {
                  await step('pay');
                  return { index: 7n, tx: '0x1' as const };
                },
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
  result = { accepted: 40_000_000n, held: 40_000_000n };
  fail = {};
});

test('a big theft is held, and the same visitor takes it back', async () => {
  const flow = start();
  await flow.press();
  assert.equal(flow.now.phase, 'held');
  assert.equal(flow.now.payTx, '0x1');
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

test('a missing part of the page ends in a failure, not in silence', async () => {
  const flow = start({ missing: true });
  await flow.press();
  assert.equal(flow.now.phase, 'failed');
});

test('a second press while it runs does nothing', async () => {
  const flow = start();
  await Promise.all([flow.press(), flow.press()]);
  assert.equal(calls.filter((c) => c === 'pay').length, 1);
});
