// The agent with judgement: the bills of scripts/inbox.json that fit a purchase in scripts/purchases.json go to a Claude
// model, then the payment program (agent-pay.ts) pays the ones it had nothing against. Writes evidence/ai-run-<time>.json
// (no keys). Both lists are read from the folder private/, which git leaves out. Without it a full run stops.
// Run: node scripts/agent-ai.ts <accountId> [--decide-only | --sample]
// --decide-only never touches the chain. --sample pays from the public lists in scripts/, also if private/ exists.
// Keys: ANTHROPIC_API_KEY from ai.env, the wallet key as in agent-pay.ts. Exit code 1 when a bill needs a person (the
// lines that start with NOT PAID), a purchase was refused or vetoed, now or in an earlier run, a signed one is not on
// chain, or a payment could not be released. Every payment carries the id of its purchase as the memo and leaves a file
// in evidence/ai-sent/ (see pay-guard.ts): do not delete that folder.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { config } from 'dotenv';
import { isAddressEqual, stringToHex } from 'viem';

import { Orders, readInbox, reviewInbox } from './ai-approver.ts';
import { checkVendors, payOnce, readJson } from './pay-guard.ts';

const [account, flag, ...rest] = process.argv.slice(2);
if (!/^\d+$/.test(account ?? '') || !['--decide-only', '--sample', undefined].includes(flag) || rest.length > 0)
  throw new Error('Usage: node scripts/agent-ai.ts <accountId> [--decide-only | --sample]');
const id = BigInt(account);

const file = (path: string) => join(import.meta.dirname, path);
const own = flag !== '--sample' && existsSync(file('../private'));
if (!own && !flag)
  throw new Error(
    'There is no private folder with your purchases.json and inbox.json: nothing is paid. To pay from the public ' +
      'sample lists in scripts/, add --sample',
  );
const lists = own ? file('../private') : import.meta.dirname;
const apiKey = config({ path: file('../ai.env'), processEnv: {}, quiet: true }).parsed?.ANTHROPIC_API_KEY;
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is empty: put your key in ai.env');
console.log(`Reading purchases.json and inbox.json from ${lists}`);
const { purchases, ...orders } = Orders.parse(readJson(join(lists, 'purchases.json')));
if (BigInt(orders.accountId) !== id)
  throw new Error(`purchases.json is for account ${orders.accountId}, not ${account}: nothing is paid`);
const { bills, refused: unreadable } = readInbox(readJson(join(lists, 'inbox.json')));
const startedAt = new Date().toISOString();

// Imported only for a full run: agent-pay.ts connects to the chain when it loads.
const chain = flag === '--decide-only' ? undefined : await import('./agent-pay.ts');
if (chain && !isAddressEqual(orders.contract, chain.BUDGET))
  throw new Error(`purchases.json is for the contract ${orders.contract}, not ${chain.BUDGET}: nothing is paid`);
const agent = await chain?.agentAlone(id);
try {
  const recorded = chain ? await chain.readPayments(id) : [];
  const onChain = recorded.map((p) => p[3]);

  // shortcut: any earlier payment for the same purchase counts as sent, also one that was vetoed or moved 0 because it was
  // over a limit. It is reported here, not sent again: the warning says what to check before the purchase gets a new id.
  let alreadyOnChain: { memo: string; index: string; status: string; accepted: string }[] = [];
  if (chain && agent) {
    const refs = purchases.map((p) => ({ memo: p.id, vendor: p.vendor, amount: p.agreedAmount }));
    alreadyOnChain = await chain.reportEarlier(agent, refs, recorded);
    // What was signed but is not on chain yet counts as paid too: it can still arrive.
    onChain.push(
      ...chain.reportUnsettled(chain.sentFolder(id), onChain).map((memo) => stringToHex(memo, { size: 32 })),
    );
  }

  // The address is fixed so that ANTHROPIC_BASE_URL in the shell cannot send the key somewhere else.
  const client = new Anthropic({ apiKey, baseURL: 'https://api.anthropic.com', timeout: 120_000 });
  const {
    model,
    usage,
    decisions,
    approved,
    repeated,
    refused: stopped,
  } = await reviewInbox(client, purchases, bills, onChain);
  console.log(
    `${model ?? 'no model answer'}: ${String(usage.input_tokens)} tokens in, ${String(usage.output_tokens)} out`,
  );
  for (const d of decisions) console.log(`${d.memo}: ${d.decision} for ${d.purchaseId} - ${d.reason}`);
  for (const r of repeated) console.log(`${r.memo}: not paid again, ${r.purchaseId} was billed before`);
  const vendors = chain && (await checkVendors(approved, (vendor) => chain.read('isVendor', [id, vendor])));
  const refused = [...unreadable, ...stopped, ...(vendors?.refused ?? [])];
  for (const r of refused) console.log(`NOT PAID, please look at it: ${r.memo}: ${r.problem}`);
  if (refused.length > 0) process.exitCode = 1;

  if (chain && agent && vendors) {
    // One file per run, also for two at the same time.
    const FILE = file(`../evidence/ai-run-${startedAt.replaceAll(':', '-')}-${String(process.pid)}.json`);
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
      refused,
      repeated,
    };
    const save = (result: object) => {
      writeFileSync(FILE, JSON.stringify({ ...evidence, ...result }, null, 2) + '\n');
    };
    save({}); // before any money moves: a run that breaks halfway still leaves the decisions, without finishedAt

    const sent: { memo: string; index: string; tx: string }[] = [];
    const { payments, releases } = await chain.runAgent(agent, id, vendors.allowed, async (from, accountId, bill) => {
      const payment = await payOnce(
        chain.sentFolder(id),
        bill,
        async () => (await chain.readPayments(id, recorded.length)).map((p) => p[3]),
        (beforeSend) => chain.payBill(from, accountId, bill, beforeSend),
      );
      sent.push({ memo: bill.memo, index: String(payment.index), tx: payment.receipt.transactionHash });
      save({ payments: sent }); // after each one: if the next bill fails, the hashes are not lost
      return payment;
    });
    save({
      payments: sent.map((p, i) => ({
        ...p,
        accepted: String(payments[i]!.accepted),
        status: chain.STATUS[payments[i]!.status],
      })),
      releases: releases.map((r) => ({ indexes: r.indexes.map(String), tx: r.receipt.transactionHash })),
      finishedAt: new Date().toISOString(),
    });
  }
} finally {
  agent?.sdk.terminate();
}
