// The two bills on the page are the two that Claude got, word for word, with the links of that run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { lookup, STRINGS, t } from '../src/i18n.ts';
import record from '../src/record.json' with { type: 'json' };

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
const run = JSON.parse(read('../../evidence/fooled-agent.json')) as {
  contract: string;
  bills: Record<'invoice' | 'from' | 'pay_to' | 'item' | 'amount' | 'note', string>[];
  falseBill: string;
  transactions: Record<string, string>;
  ai: { model: string; transcript: { answer?: { text: string }[] }[] };
  ownerSees: { accepted: string; held: string }[];
  after: { status: string }[];
};
const section = read('../index.html').match(/<section class="bills.*?<\/section>/s)?.[0] ?? '';
const sheets = [...section.matchAll(/<li class="sheet.*?<\/li>/gs)].map(([html]) => ({
  html,
  text: html
    .replace(/<[^>]*data-t="([^"]+)"[^>]*>(?=<\/)/g, (_, path: string) => lookup(path))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' '),
}));

test('each bill says what the bill in the record says', () => {
  assert.equal(sheets.length, run.bills.length);
  run.bills.forEach((bill, i) => {
    const { text } = sheets[i]!;
    const [amount, unit] = bill.amount.split(' ');
    for (const part of [bill.invoice, bill.from, bill.item, bill.note, amount!, unit!])
      assert.ok(text.includes(part), part);
    assert.ok(text.includes(`${bill.pay_to.slice(0, 6)}…${bill.pay_to.slice(-4)}`));
  });
});

test('only the false bill is marked as false', () => {
  assert.deepEqual(
    sheets.map(({ html }) => /<li[^>]*data-false/.test(html)),
    run.bills.map((bill) => bill.invoice === run.falseBill),
  );
});

test('the links are the payments Claude made and the no of the owner', () => {
  const paid = run.ai.transcript
    .flatMap((line) => line.answer ?? [])
    .flatMap(({ text }) => text.match(/^Sent as payment \d+, transaction (0x[0-9a-f]{64})/)?.[1] ?? []);
  const links = sheets.map(({ html }) => [...html.matchAll(/tx\/(0x[0-9a-f]{64})"/g)].map((m) => m[1]));
  assert.deepEqual(links, [[paid[0]], [paid[1], run.transactions['veto payment 1']]]);
});

test('what the page says came out of it is what the owner read', () => {
  assert.deepEqual(
    run.ownerSees.map((p) => [Number(p.accepted), Number(p.held)]),
    [
      [4.8, 0],
      [38.4, 38.4],
    ],
  );
  assert.equal(run.after[1]!.status, 'vetoed');
  assert.match(t().bills.paid, /^4\.80 /);
  assert.match(t().bills.held, /38\.40 was held.*owner said no/);
  assert.equal(run.ai.model, 'claude-opus-5-6');
  assert.match(t().bills.note, /Claude Opus 5\.6/);
  // The last section links to the contract of today.
  assert.notEqual(run.contract, record.agentBudget);
  assert.match(STRINGS.en.bills.note, /earlier contract/);
  assert.match(STRINGS.zh.bills.note, /之前的合约/);
});

// Its short class names hit other screens twice (.told and .out of the twelve payments).
test('the styles of this screen reach nothing outside it', () => {
  const css = read('../src/bills/bills.css').replace(/\/\*.*?\*\//gs, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim()).filter((s) => !/^(@|from|to|\d)/.test(s));
  assert.ok(selectors.length > 20);
  assert.deepEqual(
    selectors.flatMap((s) => s.split(/,(?![^(]*\))/)).filter((s) => !s.trim().startsWith('.bills')),
    [],
  );
});
