// What each role is shown on the board, checked line by line against the evidence file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BUDGET, ROLES, digits, share, sight, type Role } from '../src/eyes/roles.ts';
import record from '../src/record.json' with { type: 'json' };

const evidence = JSON.parse(readFileSync(new URL('../../evidence/bsc-testnet-2.json', import.meta.url), 'utf8')) as {
  checks: { what: string; got: unknown; ok: boolean }[];
  refusals: { who: string; what: string }[];
};
/** The number a role really decrypted, or undefined when the run has no such line. */
const decrypted = (line: RegExp) => {
  const found = evidence.checks.filter((c) => line.test(c.what));
  assert.ok(found.length < 2 && found.every((c) => c.ok), `${line} is not one good line`);
  return found[0] && BigInt(String(found[0].got));
};
const refused = (who: Role, line: RegExp) => evidence.refusals.some((r) => r.who === who && line.test(r.what));
const all = (role: Role) => record.payments.map((p) => sight(role, p));

test('the owner sees every amount it decrypted, and nothing that moved 0 is called paid', () => {
  all('owner').forEach((s, i) =>
    assert.equal(s.amount, decrypted(new RegExp(`^owner decrypts: payment ${i} accepted amount`)), `payment ${i}`),
  );
  const states = all('owner').map((s) => s.state);
  assert.deepEqual(
    states.map((s, i) => (s === 'over' ? i : -1)).filter((i) => i >= 0),
    [4, 7, 8],
  );
  assert.equal(states[3], 'vetoed');
  assert.equal(states.filter((s) => s === 'once' || s === 'held').length, 8);
});

test('the auditor sees the shared payments only, and "refused" only where it was really refused', () => {
  all('auditor').forEach((s, i) => {
    const amount = decrypted(new RegExp(`^auditor decrypts after sharing: payment ${i} amount`));
    assert.equal(s.amount, amount ?? null, `payment ${i}`);
    assert.equal(s.state === 'refused', refused('auditor', new RegExp(`^payment ${i} amount \\(never shared\\)`)));
  });
});

test('the vendor sees what arrived, and a gap in the record stays a gap', () => {
  const second = { 9: 'the first payment of the period', 10: 'the small payment', 11: 'the large payment' };
  all('vendor').forEach((s, i) => {
    const at = decrypted(new RegExp(`^vendor decrypts: received at once for payment ${i}$`));
    const later = decrypted(
      new RegExp(`^vendor decrypts: received at release of ${second[i as 9] ?? `payment ${i}`}$`),
    );
    // Batch 2 has no line for what arrived at once: only an amount that came at release is proven.
    const proven = at === undefined ? later || null : at + (later ?? 0n);
    assert.equal(s.amount, proven, `payment ${i}`);
    if (s.state === 'came') assert.ok(at);
    if (s.state === 'later') assert.ok(later);
    if (s.state === 'nothing') assert.equal(proven, 0n);
    assert.equal(s.state === 'unrecorded', proven === null);
  });
});

test('the outsider sees no amount, and is "refused" only where it tried', () => {
  all('outsider').forEach((s, i) => {
    assert.equal(s.amount, null);
    if (i !== 3) assert.equal(s.state === 'refused', refused('outsider', new RegExp(`^payment ${i} amount`)));
    assert.equal(s.state === 'untried', i > 8);
  });
});

test('the veto is public: every role is told about it, and only about that one', () => {
  for (const role of ROLES)
    all(role).forEach((s, i) => assert.equal(s.state === 'vetoed', record.payments[i]!.outcome === 'vetoed'));
});

test('the budget each role sees', () => {
  // the owner after the last payment, the auditor after the first nine
  assert.deepEqual([BUDGET.owner!.after, BUDGET.auditor!.after], [record.payments.length, 9]);
  assert.deepEqual(BUDGET.owner, {
    after: 12,
    left: decrypted(/^owner decrypts: balance after batch 2$/),
    spent: decrypted(/^owner decrypts: spent total after batch 2$/),
  });
  assert.deepEqual(BUDGET.auditor, {
    after: 9,
    left: decrypted(/^auditor decrypts after sharing: balance snapshot$/),
    spent: decrypted(/^auditor decrypts after sharing: spent total snapshot$/),
  });
  for (const role of ['vendor', 'outsider'] as const) {
    assert.equal(BUDGET[role], null);
    assert.ok(refused(role, /^budget balance$/));
  }
  for (const b of [BUDGET.owner!, BUDGET.auditor!]) assert.equal(b.left + b.spent, BigInt(record.funded.amount));
  assert.equal(share(BUDGET.owner!.left).toFixed(3), '0.605');
});

test('amounts are cut, never rounded up, and zero is a plain 0', () => {
  assert.deepEqual([0n, 1000001n, 30330007n, 999999n, 118650132n].map(digits), [
    '0',
    '1.00',
    '30.33',
    '0.99',
    '118.65',
  ]);
});
