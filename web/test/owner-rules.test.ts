import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stringToHex, type Address, type Hex } from 'viem';
import {
  badAddress,
  judge,
  limitCalls,
  locked,
  mcpConfig,
  memoText,
  money,
  moneyCalls,
  open,
  parseMoney,
  period,
  returned,
  timeLeft,
  unfinished,
  unread,
  why,
  type Account,
  type Payment,
} from '../src/owner/rules.ts';
import { STRINGS } from '../src/i18n.ts';
import { limitsLine, perDayLabel } from '../src/owner/view.ts';

const ME: Address = '0x1111111111111111111111111111111111111111';
const AGENT: Address = '0x2222222222222222222222222222222222222222';
const SHOP: Address = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2';
const h = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const NONE = h(0);
const usd = (n: number) => BigInt(n) * 1_000_000n;

const payment = (more: Partial<Payment> = {}): Payment => ({
  index: 0,
  vendor: SHOP,
  at: 1000,
  memo: stringToHex('INV-1', { size: 32 }),
  amount: h(10),
  held: h(11),
  releaseAt: 5000,
  status: 1,
  ...more,
});
const account = (more: Partial<Account> = {}): Account => ({
  id: 3n,
  owner: ME,
  agent: AGENT,
  auditor: ME,
  paused: false,
  balance: h(1),
  spent: h(2),
  perPay: h(3),
  perDay: h(4),
  free: h(5),
  periodSeconds: 86400,
  holdSeconds: 86400,
  windowSeconds: 86400,
  refused: h(6),
  refusalLimit: h(7),
  payments: [],
  vendors: [SHOP],
  cash: { usdc: 0n, allowance: 0n, sealed: NONE },
  time: 2000,
  ...more,
});

test('money is read exactly, and anything that could mean two things is not read at all', () => {
  assert.equal(parseMoney('50'), usd(50));
  assert.equal(parseMoney(' 30.33 '), 30_330_000n);
  assert.equal(parseMoney('1,250.5'), 1_250_500_000n);
  assert.equal(parseMoney('0.000001'), 1n);
  assert.equal(parseMoney('0'), 0n);
  for (const text of ['', ' ', '1,5', '1.0000001', '-1', '1e3', '0x10', '.', '1.', 'ten', '1 000', '9'.repeat(13)])
    assert.equal(parseMoney(text), undefined, text);
});

test('money is written with two digits, with more only when they are there', () => {
  assert.equal(money(usd(1250)), '1,250.00');
  assert.equal(money(30_330_000n), '30.33');
  assert.equal(money(300_123_457n), '300.123457');
  assert.equal(money(1n), '0.000001');
  assert.equal(money(0n), '0.00');
});

test('a memo is written by a stranger: no control characters, no text that runs backwards, no line breaks', () => {
  assert.equal(memoText(stringToHex('INV-1', { size: 32 })), 'INV-1');
  assert.equal(memoText(stringToHex('a\u202Eb\u0007c\nd\u200b', { size: 32 })), 'a b c d');
  assert.equal(memoText(NONE), '');
  assert.equal(memoText(`0x${'ff'.repeat(32)}`), '');
  assert.equal(memoText(stringToHex('<img src=x onerror=alert(1)>', { size: 32 })), '<img src=x onerror=alert(1)>');
});

test('pending with nothing held was paid at once, and is never shown as waiting', () => {
  const p = payment();
  assert.equal(judge(p, new Map()), 'unread');
  assert.equal(judge(p, new Map([[h(10), usd(5)]])), 'unread', 'the amount alone does not tell');
  assert.equal(judge(p, new Map([[h(10), usd(5)], [h(11), 0n]])), 'paid'); // prettier-ignore
  assert.equal(judge(p, new Map([[h(10), 0n], [h(11), 0n]])), 'refused'); // prettier-ignore
  assert.equal(judge(p, new Map([[h(10), usd(40)], [h(11), usd(40)]])), 'waiting'); // prettier-ignore
});

