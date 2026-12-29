// Evidence file -> the small record the website replays (src/record.json). Every number comes from the evidence:
// anything missing or failed there stops the build instead of being filled in.
// Run: npm run record [path to another run]
import { readFileSync, writeFileSync } from 'node:fs';

const need = (value, what) => {
  if (value === undefined) throw new Error(`Not in the evidence file: ${what}`);
  return value;
};

export function buildRecord(e) {
  if (e.ok !== true || e.checks.some((c) => !c.ok)) throw new Error('The evidence run did not pass');
  const url = (tx) => `${e.explorer}/tx/${tx}`;
  const txOf = (what, match) =>
    need(
      e.transactions.find((t) => match(t.step)),
      what,
    ).tx;
  // The number a role really decrypted, not the one the run expected.
  const decrypted = (what) =>
    need(
      e.checks.find((c) => c.what.startsWith(what)),
      what,
    ).got;

  const payments = e.payments.map((p) => {
    const index = Number(p.index);
    const { kind } = p.expected;
    const vetoTx = e.transactions.find((t) => t.step.startsWith(`owner vetoes payment ${index} `))?.tx;
    // Two wordings in the evidence: "releases payment 10 (...)" and "releaseMany([0, 1, 2])".
    const released = (step) =>
      step.includes(`releases payment ${index} `) ||
      (step.match(/releaseMany\(\[(.*)\]\)/)?.[1].split(', ') ?? []).includes(p.index);
    const closeTx = vetoTx ?? txOf(`the release of payment ${index}`, released);
    return {
      index,
      memo: p.memo,
      requested: p.requested,
      accepted: decrypted(`owner decrypts: payment ${index} accepted amount`),
      // instant | released (held first) | vetoed | over per-payment cap | over period cap
      outcome: vetoTx ? 'vetoed' : kind === 'held' ? 'released' : kind,
      payTx: p.payTx,
      payUrl: url(p.payTx),
      closeTx,
      closeUrl: url(closeTx),
    };
  });

  const fundTx = txOf('the funding', (s) => s.startsWith('fund the budget'));
  const shareTx = txOf('the sharing', (s) => s.startsWith('owner: shareWithAuditor'));
  return {
    chainId: e.chainId,
    explorer: e.explorer,
    agentBudget: e.contracts.agentBudget,
    accountId: e.accountId,
    decimals: e.settings.decimals,
    funded: { amount: decrypted('owner decrypts: budget balance after funding'), tx: fundTx, url: url(fundTx) },
    limits: {
      perPayment: decrypted('owner decrypts: per-payment cap'),
      perPeriod: decrypted('owner decrypts: period cap'),
      periodSeconds: e.settings.PERIOD,
      holdAbove: decrypted('owner decrypts: hold threshold'),
      holdSeconds: e.settings.HOLD,
    },
    vendor: e.wallets.vendor,
    auditor: {
      payments: e.checks.flatMap(
        (c) =>
          c.what
            .match(/^auditor decrypts after sharing: payment (\d+) amount/)
            ?.slice(1)
            .map(Number) ?? [],
      ),
      tx: shareTx,
      url: url(shareTx),
    },
    counts: {
      transactions: e.transactions.length,
      checks: e.checks.length,
      refusals: e.refusals.length,
      outsiderRefusals: e.refusals.filter((r) => r.who === 'outsider').length,
    },
    payments,
  };
}

/** What the page needs of evidence/guest-desk.json (scripts/setup-desk.ts). test/record.test.ts checks that it names the AgentBudget of the record. */
export function buildDesk(desk, { explorer }) {
  if (!desk.transactions.configure) throw new Error('The setup of the guest desk is not finished');
  return {
    chainId: desk.chainId,
    explorer,
    guestDesk: need(desk.guestDesk, 'guestDesk'),
    agentBudget: need(desk.agentBudget, 'agentBudget'),
    accountId: need(desk.accountId, 'accountId'),
    decimals: desk.settings.decimals,
  };
}

if (import.meta.main) {
  const source = process.argv[2] ?? new URL('../../evidence/bsc-testnet-2.json', import.meta.url);
  const record = buildRecord(JSON.parse(readFileSync(source, 'utf8')));
  // Number lists on one line, as the formatter wants them.
  const json = JSON.stringify(record, null, 2).replace(/\[[\d,\s]+\]/g, (list) =>
    JSON.stringify(JSON.parse(list)).replaceAll(',', ', '),
  );
  writeFileSync(new URL('../src/record.json', import.meta.url), `${json}\n`);
  const desk = JSON.parse(readFileSync(new URL('../../evidence/guest-desk.json', import.meta.url), 'utf8'));
  writeFileSync(new URL('../src/desk.json', import.meta.url), `${JSON.stringify(buildDesk(desk, record), null, 2)}\n`);
  console.log(`src/record.json: ${record.payments.length} payments, ${record.counts.transactions} transactions`);
}
