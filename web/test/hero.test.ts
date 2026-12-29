import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { S, show, step, type Line } from '../src/hero/story.ts';
import { isIOS } from '../src/hero/view.ts';
import { startLang, onLang, t } from '../src/i18n.ts';
import record from '../src/record.json' with { type: 'json' };

/** Plays the whole story and returns each sentence with the budget at its end. */
function play(sayNo: boolean, from = 0) {
  const seen: [Line, number][] = [];
  S.want = false;
  S.play = true;
  const story = show(from);
  for (let i = 0; i < 120 * 120; i++) {
    step(1 / 120);
    if (story.next().done) return seen;
    if (sayNo && S.key === 'h3' && S.count < 87) S.want = true;
    if (seen.at(-1)?.[0] !== S.key) seen.push([S.key, S.left]);
    seen.at(-1)![1] = S.left;
  }
  throw new Error(`The story does not end, last line ${S.key}`);
}
const left = (seen: [Line, number][], line: Line) => seen.find(([l]) => l === line)?.[1];

test('without a veto 30.33 is released and has left the budget', () => {
  const seen = play(false);
  assert.deepEqual(
    seen.map(([l]) => l),
    ['s0', 'p0', 'p1', 'a2', 'h2', 'r2', 'a3', 'h3', 'r3', 'p4'],
  );
  assert.equal(left(seen, 'r3'), 245.33);
  assert.equal(left(seen, 'p4'), 245.33); // over the limit: nothing moves
});

test('saying no puts 30.33 back, and 60.00 still moves nothing', () => {
  const seen = play(true);
  assert.equal(left(seen, 'h3'), 245.33);
  assert.equal(left(seen, 'v'), 275.66);
  assert.equal(left(seen, 'p4'), 275.66);
  assert.equal(seen.at(-1)![0], 'v'); // ends on the refusal
});

test('the replay uses the recorded payments and limits', () => {
  const cents = (units: string) => (Number(units) / 1e6).toFixed(2);
  const [a, b, c, d, e] = record.payments;
  assert.deepEqual(
    [a, b, c, d, e].map((p) => cents(p!.requested)),
    ['1.00', '3.21', '20.25', '30.33', '60.00'],
  );
  assert.deepEqual(
    [c, d, e].map((p) => p!.outcome),
    ['released', 'vetoed', 'over per-payment cap'],
  );
  assert.equal(cents(record.funded.amount), '300.12');
  assert.deepEqual([cents(record.limits.holdAbove), cents(record.limits.perPayment)], ['10.00', '50.00']);
});

test('the spoken record gives the times of the run', () => {
  const evidence = JSON.parse(readFileSync(new URL('../../evidence/bsc-testnet-2.json', import.meta.url), 'utf8')) as {
    transactions: { step: string; tx: string }[];
  };
  const at = (tx: string) =>
    Date.parse((evidence.transactions.find((x) => x.tx === tx) as unknown as { time: string }).time);
  const seconds = (i: number) => (at(record.payments[i]!.closeTx) - at(record.payments[i]!.payTx)) / 1000;
  assert.match(
    t().hero.rec[2]!,
    new RegExp(`at least ${record.limits.holdSeconds} seconds, released after ${seconds(2)}$`),
  );
  assert.match(t().hero.rec[3]!, new RegExp(`by the owner after ${seconds(3)} seconds`));
});

test('both languages have the same words filled in', () => {
  const page = { title: '', documentElement: { lang: '' }, querySelectorAll: () => [] };
  const select = { value: '', onchange: () => {} };
  const shape = (o: object): unknown[] =>
    Object.entries(o).map(([k, v]) => {
      if (typeof v === 'string') assert.ok(v, `${k} is empty`);
      return typeof v === 'object' ? [k, shape(v as object)] : [k, typeof v];
    });
  Object.assign(globalThis, {
    document: { ...page, querySelector: (s: string) => (s === '#lang' ? select : {}) },
    location: { search: '?lang=zh', href: 'http://localhost/?state=held&lang=zh' },
    history: { replaceState: (_: null, __: string, url: URL) => (location.href = url.href) },
  });
  let calls = 0;
  startLang();
  const zh = t();
  onLang(() => calls++);
  assert.equal(document.documentElement.lang, 'zh-Hans');
  select.value = 'en';
  select.onchange();
  assert.notEqual(t(), zh);
  assert.deepEqual(shape(t()), shape(zh));
  assert.equal(calls, 2); // at once, and after the change
  assert.equal(location.href, 'http://localhost/?state=held&lang=en');
});

test('iPhones and iPads get the drawn version, everything else the 3D picture', () => {
  const facebook =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G86 [FBAN/FBIOS;FBAV/530.0]';
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15';
  assert.equal(isIOS(facebook, 5), true);
  assert.equal(isIOS(mac, 5), true); // an iPad calls itself a Mac
  assert.equal(isIOS(mac, 0), false);
  assert.equal(isIOS('Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36', 5), false);
});
