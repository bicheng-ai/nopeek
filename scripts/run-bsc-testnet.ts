// Full run on BSC testnet, every step a real transaction: owner setup -> the agent program pays a batch of bills ->
// owner vetoes one -> release -> everyone decrypts what they may (and fails on the rest) -> next period -> reclaim
// -> a stolen key splits an amount and guesses the cap -> gas and plaintext checks. Writes evidence/bsc-testnet.json (public addresses, hashes and numbers only).
// Run from the repository root: node scripts/run-bsc-testnet.ts     Each run opens a new account. Keys come from .env only.
import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  approveContract,
  confidentialBalanceOfContract,
  confidentialTransferAndCallContract,
  persistAllowedContract,
  wrapContract,
  type Address,
} from '@zama-fhe/sdk';
import { encodeAbiParameters, parseAbi, type Hex, type TransactionReceipt } from 'viem';

import {
  BUDGET,
  budget,
  decrypt,
  encrypt,
  eventArgs,
  fheChain,
  party,
  payBill,
  payment,
  publicClient,
  read,
  releaseDue,
  runAgent,
  send,
  waitUntil,
  withoutRpc,
  type Call,
  type Party,
} from './agent-pay.ts';
import { BillList } from './ai-approver.ts';
import { readJson } from './pay-guard.ts';

const TOKEN: Address = '0xbD875FBC6048461f703691793049Da082CeF9e78'; // official cUSDCMock
const USDC: Address = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC'; // official USDCMock: anyone can mint
const WALLETS = {
  owner: '0x311EF52AE0990571747c0d520A2625bA33e0E0B2',
  agent: '0xBD3afA9B90db0Cd1BE726D783375d486BE8f8Dc9',
  auditor: '0x24Fe58B2347CCF95bE1fa7b46F3A3b9a74FC0545',
  vendor: '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2',
  outsider: '0x1326C5b006f2Da484F093b7247E0433E3abCF1f8',
} as const;

// 6 decimals. Odd amounts on purpose: each one is searched for in the raw transactions at the end.
const MINT = 600_000_000n;
const WRAP = 500_000_000n; // public
const FUND = 300_123_457n; // encrypted; its own transaction and a different amount from the wrap
const PER_TX_CAP = 50_000_000n;
const PERIOD_CAP = 100_000_000n;
const PERIOD = 300; // seconds
const HOLD_THRESHOLD = 10_000_000n;
const HOLD = 90; // seconds
const RECLAIM = 50_000_041n;
const VETO = 3n; // the held payment the owner vetoes (position in bills.json = payment index in a new account)
const SPLIT = [4_000_011n, 4_500_013n, 3_000_017n]; // one amount above the threshold in three pieces: the last is held
const WINDOW = 600; // seconds: the threshold counts for all payments of one window together
const REFUSAL_LIMIT = 2n;
const TOO_MUCH = 51_000_019n; // over the per-payment cap
const SMALL = 500_023n; // fits every limit
const BILLS2 = [40_000_029n, 2_000_031n, 22_000_037n]; // paid one period later
const [RELEASED, VETOED] = [2, 3]; // AgentBudget.HoldStatus

const FILE = join(import.meta.dirname, '../evidence/bsc-testnet.json');
const big = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
type Tx = { step: string; by: string; tx: Hex; block: bigint; timestamp: bigint; time: string; gasUsed: bigint };
const txs: (Tx & { execGas?: number })[] = [];
const checks: { what: string; expected: unknown; got: unknown; ok: boolean }[] = [];
const refusals: { who: string; what: string; handle: Hex; block: bigint; aclAllowed: boolean; error: string }[] = [];
const evidence: Record<string, unknown> = {
  network: 'BSC testnet',
  chainId: 97,
  explorer: 'https://testnet.bscscan.com',
  startedAt: new Date().toISOString(),
  ok: false,
  contracts: { agentBudget: BUDGET, cUSDCMock: TOKEN, USDCMock: USDC, zamaAcl: fheChain.aclContractAddress },
  wallets: WALLETS,
  settings: {
    MINT,
    WRAP,
    FUND,
    PER_TX_CAP,
    PERIOD_CAP,
    PERIOD,
    HOLD_THRESHOLD,
    HOLD,
    RECLAIM,
    WINDOW,
    REFUSAL_LIMIT,
    decimals: 6,
  },
  transactions: txs,
  checks,
  refusals,
};
const PARTIAL = FILE.replace('.json', '.partial.json'); // a run that fails must not replace the last good record
const save = () => writeFileSync(PARTIAL, JSON.stringify(evidence, big, 2));
// For the evidence file, not the stack: it holds local paths, and a viem message goes on with the RPC URL after
// its first line.
// Goes into the public evidence file, so without the RPC address as well.
const brief = (e: unknown) => withoutRpc(e instanceof Error ? `${e.name}: ${e.message.split('\n')[0]!}` : String(e));

