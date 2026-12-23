// The agent with judgement: a Claude model reads scripts/inbox.json against scripts/purchases.json, then the payment
// program (agent-pay.ts) pays only the bills it approved. Writes evidence/ai-run.json (no keys).
// Run: node scripts/agent-ai.ts <accountId> [--decide-only]     --decide-only never touches the chain.
// Keys: ANTHROPIC_API_KEY from ai.env, the wallet key from .env. Exit code 1 when an approved bill was refused, now or in
// an earlier run. Every bill it sends leaves a file in evidence/ai-sent/ (see pay-guard.ts): do not delete that folder.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { config } from 'dotenv';

import { Inbox, Purchases, reviewInbox, submittedMemos } from './ai-approver.ts';
import { looksPaid, payOnce, stopIfNotVendor, stopIfUnconfirmed } from './pay-guard.ts';

const [account, flag, ...rest] = process.argv.slice(2);
if (!/^\d+$/.test(account ?? '') || (flag !== undefined && flag !== '--decide-only') || rest.length > 0)
  throw new Error('Usage: node scripts/agent-ai.ts <accountId> [--decide-only]');
const id = BigInt(account);

const file = (path: string) => join(import.meta.dirname, path);
const apiKey = config({ path: file('../ai.env'), processEnv: {}, quiet: true }).parsed?.ANTHROPIC_API_KEY;
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is empty: put your key in ai.env');
const purchases = Purchases.parse(JSON.parse(readFileSync(file('purchases.json'), 'utf8')));
const bills = Inbox.parse(JSON.parse(readFileSync(file('inbox.json'), 'utf8')));
const startedAt = new Date().toISOString();

// Imported only for a full run: agent-pay.ts connects to the chain when it loads.
const chain = flag ? undefined : await import('./agent-pay.ts');
const agent = chain?.party('agent');
const SENT = file(`../evidence/ai-sent/${String(chain?.BUDGET)}-${String(id)}`);

/** All payments of the account, in order: the position is the payment index. Empty with --decide-only. */
async function readPayments() {
  const payments: Awaited<ReturnType<NonNullable<typeof chain>['payment']>>[] = [];
  const count = chain ? ((await chain.read('paymentCount', [id])) as bigint) : 0n;
  for (let i = 0n; chain && i < count; i++) payments.push(await chain.payment(id, i));
  return payments;
}
const recorded = await readPayments();
const onChain = recorded.map((p) => p[3]);

// shortcut: any earlier payment with the same memo counts as sent, also one that was vetoed or moved 0 because it was
// over a limit. It is reported here, not sent again: to do that on purpose, give the bill a new memo.
const alreadyOnChain: { memo: string; index: string; status: string; accepted: string }[] = [];
if (chain && agent) {
  stopIfUnconfirmed(SENT, bills, onChain);
  const earlier = recorded.flatMap((p, index) => submittedMemos(bills, [p[3]]).map((memo) => ({ memo, index, p })));
  const accepted = await chain.decrypt(
    agent,
    chain.BUDGET,
    earlier.map(({ p }) => p[2]),
  );
  for (const [i, { memo, index, p }] of earlier.entries()) {
    const status = ['none', 'pending', 'released', 'vetoed'][p[6]]!;
    const paid = looksPaid(accepted[i]!, p[6]);
    if (!paid) process.exitCode = 1;
    console.log(
      `${paid ? '' : 'WARNING, probably NOT PAID: '}${memo} is already on chain as payment ${String(index)}, ` +
        `status ${status}, accepted ${String(accepted[i])}. It is not sent again.`,
    );
    alreadyOnChain.push({ memo, index: String(index), status, accepted: String(accepted[i]) });
  }
}

// The address is fixed so that ANTHROPIC_BASE_URL in the shell cannot send the key somewhere else.
const client = new Anthropic({ apiKey, baseURL: 'https://api.anthropic.com' });
const { model, usage, decisions, approved } = await reviewInbox(client, purchases, bills, onChain);
console.log(`${model}: ${String(usage.input_tokens)} tokens in, ${String(usage.output_tokens)} out`);
for (const d of decisions) console.log(`${d.id}: ${d.decision} - ${d.reason}`);

if (chain && agent) {
  const FILE = file('../evidence/ai-run.json');
  if (existsSync(FILE)) renameSync(FILE, FILE.replace('.json', `-until-${String(Date.now())}.json`)); // keep old runs
  const evidence = {
    network: 'BSC testnet',
    chainId: 97,
    contract: chain.BUDGET,
    accountId: account,
    startedAt,
    model,
    usage,
    purchases,
    bills,
    alreadyOnChain,
    decisions,
    approved: approved.map((bill) => bill.memo),
  };
  const save = (result: object) => {
    writeFileSync(FILE, JSON.stringify({ ...evidence, ...result }, null, 2) + '\n');
  };
  save({}); // before any money moves: a run that breaks halfway still leaves the decisions, without finishedAt
  await stopIfNotVendor(approved, (vendor) => chain.read('isVendor', [id, vendor]));

  const sent: { memo: string; index: string; tx: string }[] = [];
  const { payments, releases } = await chain.runAgent(agent, id, approved, async (from, accountId, bill) => {
    const payment = await payOnce(
      SENT,
      bill,
      async () => (await readPayments()).map((p) => p[3]),
      () => chain.payBill(from, accountId, bill),
    );
    sent.push({ memo: bill.memo, index: String(payment.index), tx: payment.receipt.transactionHash });
    save({ payments: sent }); // after each one: if the next bill fails, the hashes are not lost
    return payment;
  });
  agent.sdk.terminate();
  save({
    payments: sent.map((p, i) => ({ ...p, accepted: String(payments[i]!.accepted) })),
    releases: releases.map((r) => ({ indexes: r.indexes.map(String), tx: r.receipt.transactionHash })),
    finishedAt: new Date().toISOString(),
  });
  if (payments.some((p) => p.accepted === 0n)) process.exitCode = 1;
}