test('payments that are over', () => {
  const clear = new Map([[h(10), usd(40)], [h(11), usd(40)], [h(12), 0n]]); // prettier-ignore
  assert.equal(judge(payment({ status: 2 }), clear), 'paid');
  assert.equal(judge(payment({ status: 2 }), new Map()), 'closed');
  assert.equal(judge(payment({ status: 3 }), clear), 'vetoed');
  assert.equal(judge(payment({ status: 3 }), new Map()), 'vetoed');
  assert.equal(judge(payment({ status: 3, held: h(12) }), clear), 'paid', 'the no came after a payment made at once');
  assert.equal(judge(payment({ status: 0, held: NONE }), clear), 'paid', 'no hold policy');
  assert.equal(judge(payment({ status: 0, held: NONE, amount: h(12) }), clear), 'refused');
});

test('what a no brought back is only claimed when it is known', () => {
  assert.equal(returned(payment({ status: 3 }), new Map()), undefined);
  assert.equal(returned(payment({ status: 3 }), new Map([[h(11), usd(40)]])), usd(40));
  assert.equal(returned(payment({ status: 3 }), new Map([[h(11), 0n]])), 0n);
});

test('what needs an answer: held payments first, the one that leaves first on top, then what cannot be read', () => {
  const payments = [
    payment({ index: 0, amount: h(20), held: h(21), releaseAt: 1 }),
    payment({ index: 1, amount: h(22), held: h(23), releaseAt: 9000 }),
    payment({ index: 2, amount: h(24), held: h(25), releaseAt: 7000 }),
    payment({ index: 3, amount: h(26), held: h(27), releaseAt: 6000 }),
    payment({ index: 4, amount: h(28), held: h(29), releaseAt: 5000, status: 3 }),
  ];
  const clear = new Map([[h(21), 0n], [h(23), usd(20)], [h(25), usd(30)]]); // prettier-ignore
  assert.deepEqual(
    open(account({ payments }), clear).map((p) => p.index),
    [2, 1, 3],
  );
});

test('time left is said in one unit and never rounded up', () => {
  assert.deepEqual(timeLeft(1000, 900), { n: 1, unit: 'min' });
  assert.deepEqual(timeLeft(1000, 950), { n: 50, unit: 's' });
  assert.deepEqual(timeLeft(8200, 1000), { n: 2, unit: 'h' });
  assert.deepEqual(timeLeft(8199, 1000), { n: 119, unit: 'min' });
  assert.deepEqual(timeLeft(1000 + 3 * 86400, 1000), { n: 3, unit: 'd' });
  assert.equal(timeLeft(1000, 1000), undefined);
  assert.equal(timeLeft(1000, 2000), undefined);
});

test('setup goes on where the chain says it stopped: vendor, limits, money', () => {
  const fresh = account({ vendors: [], perPay: NONE, perDay: NONE, free: NONE, refusalLimit: NONE, spent: h(1) });
  assert.equal(unfinished(fresh), 'vendor');
  assert.equal(unfinished({ ...fresh, vendors: [SHOP] }), 'limits');
  assert.equal(unfinished({ ...fresh, vendors: [SHOP], perPay: h(3), perDay: h(4) }), 'limits');
  // On another computer the vendor list is not known, and it cannot be read: with limits set that step is behind.
  assert.equal(unfinished({ ...fresh, perPay: h(3), perDay: h(4), free: h(5) }), 'money');
  // Before the first money, balance and spent total are the same encrypted 0.
  assert.equal(unfinished({ ...fresh, perPay: h(3), perDay: h(4), free: h(5), spent: h(2) }), undefined);
});

