import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createOwner, type Kept } from '../src/owner/flow.ts';
import { money } from '../src/owner/rules.ts';
import { AGENT, fakeChain, ME, SHOP } from './owner-chain.fake.ts';

const usd = (n: number) => BigInt(n) * 1_000_000n;
const OTHER = '0x3333333333333333333333333333333333333333';
let fake: ReturnType<typeof fakeChain>;
let kept: Map<string, Kept>;
let online: boolean;
let arrived: number[][];
let views: string[];

function start() {
  const flow = createOwner({
    load: async () => ({ chain: fake.chain, connect: async () => fake.wallet }),
    online: () => online,
    keep: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, value) },
    changed: () => {
      if (flow && views.at(-1) !== flow.now.view) views.push(flow.now.view);
    },
    arrived: (payments) => void arrived.push(payments.map((p) => p.index)),
  });
  return flow;
}
/** The transactions, without the reading and encrypting in between. */
const sent = () =>
  fake.world.calls.filter((c) => !/^(find|read|gas|decrypt|encrypt.*|permit|switchChain|forget)$/.test(c));
const rejected = Object.assign(new Error('User rejected the request.'), { code: 4001 });

beforeEach(() => {
  fake = fakeChain();
  kept = new Map();
  online = true;
  arrived = [];
  views = [];
});

test('a new owner: open an account, one vendor, limits, money, then the page is quiet', async () => {
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.now.view, 'open');
  await flow.openAccount(AGENT, '');
  assert.equal(flow.now.view, 'setup');
  assert.equal(flow.now.account!.auditor, ME, 'without an auditor it is the owner');
  await flow.allow(SHOP);
  await flow.setLimits({ perPay: '50', perDay: '100', free: '10', hours: '24', lock: true, tries: '5' });
  await flow.addMoney('300');
  assert.equal(flow.now.view, 'main');
  assert.equal(flow.now.problem, undefined);
  assert.deepEqual(sent(), [
    'openAccount',
    'setVendor',
    'setRefusalLimit',
    'setPerTxCap',
    'setPeriodCap',
    'setHoldPolicy',
    'mint',
    'approve',
    'wrap',
    'fund',
  ]);
  assert.deepEqual(
    fake.world.calls.filter((c) => c.startsWith('encrypt')),
    ['encrypt budget 5,50000000,100000000,10000000', 'encrypt token 300000000'],
    'four limits, one proof',
  );
});

test('the account is open, but reading it fails: said as sent, or a second press opens a second one', async () => {
  const flow = start();
  await flow.connect('a wallet');
  fake.world.fail.read = Object.assign(new Error('x'), { name: 'HttpRequestError' });
  await flow.openAccount(AGENT, '');
  assert.deepEqual(sent(), ['openAccount']);
  assert.deepEqual(flow.now.problem, { job: 'open', why: 'slow' });
});

test('setup that was left goes on where it stopped, also in a browser that remembers nothing', async () => {
  const flow = start();
  await flow.connect('a wallet');
  await flow.openAccount(AGENT, '');
  await flow.allow(SHOP);
  fake.world.fail.setHoldPolicy = rejected;
  await flow.setLimits({ perPay: '50', perDay: '100', free: '10', hours: '24', lock: true, tries: '5' });
  assert.deepEqual(flow.now.problem, { job: 'limits', why: 'rejected' });
  fake.world.fail = {};
  kept.clear();

  const again = start();
  await again.connect('a wallet');
  assert.equal(again.now.view, 'setup');
  assert.equal(again.step(), 'limits');
  await again.setLimits({ perPay: '', perDay: '', free: '10', hours: '24', lock: true, tries: '' });
  assert.equal(again.step(), 'money');
  assert.deepEqual(sent().slice(-3), ['setPeriodCap', 'setHoldPolicy', 'setHoldPolicy']);
});

