import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildRecord } from '../scripts/build-record.mjs';

const evidence = JSON.parse(readFileSync(new URL('../../evidence/bsc-testnet-2.json', import.meta.url), 'utf8'));
const record = buildRecord(evidence);

test('every payment has the amount the owner decrypted, its outcome and its links', () => {
  assert.deepEqual(
    record.payments.map((p) => [p.index, p.outcome, p.requested, p.accepted]),
    [
      [0, 'instant', '1000001', '1000001'],
      [1, 'instant', '3210001', '3210001'],
      [2, 'released', '20250003', '20250003'],
      [3, 'vetoed', '30330007', '30330007'],
      [4, 'over per-payment cap', '60000011', '0'],
      [5, 'instant', '4440013', '4440013'],
      [6, 'released', '25750017', '25750017'],
      [7, 'over period cap', '40000019', '0'],
      [8, 'over per-payment cap', '70000023', '0'],
      [9, 'released', '40000029', '40000029'],
      [10, 'instant', '2000031', '2000031'],
      [11, 'released', '22000037', '22000037'],
    ],
  );
  for (const p of record.payments) assert.equal(p.payUrl, `https://testnet.bscscan.com/tx/${p.payTx}`);
});

test('the closing transaction is the one that released or vetoed that payment', () => {
  const closedBy = (i: number) => record.payments[i]!.closeTx.slice(0, 10);
  assert.equal(closedBy(3), '0xad7f49b4'); // the veto
  assert.equal(closedBy(2), '0xe5a92224'); // releaseMany([0, 1, 2, 4, 5, 6, 7, 8])
  assert.equal(closedBy(9), '0x28005913'); // releaseMany([9])
  assert.equal(closedBy(11), '0x195e5b88'); // released by the outsider
});

test('funding, limits, auditor and counts come from the evidence', () => {
  assert.equal(record.funded.amount, '300123457');
  assert.equal(record.funded.tx.slice(0, 10), '0xe047674b');
  assert.deepEqual(record.limits, {
    perPayment: '50000000',
    perPeriod: '100000000',
    periodSeconds: 300,
    holdAbove: '10000000',
    holdSeconds: 90,
  });
  assert.deepEqual(record.auditor.payments, [1, 2]);
  assert.deepEqual(record.counts, { transactions: 41, checks: 104, refusals: 43, outsiderRefusals: 26 });
});

test('refuses evidence that is incomplete or failed instead of writing a half-true record', () => {
  const broken = (change: (e: typeof evidence) => void) => {
    const e = structuredClone(evidence);
    change(e);
    return () => buildRecord(e);
  };
  assert.throws(broken((e) => (e.ok = false)));
  assert.throws(broken((e) => (e.checks[29].ok = false)));
  assert.throws(broken((e) => e.checks.splice(29, 1))); // no decrypted amount for payment 0
  assert.throws(broken((e) => e.transactions.splice(14, 1))); // no veto transaction for payment 3
});

test('the page shows the contract that visitors use, not an older one', () => {
  const desk = JSON.parse(readFileSync(new URL('../src/desk.json', import.meta.url), 'utf8'));
  assert.equal(record.agentBudget, desk.agentBudget);
});

test('the written record is up to date and holds no local path or e-mail', () => {
  const file = readFileSync(new URL('../src/record.json', import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(file), record);
  assert.doesNotMatch(file, /[A-Z]:\\|\/Users\/|\/home\/|@/i);
});