test('limits: only what changes is sent', () => {
  const clear = new Map([[h(3), usd(50)], [h(4), usd(100)], [h(5), usd(10)], [h(7), 5n]]); // prettier-ignore
  const typed = { perPay: '50', perDay: '100', free: '10', hours: '24', lock: true, tries: '5' };
  assert.deepEqual(limitCalls(account(), clear, typed), { calls: [] });
  assert.deepEqual(limitCalls(account(), clear, { ...typed, perDay: '80', lock: false }), {
    calls: [
      { name: 'setRefusalLimit', value: 2n ** 64n - 1n, rest: [] }, // the contract has no other way to say never
      { name: 'setPeriodCap', value: usd(80), rest: [86400] },
    ],
  });
  assert.deepEqual(limitCalls(account(), clear, { ...typed, hours: '1' }), {
    calls: [{ name: 'setHoldPolicy', value: usd(10), rest: [3600, 86400] }],
  });
  // An account of another program without a window: splitting would get past the owner, so it is set right.
  assert.deepEqual(limitCalls(account({ windowSeconds: 0 }), clear, typed).calls?.length, 1);
  // A period that is not a day stays, until its number is changed: only then the form speaks of a day.
  const minutes = account({ periodSeconds: 300 });
  assert.deepEqual(limitCalls(minutes, clear, typed), { calls: [] });
  assert.deepEqual(limitCalls(minutes, clear, { ...typed, perPay: '60' }), {
    calls: [{ name: 'setPerTxCap', value: usd(60), rest: [] }],
  });
  assert.deepEqual(limitCalls(minutes, clear, { ...typed, perDay: '80' }), {
    calls: [{ name: 'setPeriodCap', value: usd(80), rest: [86400] }],
  });
  const shut = { ...typed, perPay: '', perDay: '', free: '', tries: '' };
  assert.deepEqual(
    limitCalls(account({ periodSeconds: 300 }), new Map(), shut),
    { calls: [] },
    'a limit nobody can read',
  );
});

test('the length of a period is exact, and a day has no number', () => {
  assert.equal(period(86400), undefined);
  assert.equal(period(0), undefined, 'no limit was set yet');
  assert.deepEqual(period(300), { n: 5, unit: 'min' });
  assert.deepEqual(period(90), { n: 90, unit: 's' });
  assert.deepEqual(period(5400), { n: 90, unit: 'min' });
  assert.deepEqual(period(7200), { n: 2, unit: 'h' });
  assert.deepEqual(period(7 * 86400), { n: 7, unit: 'd' });
});

test('the summary says how long each limit counts, and "per day" only for a day', () => {
  const say = (lang: 'en' | 'zh', more: Partial<Account> = {}) =>
    limitsLine(account(more), () => '10', STRINGS[lang].owner);
  assert.equal(say('en'), '10 per payment, 10 per day. Above 10 per day it waits 24 h.');
  assert.equal(say('zh'), '每笔最多 10，每天最多 10。一天超过 10 就等 24 小时。');
  const script = { periodSeconds: 300, windowSeconds: 0, holdSeconds: 90 };
  assert.equal(say('en', script), '10 per payment, 10 per 5 min. Above 10 per payment it waits 90 s.');
  assert.equal(say('zh', script), '每笔最多 10，每 5 分钟最多 10。一笔超过 10 就等 90 秒。');
  assert.match(say('en', { windowSeconds: 3600 }), /Above 10 per 1 h it waits/);
  assert.match(say('zh', { windowSeconds: 3600 }), /。每 1 小时超过 10 就等/);
});