test('money that stopped after converting is not converted twice', async () => {
  const a = fake.world.ready();
  a.balance = a.spent;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.fail.fund = rejected;
  await flow.addMoney('300');
  fake.world.fail = {};
  await flow.addMoney('300');
  assert.deepEqual(sent(), ['mint', 'approve', 'wrap', 'fund', 'fund']);
  assert.equal(flow.now.view, 'main');
});

test('one signature opens the amounts, and what is held comes up with what is left', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(5), 0n);
  fake.world.pay(a.id, usd(40), usd(40));
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.now.view, 'main');
  assert.equal(flow.now.sealed, true);
  assert.equal(flow.scene().is, 'sealed', 'something is pending, nobody knows what');
  await flow.unseal();
  const scene = flow.scene();
  assert.equal(scene.is, 'held');
  assert.equal(scene.payment!.index, 1);
  assert.equal(flow.open().length, 1, 'the small one was paid at once');
  assert.equal(money(flow.now.clear.get(flow.now.account!.balance)!), '255.00');
  assert.equal(fake.world.calls.filter((c) => c === 'permit').length, 1);
});

test('nothing pending: the page is quiet, and says so before anything is signed', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.scene().is, 'calm');
});

test('no: the payment is vetoed and the money is back', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  await flow.no();
  const scene = flow.scene();
  assert.equal(scene.is, 'stopped');
  assert.equal(scene.back, usd(40));
  assert.equal(money(flow.now.clear.get(flow.now.account!.balance)!), '300.00');
  flow.dismiss();
  assert.equal(flow.scene().is, 'calm');
});

test('when Zama cannot open the amount yet, the no is offered all the same, and it works', async () => {
  const a = fake.world.ready();
  const p = fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  fake.world.late.add(p.held);
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.scene().is, 'blind');
  await flow.no();
  assert.equal(flow.scene().is, 'stopped');
  assert.equal(flow.scene().back, undefined, 'nobody claims to know what came back');
  fake.world.late.clear();
  await flow.look();
  assert.equal(flow.scene().back, usd(40));
});

test('a blind no against a payment that had been made at once is not called a success', async () => {
  const a = fake.world.ready();
  const p = fake.world.pay(a.id, usd(5), 0n);
  fake.world.permitted = true;
  fake.world.late.add(p.held);
  const flow = start();
  await flow.connect('a wallet');
  await flow.no();
  fake.world.late.clear();
  await flow.look();
  assert.equal(flow.scene().is, 'stopped');
  assert.equal(flow.scene().back, 0n);
});

test('one fresh amount that cannot be read does not hide the others', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  const fresh = fake.world.pay(a.id, usd(30), usd(30));
  fake.world.permitted = true;
  fake.world.late.add(fresh.held);
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.scene().is, 'held');
  assert.equal(flow.scene().payment!.index, 0);
  assert.equal(flow.open().length, 2);
});

test('the payment left in the very moment of the no: said as it is', async () => {
  const a = fake.world.ready();
  const p = fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  p.status = 2;
  await flow.no();
  assert.deepEqual(flow.now.problem, { job: 'no', why: 'late' });
  assert.equal(flow.scene().is, 'calm');
});

test('a no that did not get through is not shown as a no, and can be said again', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.fail.veto = rejected;
  await flow.no();
  assert.equal(flow.scene().is, 'held');
  assert.deepEqual(flow.now.problem, { job: 'no', why: 'rejected' });
  fake.world.fail = {};
  await flow.no();
  assert.equal(flow.scene().is, 'stopped');
});

test('a no that was sent but not seen in time counts when the chain has it', async () => {
  const a = fake.world.ready();
  const p = fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.fail.veto = Object.assign(new Error('x'), { name: 'WaitForTransactionReceiptTimeoutError' });
  p.status = 3;
  await flow.no();
  assert.equal(flow.scene().is, 'stopped');
  assert.equal(flow.now.problem, undefined);
});