async function record(step: string, by: string, receipt: TransactionReceipt) {
  const { timestamp } = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  const time = new Date(Number(timestamp) * 1000).toISOString();
  const tx = {
    step,
    by,
    tx: receipt.transactionHash,
    block: receipt.blockNumber,
    timestamp,
    time,
    gasUsed: receipt.gasUsed,
  };
  txs.push(tx);
  txs.sort((a, b) => Number(a.block - b.block));
  save();
  return tx;
}

async function step(name: string, from: Party, call: Call) {
  const receipt = await send(from, call);
  await record(name, from.name, receipt);
  return receipt;
}

// A wrong number stops the run: the evidence file then ends at the failed check.
function check(what: string, got: unknown, expected: unknown) {
  checks.push({ what, expected, got, ok: got === expected });
  save();
  assert.equal(got, expected, what);
}

// `who` must not be able to read `handle`: the decrypt has to fail and the on-chain access list has to say no.
async function refused(what: string, who: Party, handle: Hex, contract: Address = BUDGET) {
  const aclAllowed = await publicClient.readContract(
    persistAllowedContract(fheChain.aclContractAddress, handle, who.address),
  );
  const error = await who.sdk.decryption
    .decryptValues([{ encryptedValue: handle, contractAddress: contract }])
    .then((clear) => `DECRYPTED ${String(clear[handle])}`, brief);
  // block: the chain head after the attempt, so "before it was shared" can be checked against the share transaction.
  refusals.push({ who: who.name, what, handle, block: await publicClient.getBlockNumber(), aclAllowed, error });
  save();
  // Only the SDK's "no access" answer counts: a relayer or node that is down must not pass as a refusal.
  assert.ok(
    !aclAllowed && error.startsWith('NotEntitledError'),
    `${who.name}, ${what}: not a clean refusal (${error})`,
  );
}

// What the contract should do with payments made one after another in one period (docs/ARCHITECTURE.md).
function model(amounts: bigint[], balance: bigint) {
  let periodSpent = 0n;
  return amounts.map((amount) => {
    const kind =
      amount > PER_TX_CAP
        ? 'over per-payment cap'
        : amount > PERIOD_CAP - periodSpent
          ? 'over period cap'
          : amount > balance
            ? 'over balance'
            : amount > HOLD_THRESHOLD
              ? 'held'
              : 'instant';
    const accepted = kind === 'held' || kind === 'instant' ? amount : 0n;
    balance -= accepted;
    periodSpent += accepted;
    return { kind, accepted, held: kind === 'held' ? accepted : 0n };
  });
}
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

// Payments that are compared with each other have to fall in one period: start only with `seconds` left in it.
async function roomInPeriod(seconds: number) {
  const now = Number((await publicClient.getBlock()).timestamp);
  if (PERIOD - (now % PERIOD) < seconds) await waitUntil(BigInt((Math.floor(now / PERIOD) + 1) * PERIOD));
}

// The amount handles of the token transfers in a transaction, in order. ConfidentialTransfer(from, to, amount):
// all three indexed, the handle is topics[3].
const transfers = (receipt: TransactionReceipt) =>
  receipt.logs
    .filter((l) => l.address.toLowerCase() === TOKEN.toLowerCase() && l.topics.length === 4)
    .map((l) => l.topics[3] as Hex);