test('the field of the daily limit names the real period, until its number is changed', () => {
  const clear = new Map([[h(4), usd(100)]]);
  const minutes = account({ periodSeconds: 300 });
  const say = (typed: string, a = minutes, lang: 'en' | 'zh' = 'en') =>
    perDayLabel(a, clear, typed, STRINGS[lang].owner);
  assert.equal(say('100.00'), 'Most per 5 min');
  assert.equal(say('100.00', minutes, 'zh'), '每 5 分钟最多');
  assert.equal(say(''), 'Most per 5 min');
  assert.equal(say('80'), 'Most per day');
  assert.equal(say('100.00', account()), 'Most per day');
  assert.equal(say('100', account({ perDay: NONE, periodSeconds: 0 })), 'Most per day');
});
test('limits: in setup every answer is needed, later an empty field leaves the limit alone', () => {
  const fresh = account({ perPay: NONE, perDay: NONE, free: NONE, refusalLimit: NONE });
  const typed = { perPay: '50', perDay: '100', free: '10', hours: '24', lock: true, tries: '5' };
  assert.deepEqual(limitCalls(fresh, new Map(), typed).calls, [
    { name: 'setRefusalLimit', value: 5n, rest: [] },
    { name: 'setPerTxCap', value: usd(50), rest: [] },
    { name: 'setPeriodCap', value: usd(100), rest: [86400] },
    { name: 'setHoldPolicy', value: usd(10), rest: [86400, 86400] },
  ]);
  assert.deepEqual(limitCalls(fresh, new Map(), { ...typed, perPay: '' }), { bad: 'perPay' });
  assert.deepEqual(limitCalls(account(), new Map(), { ...typed, perPay: '', perDay: 'x' }), { bad: 'perDay' });
  assert.deepEqual(limitCalls(account(), new Map(), { ...typed, perPay: '', perDay: '', free: '', tries: '' }), { calls: [] }); // prettier-ignore
  // Only the time changes, but the chain takes both together, and the amount cannot be read.
  assert.deepEqual(limitCalls(account(), new Map(), { ...typed, perPay: '', perDay: '', free: '', hours: '2' }), {
    bad: 'free',
  });
  assert.equal(limitCalls(fresh, new Map(), { ...typed, lock: false }).calls!.length, 3, 'never set is never locked');
  for (const tries of ['', '0', '1.5', 'x'])
    assert.deepEqual(limitCalls(fresh, new Map(), { ...typed, tries }), { bad: 'tries' }, tries);
  for (const hours of ['0', '1.5', '', '99999'])
    assert.deepEqual(limitCalls(fresh, new Map(), { ...typed, hours }), { bad: 'hours' }, hours);
});

test('limits that would hold nothing are refused: the daily free amount must be under the daily limit', () => {
  const fresh = account({ perPay: NONE, perDay: NONE, free: NONE, refusalLimit: NONE });
  const typed = { perPay: '50', perDay: '100', free: '100', hours: '24', lock: true, tries: '5' };
  assert.deepEqual(limitCalls(fresh, new Map(), typed), { bad: 'free' });
  assert.ok(limitCalls(fresh, new Map(), { ...typed, free: '0' }).calls, 'everything waits');
  // 100 in five minutes is far more than 100 in a day. A week of it is not.
  const clear = new Map([[h(4), usd(100)]]);
  assert.ok(limitCalls(account({ periodSeconds: 300 }), clear, typed).calls);
  assert.deepEqual(limitCalls(account({ periodSeconds: 7 * 86400 }), clear, typed), { bad: 'free' });
  assert.deepEqual(limitCalls(account({ periodSeconds: 300 }), clear, { ...typed, perDay: '90' }), { bad: 'free' });
});

test('test money: the public step is always the same round sum, so it says nothing about the private one', () => {
  const million = 1_000_000_000_000n;
  assert.deepEqual(moneyCalls(account(), new Map(), usd(300)), [
    { name: 'mint', rest: [million] },
    { name: 'approve', rest: [million] },
    { name: 'wrap', rest: [million] },
    { name: 'fund', value: usd(300), rest: [] },
  ]);
});

test('test money goes on where it stopped', () => {
  const million = 1_000_000_000_000n;
  const names = (cash: Account['cash'], clear = new Map<Hex, bigint>()) =>
    moneyCalls(account({ cash }), clear, usd(300)).map((c) => c.name);
  assert.deepEqual(names({ usdc: million, allowance: 0n, sealed: NONE }), ['approve', 'wrap', 'fund']);
  assert.deepEqual(names({ usdc: million, allowance: million, sealed: NONE }), ['wrap', 'fund']);
  const sealed = { usdc: 0n, allowance: 0n, sealed: h(9) };
  assert.deepEqual(names(sealed, new Map([[h(9), usd(300)]])), ['fund']);
  assert.deepEqual(names(sealed, new Map([[h(9), usd(299)]])), ['mint', 'approve', 'wrap', 'fund']);
  assert.deepEqual(names(sealed), ['mint', 'approve', 'wrap', 'fund'], 'an amount that cannot be read is no amount');
  // One mint gives a million at the most.
  assert.deepEqual(moneyCalls(account({ cash: { usdc: 1n, allowance: 0n, sealed: NONE } }), new Map(), 1n)[0], {
    name: 'mint',
    rest: [million - 1n],
  });
});