test('sent, and then the network of this computer is gone: said as sent, not as offline', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  const { send } = fake.wallet;
  fake.wallet.send = async (...args) => {
    await send(...args);
    online = false;
    throw Object.assign(new Error('x'), { name: 'WaitForTransactionReceiptTimeoutError' });
  };
  await flow.pause(true);
  assert.deepEqual(flow.now.problem, { job: 'pause', why: 'slow' });
});

test('a part of the SDK that did not download is remembered: an amount stays shut for that, not for a slow Zama', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  fake.world.fail.decrypt = new Error('x', { cause: new TypeError('Importing a module script failed.') });
  await flow.connect('a wallet');
  assert.equal(flow.scene().is, 'blind');
  assert.equal(flow.now.partLost, true);
});

test('looking again finds what is new and says it once', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  assert.deepEqual(arrived, [], 'what was there before the page is on the page');
  fake.world.pay(a.id, usd(5), 0n);
  await flow.look();
  assert.deepEqual(arrived, [], 'a small payment waits for nobody');
  fake.world.pay(a.id, usd(30), usd(30));
  await flow.look();
  await flow.look();
  assert.deepEqual(arrived, [[2]]);
});

test('what the owner looks at stays on screen when another payment comes in, and goes when it is settled', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  const second = fake.world.pay(a.id, usd(30), usd(30));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  flow.choose(1);
  assert.equal(flow.scene().payment!.index, 1);
  fake.world.pay(a.id, usd(20), usd(20), { releaseAt: 1 });
  await flow.look();
  assert.equal(flow.scene().payment!.index, 1);
  second.status = 2;
  await flow.look();
  assert.equal(flow.scene().payment!.index, 2);
});

test('the first payment stays under the finger: a sooner one does not slip in below the red button', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.pay(a.id, usd(20), usd(20), { releaseAt: 1 });
  await flow.look();
  assert.equal(flow.scene().payment!.index, 0);
});

test('looking never opens the wallet, and a look that fails leaves the page as it is', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  const flow = start();
  await flow.connect('a wallet');
  await flow.look();
  assert.equal(fake.world.calls.includes('permit'), false);
  assert.equal(fake.world.calls.includes('decrypt'), false, 'the SDK would ask for a signature by itself');
  fake.world.fail.read = Object.assign(new Error('x'), { name: 'HttpRequestError' });
  await flow.look();
  assert.equal(flow.now.view, 'main');
  assert.equal(flow.now.stale, true);
  fake.world.fail = {};
  await flow.look();
  assert.equal(flow.now.stale, false);
});

test('wrong chain: asked to switch, and a refusal has a way on', async () => {
  fake.world.onChain = false;
  fake.world.fail.switchChain = rejected;
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.now.view, 'wrong');
  assert.equal(flow.now.problem!.why, 'rejected');
  fake.world.fail = {};
  await flow.retry();
  assert.equal(flow.now.view, 'open');
});

test('the wallet was moved to another chain in between: switched back before anything is sent', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.onChain = false;
  await flow.no();
  assert.deepEqual(fake.world.calls.filter((c) => /switch|veto/.test(c)), ['switchChain', 'veto']); // prettier-ignore
});

test('the wallet moves to another chain by itself: said at once, not blamed on a slow Zama, and undone when it is back', async () => {
  fake.world.ready();
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  fake.world.onChain = false;
  await flow.moved();
  assert.equal(flow.now.view, 'wrong');
  await flow.look();
  assert.equal(flow.now.view, 'wrong', 'a look in the background does not cover it up');
  fake.world.onChain = true;
  await flow.moved();
  assert.equal(flow.now.view, 'main');
});

test('older payments are opened when somebody asks for them', async () => {
  const a = fake.world.ready();
  for (let i = 0; i < 25; i++) fake.world.pay(a.id, usd(1), 0n, { status: 2 });
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.now.shown, 20);
  assert.equal(flow.now.clear.has(a.payments[0]!.amount), false);
  await flow.older();
  assert.equal(flow.now.clear.has(a.payments[0]!.amount), true);
});