async function main() {
  const [owner, agent, auditor, vendor, outsider] = (['owner', 'agent', 'auditor', 'vendor', 'outsider'] as const).map(
    (name) => {
      const p = party(name);
      assert.equal(p.address, WALLETS[name], `${name} key in .env is not the test wallet`);
      return p;
    },
  ) as [Party, Party, Party, Party, Party];
  assert.equal(await read('token'), TOKEN);

  const journal = readFileSync(join(import.meta.dirname, '../ignition/deployments/chain-97/journal.jsonl'), 'utf8');
  const deployed = await publicClient.getTransactionReceipt({
    hash: /"hash":"(0x[0-9a-f]{64})"/.exec(journal)![1] as Hex,
  });
  assert.equal(deployed.contractAddress?.toLowerCase(), BUDGET.toLowerCase());
  evidence.deploy = {
    ...(await record('deploy AgentBudget (hardhat ignition)', 'owner', deployed)),
    gasPrice: deployed.effectiveGasPrice,
  };

  const tokenBalance = async (p: Party) =>
    (await decrypt(p, TOKEN, [await publicClient.readContract(confidentialBalanceOfContract(TOKEN, p.address))]))[0];

  // ── a. the owner: mint, wrap (public amount), open the account, allow the vendor, fund and set the limits (encrypted)
  await step('mint USDCMock (public)', owner, {
    address: USDC,
    abi: parseAbi(['function mint(address to, uint256 amount)']),
    functionName: 'mint',
    args: [owner.address, MINT],
  });
  await step('approve cUSDCMock to take USDCMock (public)', owner, approveContract(USDC, TOKEN, WRAP));
  const wrapped = await step(
    'wrap USDCMock into cUSDCMock (public amount)',
    owner,
    wrapContract(TOKEN, owner.address, WRAP),
  );
  const opened = await step(
    'openAccount(agent, auditor)',
    owner,
    budget('openAccount', [agent.address, auditor.address]),
  );
  const id = eventArgs(opened, 'AccountOpened', { owner: owner.address })!.id as bigint;
  evidence.accountId = id;
  await step('setVendor(vendor, true)', owner, budget('setVendor', [id, vendor.address, true]));
  const ownerTokens = await tokenBalance(owner);
  const vendorTokens = await tokenBalance(vendor);
  await step(
    'fund the budget: confidentialTransferAndCall (encrypted amount)',
    owner,
    confidentialTransferAndCallContract(
      TOKEN,
      BUDGET,
      ...(await encrypt(owner, TOKEN, FUND)),
      encodeAbiParameters([{ type: 'uint256' }], [id]),
    ),
  );
  await step(
    'setPerTxCap (encrypted)',
    owner,
    budget('setPerTxCap', [id, ...(await encrypt(owner, BUDGET, PER_TX_CAP))]),
  );
  await step(
    `setPeriodCap (encrypted cap, ${PERIOD} s periods)`,
    owner,
    budget('setPeriodCap', [id, ...(await encrypt(owner, BUDGET, PERIOD_CAP)), PERIOD]),
  );
  await step(
    `setHoldPolicy (encrypted threshold, ${HOLD} s hold)`,
    owner,
    budget('setHoldPolicy', [id, ...(await encrypt(owner, BUDGET, HOLD_THRESHOLD)), HOLD, 0]),
  );

  const handles = async () => {
    const [balance, spent, perTxCap] = (await read('accountHandles', [id])) as [Hex, Hex, Hex];
    const [periodCap, periodSpent, , periodIndex, holdThreshold] = (await read('policy', [id])) as [
      Hex,
      Hex,
      number,
      bigint,
      Hex,
      number,
    ];
    return { balance, spent, perTxCap, periodCap, periodSpent, periodIndex, holdThreshold };
  };
  let h = await handles();
  const [funded, cap, periodCap, threshold] = await decrypt(owner, BUDGET, [
    h.balance,
    h.perTxCap,
    h.periodCap,
    h.holdThreshold,
  ]);
  check('owner decrypts: budget balance after funding', funded, FUND);
  check('owner decrypts: per-payment cap', cap, PER_TX_CAP);
  check('owner decrypts: period cap', periodCap, PERIOD_CAP);
  check('owner decrypts: hold threshold', threshold, HOLD_THRESHOLD);
  check(
    'owner decrypts: own cUSDCMock balance went down by the funding',
    await tokenBalance(owner),
    ownerTokens! - FUND,
  );

  // ── b + c. the agent program runs the bill list on its own; meanwhile the owner vetoes payment VETO
  // The contract and account named in the file are those of an earlier run: here the bills go to the account opened above.
  const { bills } = BillList.parse(readJson(join(import.meta.dirname, 'bills.json')));
  const expected = model(
    bills.map((b) => BigInt(b.amount)),
    FUND,
  );
  assert.equal(
    expected.map((e) => e.kind).join(', '),
    'instant, instant, held, held, over per-payment cap, instant, held, over period cap, over per-payment cap',
  );
  await roomInPeriod(200);
  const veto = (async () => {
    while (((await read('paymentCount', [id])) as bigint) <= VETO) await sleep(2000);
    return record(
      `owner vetoes payment ${String(VETO)} while it is held`,
      'owner',
      await send(owner, budget('veto', [id, VETO])),
    );
  })();
  const [run, vetoed] = await Promise.all([runAgent(agent, id, bills), veto]);

  const payments: Record<string, unknown>[] = [];
  evidence.payments = payments;
  const pays: (Tx & { kind: string; index: bigint })[] = [];
  for (const [i, p] of run.payments.entries()) {
    const tx = await record(`agent program pays ${p.bill.memo} (encrypted amount)`, 'agent', p.receipt);
    pays.push({ ...tx, kind: expected[i]!.kind, index: p.index });
    payments.push({
      index: p.index,
      memo: p.bill.memo,
      requested: p.bill.amount,
      expected: expected[i],
      payTx: tx.tx,
      agentProgramSawAccepted: p.accepted,
    });
    check(`agent program: accepted amount it reports for ${p.bill.memo}`, p.accepted, expected[i]!.accepted);
  }
  for (const r of run.releases)
    await record(
      `agent program releases every due payment: releaseMany([${r.indexes.join(', ')}])`,
      'agent',
      r.receipt,
    );
  check('batch 1 was paid within one period', new Set(pays.map((p) => p.timestamp / BigInt(PERIOD))).size, 1);
  const records = await Promise.all(pays.map((p) => payment(id, p.index)));
  check('the veto came before that payment could be released', vetoed.timestamp < records[Number(VETO)]![5], true);
  check(
    'one releaseMany with the other 8 payments',
    run.releases.map((r) => r.indexes.join()).join(' | '),
    '0,1,2,4,5,6,7,8',
  );
  for (const [i, r] of records.entries())
    check(`payment ${String(i)} status (2 released, 3 vetoed)`, r[6], BigInt(i) === VETO ? VETOED : RELEASED);

  // ── d. who can decrypt what
  const accepted = sum(expected.map((e) => e.accepted));
  const back = expected[Number(VETO)]!.held; // the veto returns this to the budget; the period spend keeps it
  h = await handles();
  const totals = { balance: FUND - accepted + back, spent: accepted - back, periodSpent: accepted };
  const ownerSees = await decrypt(owner, BUDGET, [
    h.balance,
    h.spent,
    h.periodSpent,
    ...records.map((r) => r[2]),
    ...records.map((r) => r[4]),
  ]);
  check('owner decrypts: balance', ownerSees[0], totals.balance);
  check('owner decrypts: spent total', ownerSees[1], totals.spent);
  check('owner decrypts: spent this period (a veto does not give it back)', ownerSees[2], totals.periodSpent);
  for (const [i, e] of expected.entries()) {
    check(`owner decrypts: payment ${String(i)} accepted amount (${e.kind})`, ownerSees[3 + i], e.accepted);
    check(`owner decrypts: payment ${String(i)} held amount (${e.kind})`, ownerSees[3 + expected.length + i], e.held);
  }
  const agentSees = await decrypt(agent, BUDGET, [h.balance, h.spent, h.periodSpent]);
  check('agent decrypts: balance', agentSees[0], totals.balance);
  check('agent decrypts: spent total', agentSees[1], totals.spent);
  check('agent decrypts: spent this period', agentSees[2], totals.periodSpent);
  await refused('per-payment cap', agent, h.perTxCap);
  await refused('period cap', agent, h.periodCap);
  await refused('hold threshold', agent, h.holdThreshold);
  await refused('held amount of payment 2', agent, records[2]![4]);

  // The vendor is on the token's access list, not ours: it reads what the token actually moved to it.
  const released = run.releases.flatMap((r) =>
    transfers(r.receipt).map((handle, k) => ({ handle, index: r.indexes[k]! })),
  );
  const vendorSees = await decrypt(vendor, TOKEN, [
    ...run.payments.map((p) => transfers(p.receipt)[0]!),
    ...released.map((r) => r.handle),
  ]);
  for (const [i, e] of expected.entries())
    check(`vendor decrypts: received at once for payment ${String(i)}`, vendorSees[i], e.accepted - e.held);
  for (const [k, r] of released.entries())
    check(
      `vendor decrypts: received at release of payment ${String(r.index)}`,
      vendorSees[expected.length + k],
      expected[Number(r.index)]!.held,
    );
  check(
    'vendor decrypts: own cUSDCMock balance grew by everything accepted except the vetoed payment',
    await tokenBalance(vendor),
    vendorTokens! + accepted - back,
  );
  await refused('budget balance', vendor, h.balance);
  await refused('held amount of payment 2 (our handle, not the token transfer)', vendor, records[2]![4]);

  await refused('budget balance, before anything is shared', auditor, h.balance);
  await refused('spent total, before anything is shared', auditor, h.spent);
  await refused('payment 1 amount, before it is shared', auditor, records[1]![2]);
  await refused('payment 2 amount, before it is shared', auditor, records[2]![2]);
  await step('owner: shareWithAuditor(payments 1 and 2)', owner, budget('shareWithAuditor', [id, [1n, 2n]]));
  await step('owner: shareTotals', owner, budget('shareTotals', [id]));
  const shared = (await read('sharedTotals', [id])) as [Hex, Hex];
  const auditorSees = await decrypt(auditor, BUDGET, [records[1]![2], records[2]![2], ...shared]);
  check('auditor decrypts after sharing: payment 1 amount', auditorSees[0], expected[1]!.accepted);
  check('auditor decrypts after sharing: payment 2 amount', auditorSees[1], expected[2]!.accepted);
  check('auditor decrypts after sharing: balance snapshot', auditorSees[2], totals.balance);
  check('auditor decrypts after sharing: spent total snapshot', auditorSees[3], totals.spent);
  await refused('payment 5 amount (never shared)', auditor, records[5]![2]);
  await refused('held amount of payment 2 (sharing a payment does not include it)', auditor, records[2]![4]);
  await refused('per-payment cap', auditor, h.perTxCap);

  for (const [what, handle] of Object.entries({
    'budget balance': h.balance,
    'spent total': h.spent,
    'per-payment cap': h.perTxCap,
    'period cap': h.periodCap,
    'spent this period': h.periodSpent,
    'hold threshold': h.holdThreshold,
  }))
    await refused(what, outsider, handle);
  for (const [i, r] of records.entries()) {
    await refused(`payment ${String(i)} amount`, outsider, r[2]);
    await refused(`payment ${String(i)} held amount`, outsider, r[4]);
  }
  await refused(
    "the vendor's cUSDCMock balance",
    outsider,
    await publicClient.readContract(confidentialBalanceOfContract(TOKEN, vendor.address)),
    TOKEN,
  );
  await refused('the token transfer of payment 1', outsider, transfers(run.payments[1]!.receipt)[0]!, TOKEN);

  // ── e. one period later the allowance is back: the size that was refused (over the period cap) now goes through
  await waitUntil((h.periodIndex + 1n) * BigInt(PERIOD));
  await roomInPeriod(60);
  const expected2 = model(BILLS2, totals.balance);
  assert.equal(expected2.map((e) => e.kind).join(', '), 'held, instant, held');
  const paid2: Awaited<ReturnType<typeof payBill>>[] = [];
  for (const [i, value] of BILLS2.entries()) {
    const memo = `invoice-10${String(i + 1)}`;
    const p = await payBill(agent, id, { vendor: vendor.address, amount: value.toString(), memo });
    const tx = await record(`agent pays ${memo} in the next period (encrypted amount)`, 'agent', p.receipt);
    pays.push({ ...tx, kind: i === 0 ? 'first payment of a period' : expected2[i]!.kind, index: p.index });
    payments.push({ index: p.index, memo, requested: value, expected: expected2[i], payTx: tx.tx });
    paid2.push(p);
  }
  check('batch 2 was paid within one period', new Set(pays.slice(-3).map((p) => p.timestamp / BigInt(PERIOD))).size, 1);
  const records2 = await Promise.all(paid2.map((p) => payment(id, p.index)));
  const accepted2 = sum(BILLS2);
  h = await handles();
  check('a later period than batch 1', h.periodIndex > pays[0]!.timestamp / BigInt(PERIOD), true);
  const ownerSees2 = await decrypt(owner, BUDGET, [
    h.balance,
    h.spent,
    h.periodSpent,
    ...records2.map((r) => r[2]),
    ...records2.map((r) => r[4]),
  ]);
  check('owner decrypts: balance after batch 2', ownerSees2[0], totals.balance - accepted2);
  check('owner decrypts: spent total after batch 2', ownerSees2[1], totals.spent + accepted2);
  check('owner decrypts: spent this period started again from 0', ownerSees2[2], accepted2);
  for (const [i, e] of expected2.entries()) {
    check(
      `owner decrypts: payment ${String(paid2[i]!.index)} accepted amount (${e.kind})`,
      ownerSees2[3 + i],
      e.accepted,
    );
    check(`owner decrypts: payment ${String(paid2[i]!.index)} held amount (${e.kind})`, ownerSees2[6 + i], e.held);
  }
  // Anyone may release. One payment per transaction here, to compare the gas of releasing a small and a large one.
  await waitUntil(records2[2]![5]);
  const small = await step(
    `vendor releases payment ${String(paid2[1]!.index)} (small: nothing was held)`,
    vendor,
    budget('release', [id, paid2[1]!.index]),
  );
  const large = await step(
    `outsider releases payment ${String(paid2[2]!.index)} (large: held)`,
    outsider,
    budget('release', [id, paid2[2]!.index]),
  );
  const rest = await releaseDue(agent, id);
  for (const r of rest)
    await record(`agent program releases what is left: releaseMany([${r.indexes.join(', ')}])`, 'agent', r.receipt);
  check(
    'the agent program released the one payment left',
    rest.map((r) => r.indexes.join()).join(' | '),
    String(paid2[0]!.index),
  );
  const vendorSees2 = await decrypt(vendor, TOKEN, [
    transfers(small)[0]!,
    transfers(large)[0]!,
    transfers(rest[0]!.receipt)[0]!,
  ]);
  check('vendor decrypts: received at release of the small payment', vendorSees2[0], 0n);
  check('vendor decrypts: received at release of the large payment', vendorSees2[1], BILLS2[2]);
  check('vendor decrypts: received at release of the first payment of the period', vendorSees2[2], BILLS2[0]);
  check(
    'vendor decrypts: own cUSDCMock balance at the end',
    await tokenBalance(vendor),
    vendorTokens! + accepted - back + accepted2,
  );

  // ── f. the owner takes part of the budget back; the rest stays for the demo page
  await step(
    'owner reclaims part of the budget (encrypted amount)',
    owner,
    budget('reclaim', [id, ...(await encrypt(owner, BUDGET, RECLAIM))]),
  );
  const left = totals.balance - accepted2 - RECLAIM;
  check('owner decrypts: balance after reclaim', (await decrypt(owner, BUDGET, [(await handles()).balance]))[0], left);
  check(
    'owner decrypts: own cUSDCMock balance after reclaim',
    await tokenBalance(owner),
    ownerTokens! - FUND + RECLAIM,
  );

  // ── f2. a stolen agent key: splitting a large amount does not get it past the owner, and guessing above the cap locks it out
  await roomInPeriod(200); // WINDOW is a multiple of PERIOD: no window starts in between either
  await step(
    `owner: setHoldPolicy, now for the sum of ${String(WINDOW)} s (encrypted threshold)`,
    owner,
    budget('setHoldPolicy', [id, ...(await encrypt(owner, BUDGET, HOLD_THRESHOLD)), HOLD, WINDOW]),
  );
  const extra: { memo: string; tx: Hex }[] = [];
  const pay = async (amount: bigint, memo: string) => {
    const { index, receipt } = await payBill(agent, id, { vendor: vendor.address, amount: String(amount), memo });
    const { tx } = await record(`agent key pays ${memo} (encrypted amount)`, 'agent', receipt);
    extra.push({ memo, tx });
    return payment(id, index);
  };
  const steal = (amount: bigint, name: string) => pay(amount, `stolen-${name}`);
  const pieces = [];
  for (const [i, amount] of SPLIT.entries()) pieces.push(await steal(amount, `piece-${String(i + 1)}`));
  const setRefusals = async (name: string) =>
    step(name, owner, budget('setRefusalLimit', [id, ...(await encrypt(owner, BUDGET, REFUSAL_LIMIT))]));
  await setRefusals('owner: setRefusalLimit (encrypted number)');
  const guesses = [
    await steal(TOO_MUCH, 'guess-1'),
    await steal(TOO_MUCH, 'guess-2'),
    await steal(SMALL, 'locked-out'),
  ];
  const stolen = [...pieces, ...guesses].map((p) => p[1] / BigInt(PERIOD));
  check('the stolen payments were made within one period', new Set(stolen).size, 1);
  const [unheld] = (await read('holdWindow', [id])) as [Hex, number, bigint];
  const [refusedCount, refusalLimit] = (await read('refusals', [id])) as [Hex, Hex];
  const ownerSees3 = await decrypt(owner, BUDGET, [
    ...pieces.map((p) => p[4]),
    ...guesses.map((p) => p[2]),
    unheld,
    refusedCount,
    refusalLimit,
  ]);
  for (const [i, amount] of SPLIT.entries())
    check(`owner decrypts: held part of piece ${String(i + 1)} of 3`, ownerSees3[i], i === 2 ? amount : 0n);
  check('owner decrypts: accepted of guess 1, over the cap', ownerSees3[3], 0n);
  check('owner decrypts: accepted of guess 2, over the cap', ownerSees3[4], 0n);
  check('owner decrypts: accepted of a small payment after two refusals (locked out)', ownerSees3[5], 0n);
  check('owner decrypts: what went out without waiting in this window', ownerSees3[6], SPLIT[0]! + SPLIT[1]!);
  check('owner decrypts: refused payments', ownerSees3[7], REFUSAL_LIMIT + 1n);
  check('owner decrypts: refusal limit', ownerSees3[8], REFUSAL_LIMIT);
  await refused('what went out without waiting', agent, unheld);
  await refused('number of refused payments', agent, refusedCount);
  await refused('refusal limit', agent, refusalLimit);
  await refused('held part of piece 3', agent, pieces[2]![4]);
  const piece3 = ((await read('paymentCount', [id])) as bigint) - 4n; // three guesses came after it
  await step('owner vetoes piece 3', owner, budget('veto', [id, piece3]));
  await setRefusals('owner: setRefusalLimit again (unlocks the agent)');
  const unlocked = await pay(SMALL, 'unlocked');
  const kept = left - SPLIT[0]! - SPLIT[1]! - SMALL;
  const [after, atEnd] = await decrypt(owner, BUDGET, [unlocked[2], (await handles()).balance]);
  check('owner decrypts: accepted of the same small payment after the unlock', after, SMALL);
  check('owner decrypts: balance after the veto of piece 3 and the unlocked payment', atEnd, kept);
  evidence.budgetLeftInAccount = kept;

  // ── g + h. gas side channel, and no amount in clear in any transaction
  const secrets = {
    FUND,
    PER_TX_CAP,
    PERIOD_CAP,
    HOLD_THRESHOLD,
    RECLAIM,
    TOO_MUCH,
    SMALL,
    ...Object.fromEntries(SPLIT.map((amount, i) => [`piece-${String(i + 1)}`, amount])),
    ...Object.fromEntries(payments.map((p) => [String(p.memo), BigInt(p.requested as string | bigint)])),
  };
  const hits: Record<string, unknown>[] = [];
  let wrapIsFound = false;
  for (const tx of txs) {
    const [{ input }, { logs }] = await Promise.all([
      publicClient.getTransaction({ hash: tx.tx }),
      publicClient.getTransactionReceipt({ hash: tx.tx }),
    ]);
    // Gas that cannot come from the random bytes of the ciphertext and the proof: take off the calldata charge.
    let calldata = 0;
    for (let i = 2; i < input.length; i += 2) calldata += input.slice(i, i + 2) === '00' ? 4 : 16;
    tx.execGas = Number(tx.gasUsed) - 21_000 - calldata;
    const haystack = [input, ...logs.flatMap((l) => [...l.topics, l.data])].join('|').toLowerCase();
    const hex = (value: bigint, bytes: number) => value.toString(16).padStart(bytes * 2, '0');
    for (const [name, value] of Object.entries(secrets))
      for (const bytes of [32, 8])
        if (haystack.includes(hex(value, bytes))) hits.push({ tx: tx.tx, step: tx.step, name, value, bytes });
    if (tx.tx === wrapped.transactionHash) wrapIsFound = haystack.includes(hex(WRAP, 32));
  }
  const gasOf = (kind: string) =>
    pays
      .filter((p, i) => i > 0 && p.kind === kind)
      .map((p) => ({ payment: p.index, gasUsed: p.gasUsed, execGas: txs.find((t) => t.tx === p.tx)!.execGas }));
  const gasOfExtra = (...memos: string[]) =>
    memos.map((memo) => {
      const { gasUsed, execGas } = txs.find((t) => t.tx === extra.find((e) => e.memo === memo)!.tx)!;
      return { memo, gasUsed, execGas };
    });
  const releaseGas = (r: TransactionReceipt) => ({
    gasUsed: r.gasUsed,
    execGas: txs.find((t) => t.tx === r.transactionHash)!.execGas,
  });
  evidence.gas = {
    execGas: 'gasUsed - 21000 - calldata gas (4 per zero byte, 16 per other byte)',
    leftOut:
      'payment 0 (first receipt of the vendor) and the first payment of the next period (it resets the period spend)',
    pay: {
      instant: gasOf('instant'),
      held: gasOf('held'),
      overPerPaymentCap: gasOf('over per-payment cap'),
      overPeriodCap: gasOf('over period cap'),
    },
    release: { small: releaseGas(small), large: releaseGas(large) },
    releaseMany8: releaseGas(run.releases[0]!.receipt),
    // With a hold window: compare within a group only, the refusal limit was set between the two.
    window: gasOfExtra('stolen-piece-2', 'stolen-piece-3'), // paid at once, held
    refusalLimit: gasOfExtra('stolen-guess-1', 'stolen-guess-2', 'stolen-locked-out'), // over the cap twice, locked out
  };
  evidence.plaintextSearch = {
    how: 'each encrypted amount as 32-byte and as 8-byte hex, looked for in the input data and in every log topic and log data of every transaction above',
    searchedFor: secrets,
    transactions: txs.length,
    hits,
    control: { what: 'the public wrap amount is found in the wrap transaction', found: wrapIsFound },
  };
  check('control: the public wrap amount is found in the wrap transaction', wrapIsFound, true);
  check('encrypted amounts found in clear in any transaction', hits.length, 0);

  evidence.ok = true;
  evidence.finishedAt = new Date().toISOString();
  save();
  renameSync(PARTIAL, FILE);
  console.log(
    `OK: ${String(checks.length)} checks, ${String(refusals.length)} refused decrypts, ${String(txs.length)} transactions -> ${FILE}`,
  );
}

try {
  await main();
  process.exit(0); // the SDK workers keep the process alive
} catch (e) {
  evidence.error = brief(e);
  save();
  throw e; // agent-pay.ts prints it without the RPC address and ends with exit code 1
}
