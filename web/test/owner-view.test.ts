import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createOwner } from '../src/owner/flow.ts';
import { message, screen, width } from '../src/owner/view.ts';
import { t } from '../src/i18n.ts';
import { AGENT, fakeChain, ME, SHOP } from './owner-chain.fake.ts';

const DAY = 86_400;
const usd = (n: number) => BigInt(n) * 1_000_000n;
const w = t().owner;
let fake: ReturnType<typeof fakeChain>;
beforeEach(() => (fake = fakeChain()));

async function owner() {
  const flow = createOwner({
    load: async () => ({ chain: fake.chain, connect: async () => fake.wallet }),
    online: () => true,
    keep: { get: () => undefined, set: () => undefined },
    changed: () => undefined,
    arrived: () => undefined,
  });
  await flow.connect('a wallet');
  const more = { wallets: 1, phone: false, tells: 'off' as const, seconds: 0, at: '14:05', drift: 0 };
  return {
    flow,
    see: (extra = {}) =>
      screen(flow.now, flow.scene(), flow.step(), { ...more, open: flow.open().length, ...extra }, w),
  };
}

test('a held payment: the amount is the headline, the one button is red and says no', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const { see } = await owner();
  const s = see();
  assert.deepEqual([s.amount, s.h, s.go], ['40.00', 'wants to leave.', { text: 'Say no', do: 'no', hot: true }]);
  assert.equal(s.st, '24 hours left to say no.');
  assert.equal(s.note, 'Do nothing, and it goes.');
  assert.equal(s.left, 1, 'the whole time is left');
});

test('time that passes between two looks is counted, and after it the no is still there', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const { see } = await owner();
  assert.equal(see({ drift: DAY - 90 }).st, '1 min left to say no.');
  const late = see({ drift: 90_000 });
  assert.equal(late.st, 'Time is up. It can leave any minute.');
  assert.equal(late.go!.do, 'no');
  assert.equal(late.left, 0);
});

test('right after pausing, the first screen says that it is paused, not just done', async () => {
  fake.world.ready();
  fake.world.permitted = true;
  const { flow, see } = await owner();
  await flow.pause(true);
  assert.equal(see().st, w.st.paused);
});

test('a paused account keeps what is held, and says so in place of the threat', async () => {
  const a = fake.world.ready();
  a.paused = true;
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const { see } = await owner();
  assert.equal(see().note, w.n.heldPaused);
});

test('an amount that cannot be read: dots, a plain word about it, and the red button', async () => {
  const a = fake.world.ready();
  fake.world.late.add(fake.world.pay(a.id, usd(40), usd(40)).held);
  fake.world.permitted = true;
  const { see } = await owner();
  const s = see();
  assert.deepEqual([s.amount, s.h, s.note], ['•••••', w.h.blind, w.n.blind]);
  assert.deepEqual(s.go, { text: 'Say no', do: 'no', hot: true });
});

test('before the signature: something may wait, and the button is the signature', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  const { flow, see } = await owner();
  assert.equal(see().go!.do, 'unseal');
  assert.equal(see().amount, undefined);
  flow.choose(0);
  assert.equal(see().go!.do, 'no', 'who picks the payment can say no without reading it');
});

test('a quiet page offers one thing: what is wrong first, then the signature, then to be told', async () => {
  const a = fake.world.ready();
  const { flow, see } = await owner();
  assert.equal(see().go!.do, 'unseal');
  await flow.unseal();
  assert.equal(see().h, w.h.calm);
  assert.equal(see().go!.do, 'tell');
  assert.equal(see({ tells: 'on' }).go, undefined);
  assert.equal(see({ tells: 'on' }).note, w.n.told);
  assert.equal(see({ tells: 'denied' }).note, w.n.denied);
  assert.equal(see({ tells: 'none' }).go, undefined);
  for (let i = 0; i < 5; i++) a.refused = fake.world.pay(a.id, 5n, 0n).amount;
  await flow.look();
  assert.equal(see().go!.do, 'unlock');
  a.paused = true;
  await flow.look();
  assert.equal(see().go!.do, 'resume');
});

test('after the no: the money is back, or it is said that it is not', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.pay(a.id, usd(30), usd(30));
  fake.world.permitted = true;
  const { flow, see } = await owner();
  await flow.no();
  assert.equal(see().h, '40.00\nis back.');
  assert.equal(see().sub, '0x7105…D9f2 gets nothing.');
  assert.equal(see().memo, undefined);
  assert.deepEqual(see().go, { text: 'Next one', do: 'next' });
  flow.dismiss();
  await flow.no();
  assert.equal(see().go!.text, 'Good');
});