test('addresses', () => {
  assert.equal(badAddress(AGENT, [ME]), undefined);
  assert.equal(badAddress(` ${AGENT} `, [ME]), undefined);
  assert.equal(badAddress('0x123', [ME]), 'address');
  assert.equal(badAddress('', [ME]), 'address');
  assert.equal(badAddress(`0x${'0'.repeat(40)}`, []), 'address');
  assert.equal(badAddress(ME.toLowerCase(), [ME]), 'own');
  assert.equal(badAddress('0x71051344efC0F461a9177eC0E8fd9d7041daD9F2', []), 'address', 'a typing mistake: checksum');
});

test('the agent is locked out at the limit, and nobody says so before the count is read', () => {
  assert.equal(locked(account(), new Map([[h(6), 5n], [h(7), 5n]])), 5); // prettier-ignore
  assert.equal(locked(account(), new Map([[h(6), 4n], [h(7), 5n]])), undefined); // prettier-ignore
  assert.equal(locked(account(), new Map([[h(6), 5n]])), undefined);
  assert.equal(locked(account(), new Map()), undefined);
  assert.equal(locked(account({ refusalLimit: NONE, refused: NONE }), new Map()), undefined);
});

test('what to decrypt: what waits first and on its own, then the totals, then the old payments on screen', () => {
  const payments = [
    payment({ index: 0, amount: h(20), held: NONE, status: 0 }),
    payment({ index: 1, amount: h(22), held: h(23), status: 2 }),
    payment({ index: 2, amount: h(24), held: h(25) }),
    payment({ index: 3, amount: h(26), held: h(27) }),
  ];
  const cash = { usdc: 0n, allowance: 0n, sealed: h(9) };
  assert.deepEqual(
    unread(
      account({ payments, cash }),
      new Map([
        [h(24), 1n],
        [h(25), 1n],
        [h(2), 0n],
      ]),
      2,
    ),
    [
      // prettier-ignore
      [h(26), h(27)],
      [h(1), h(3), h(4), h(5), h(6), h(7), h(9)],
      [], // the two on screen are 2 and 3
    ],
  );
  assert.deepEqual(unread(account({ payments, cash }), new Map(), 3)[2], [h(22), h(23)]);
});

test('errors become one of a few plain reasons, wherever they hide in the chain of causes', () => {
  const wrapped = (inner: object) => Object.assign(new Error('outer'), { cause: Object.assign(new Error('x'), inner) });
  assert.equal(why(wrapped({ code: 4001 })), 'rejected');
  assert.equal(why(wrapped({ name: 'UserRejectedRequestError' })), 'rejected');
  assert.equal(why(wrapped({ name: 'SigningRejectedError' })), 'rejected');
  assert.equal(why(wrapped({ code: -32002 })), 'open');
  assert.equal(why(wrapped({ message: 'insufficient funds for gas * price + value' })), 'poor');
  assert.equal(why(wrapped({ name: 'HttpRequestError' })), 'network');
  assert.equal(why(wrapped({ name: 'TimeoutError' })), 'network');
  assert.equal(why(wrapped({ name: 'ChainMismatchError' })), 'chain');
  assert.equal(why(wrapped({ name: 'ContractFunctionRevertedError' })), 'reverted');
  assert.equal(why(wrapped({ name: 'WaitForTransactionReceiptTimeoutError' })), 'slow');
  assert.equal(why(wrapped({ message: 'error loading dynamically imported module: https://x/a.js' })), 'part');
  assert.equal(why('nonsense'), 'failed');
  assert.equal(why(undefined), 'failed');
});

test('the settings for the AI name the account and the file with the agent key, and are valid JSON', () => {
  assert.deepEqual(JSON.parse(mcpConfig(12n)), {
    mcpServers: {
      nopeek: {
        command: 'node',
        args: ['<folder>/scripts/mcp.ts', '12'],
        env: { DOTENV_CONFIG_PATH: '<folder>/agent.env' },
      },
    },
  });
});