test('no answer from the chain on the way in: said, with a second try', async () => {
  fake.world.fail.find = Object.assign(new Error('x'), { name: 'HttpRequestError' });
  const flow = start();
  await flow.connect('a wallet');
  assert.equal(flow.now.view, 'lost');
  fake.world.fail = {};
  await flow.retry();
  assert.equal(flow.now.view, 'open');
});

test('a wallet that says no at the door', async () => {
  const flow = createOwner({
    load: async () => ({ chain: fake.chain, connect: () => Promise.reject(rejected) }),
    online: () => true,
    keep: { get: () => undefined, set: () => undefined },
    changed: () => undefined,
    arrived: () => undefined,
  });
  await flow.connect('a wallet');
  assert.equal(flow.now.view, 'start');
  assert.deepEqual(flow.now.problem, { job: 'connect', why: 'rejected' });
});

test('no money for the fee is said before the wallet opens, and before minutes of encrypting', async () => {
  fake.world.ready();
  fake.world.gas = 0n;
  const flow = start();
  await flow.connect('a wallet');
  await flow.addMoney('300');
  assert.deepEqual(flow.now.problem, { job: 'money', why: 'poor' });
  assert.deepEqual(sent(), []);
  assert.equal(fake.world.calls.some((c) => c.startsWith('encrypt')), false); // prettier-ignore
});

test('offline is said, and nothing is started', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  online = false;
  await flow.pause(true);
  assert.deepEqual(flow.now.problem, { job: 'pause', why: 'offline' });
  assert.deepEqual(sent(), []);
});

test('mistakes in a form are said at the field, before anything is asked', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  await flow.allow('0x12');
  assert.deepEqual(flow.now.problem, { job: 'vendor', why: 'field', field: 'address' });
  await flow.replaceAgent(ME);
  assert.deepEqual(flow.now.problem, { job: 'agent', why: 'field', field: 'own' });
  await flow.addMoney('0');
  assert.deepEqual(flow.now.problem, { job: 'money', why: 'field', field: 'amount' });
  await flow.addMoney('1000001');
  assert.deepEqual(flow.now.problem, { job: 'money', why: 'field', field: 'amount' });
  await flow.takeBack('');
  assert.deepEqual(flow.now.problem, { job: 'back', why: 'field', field: 'amount' });
  assert.deepEqual(sent(), []);
});

test('a vendor that a slow node does not know yet is asked about again', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  await flow.allow(OTHER);
  const { read } = fake.chain;
  fake.chain.read = async (...args) => ({ ...(await read(...args)), vendors: [] });
  await flow.look();
  assert.deepEqual(flow.now.account!.vendors, []);
  fake.chain.read = read;
  await flow.look();
  assert.deepEqual(flow.now.account!.vendors, [OTHER]);
});

test('the quiet controls', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(5), 0n);
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  await flow.pause(true);
  assert.equal(flow.now.account!.paused, true);
  await flow.pause(false);
  await flow.allow(OTHER);
  assert.deepEqual(flow.now.account!.vendors.toSorted(), [OTHER, SHOP]);
  await flow.allow(OTHER); // already there: no transaction
  await flow.remove(OTHER);
  assert.deepEqual(flow.now.account!.vendors, [SHOP]);
  await flow.unlock();
  assert.equal(sent().includes('setRefusalLimit'), false, 'nothing to unlock');
  a.refused = fake.world.pay(a.id, 5n, 0n).amount; // five refused tries
  await flow.look();
  await flow.unlock();
  await flow.replaceAgent(OTHER);
  assert.equal(flow.now.account!.agent, OTHER);
  await flow.setLimits({ perPay: '50', perDay: '80', free: '10', hours: '24', lock: true, tries: '5' });
  await flow.takeBack('all');
  assert.equal(flow.now.clear.get(flow.now.account!.balance), 0n);
  assert.deepEqual(flow.now.problem, undefined);
  assert.deepEqual(sent(), [
    'setPaused',
    'setPaused',
    'setVendor',
    'setVendor',
    'setRefusalLimit',
    'setAgent',
    'setPeriodCap',
    'reclaim',
  ]);
  assert.ok(fake.world.calls.includes('encrypt budget 294999995'), 'all is what was decrypted');
  assert.ok(fake.world.calls.includes('encrypt budget 5'), 'unlocking keeps the number of tries');
});