test('a no that came too late is not dressed up', async () => {
  const a = fake.world.ready();
  const p = fake.world.pay(a.id, usd(5), 0n);
  fake.world.permitted = true;
  fake.world.late.add(p.held);
  const { flow, see } = await owner();
  await flow.no();
  assert.equal(see().h, w.h.stoppedBlind);
  fake.world.late.clear();
  await flow.look();
  assert.equal(see().h, w.h.tooLate);
  assert.equal(see().is, 'late');
});

test('the way in: every state has words and a way on', async () => {
  const { flow, see } = await owner();
  assert.deepEqual([see().h, see().form], [w.h.open, 'open']);
  await flow.openAccount(AGENT, ME);
  assert.deepEqual([see().h, see().form, see().left], [w.h.vendor, 'vendor', 0.25]);
  await flow.allow(SHOP);
  assert.deepEqual([see().h, see().form, see().left], [w.h.limits, 'limits', 0.5]);
  await flow.leave();
  assert.equal(see().go!.do, 'connect');
  assert.equal(see({ wallets: 0 }).go!.do, 'get');
  assert.equal(see({ wallets: 0 }).st, w.st.none);
  assert.match(see({ wallets: 0 }).note, /reload this page/);
  // An app that is installed there adds no wallet to the browser of the phone.
  assert.match(see({ wallets: 0, phone: true }).note, /^Use your wallet app’s browser, or a computer/);
  assert.equal(see({ wallets: 2 }).go, undefined);
  assert.equal(see({ wallets: 2 }).form, 'wallets');
});

test('a part of the page is missing: the way in is to load it again', async () => {
  const flow = createOwner({
    load: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x/chain.js')),
    online: () => true,
    keep: { get: () => undefined, set: () => undefined },
    changed: () => undefined,
    arrived: () => undefined,
  });
  await flow.connect('a wallet');
  for (const wallets of [1, 2]) {
    const more = { wallets, phone: false, open: 0, tells: 'off' as const, seconds: 0, at: '14:05', drift: 0 };
    const s = screen(flow.now, flow.scene(), flow.step(), more, w);
    assert.equal(s.st, w.why.part);
    assert.deepEqual(s.go, { text: 'Reload', do: 'reload' });
  }
});

test('an amount that stays shut because a part is missing: said so, and the no is still there', async () => {
  const a = fake.world.ready();
  fake.world.late.add(fake.world.pay(a.id, usd(40), usd(40)).held);
  fake.world.permitted = true;
  const { flow, see } = await owner();
  Object.assign(flow.now, { partLost: true });
  assert.equal(see().note, w.why.part);
  assert.equal(see().go!.do, 'no');
});

test('what a job says: the question in the wallet, the time, the mistake, the end', () => {
  const now = (more: object) => ({ busy: undefined, problem: undefined, done: undefined, ...more });
  const busy = (at: string, n = 0, of = 0) => now({ busy: { job: 'limits', at, n, of } });
  assert.equal(message(busy('wallet', 2, 4), 'limits', 0, w), 'Confirm it in your wallet. 2 of 4.');
  assert.equal(message(busy('wallet', 1, 1), 'limits', 0, w), 'Confirm it in your wallet.');
  assert.equal(message(busy('encrypting'), 'limits', 12, w), 'Encrypting on your device. 12 s.');
  assert.equal(message(busy('chain', 1, 1), 'limits', 1, w), 'Sent. Waiting for the chain.');
  assert.equal(message(busy('chain', 1, 1), 'money', 1, w), '');
  assert.equal(
    message(now({ problem: { job: 'agent', why: 'field', field: 'own' } }), 'agent', 0, w),
    w.field.ownAgent,
  );
  assert.equal(message(now({ problem: { job: 'vendor', why: 'field', field: 'own' } }), 'vendor', 0, w), w.field.ownVendor); // prettier-ignore
  assert.equal(message(now({ problem: { job: 'open', why: 'field', field: 'auditor' } }), 'open', 0, w), w.field.address); // prettier-ignore
  assert.equal(message(now({ problem: { job: 'no', why: 'poor' } }), 'no', 0, w), w.why.poor);
  assert.equal(message(now({ done: 'money' }), 'money', 0, w), 'Done.');
});

test('the big number knows its width before it is drawn: long amounts get smaller letters', () => {
  assert.ok(width('30.33') < width('1,250.00'));
  assert.ok(width('5.00') >= 2.4);
});