test('sharing needs an auditor who is somebody else', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(5), 0n);
  const flow = start();
  await flow.connect('a wallet');
  await flow.share([0]);
  assert.deepEqual(flow.now.problem, { job: 'share', why: 'field', field: 'auditor' });
  await flow.setAuditor(OTHER);
  await flow.share([]);
  assert.deepEqual(flow.now.problem, { job: 'share', why: 'field', field: 'none' });
  await flow.share([0]);
  await flow.share('totals');
  assert.deepEqual(sent(), ['setAuditor', 'shareWithAuditor', 'shareTotals']);
});

test('several accounts: the last one used comes first, and another one can be opened', async () => {
  fake.world.ready();
  fake.world.opened(ME, OTHER, ME);
  const flow = start();
  await flow.connect('a wallet');
  assert.deepEqual(flow.now.ids, [1n, 2n]);
  assert.equal(flow.now.account!.id, 2n, 'the newest, when none was used before');
  await flow.pick(1n);
  assert.equal(flow.now.account!.id, 1n);
  const again = start();
  await again.connect('a wallet');
  assert.equal(again.now.account!.id, 1n);
  again.another();
  assert.equal(again.now.view, 'open');
  await again.pick(1n);
  assert.equal(again.now.view, 'main');
});

test('what was read for one wallet is gone when the wallet changes or is disconnected', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  assert.ok(flow.now.clear.size > 0);
  await flow.leave();
  assert.equal(flow.now.view, 'start');
  assert.equal(flow.now.clear.size, 0);
  assert.equal(flow.now.account, undefined);
  assert.equal(fake.world.permitted, false, 'the permission to read is thrown away too');
});

test('two things at once are not possible: a second press while one runs does nothing', async () => {
  const a = fake.world.ready();
  fake.world.pay(a.id, usd(40), usd(40));
  fake.world.permitted = true;
  const flow = start();
  await flow.connect('a wallet');
  await Promise.all([flow.no(), flow.no(), flow.pause(true)]);
  assert.deepEqual(sent(), ['veto']);
});

test('the wallet is changed while a look is on its way: the old answer is dropped', async () => {
  fake.world.ready();
  const flow = start();
  await flow.connect('a wallet');
  const looking = flow.look();
  await flow.leave();
  await looking;
  assert.equal(flow.now.view, 'start');
  assert.equal(flow.now.account, undefined);
});

test('the counter of questions in the wallet', async () => {
  const a = fake.world.opened(ME, AGENT, ME);
  a.list.add(SHOP);
  kept.set(ME, { vendors: [SHOP] });
  const seen: string[] = [];
  const flow = createOwner({
    load: async () => ({ chain: fake.chain, connect: async () => fake.wallet }),
    online: () => true,
    keep: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, value) },
    changed: () => {
      const busy = flow?.now.busy;
      if (busy) seen.push(`${busy.job} ${busy.at} ${busy.n}/${busy.of}`);
    },
    arrived: () => undefined,
  });
  await flow.connect('a wallet');
  await flow.setLimits({ perPay: '50', perDay: '100', free: '10', hours: '24', lock: true, tries: '5' });
  assert.deepEqual(
    [...new Set(seen.filter((x) => x.startsWith('limits')))],
    [
      'limits start 0/0',
      'limits encrypting 0/4',
      'limits wallet 1/4',
      'limits chain 1/4',
      'limits wallet 2/4',
      'limits chain 2/4',
      'limits wallet 3/4',
      'limits chain 3/4',
      'limits wallet 4/4',
      'limits chain 4/4',
    ],
  );
});
