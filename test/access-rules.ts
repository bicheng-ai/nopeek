import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { encodeAbiParameters, parseAbi, stringToHex } from 'viem';

type Addr = `0x${string}`;
const MEMO = stringToHex('invoice-42', { size: 32 });
const DAY = 86_400;
const HOUR = 3_600;
const DENIED = /not authorized/; // the decrypt was refused by the access list, not by a typo in the test

// Who can read which number: the access promises of README.md and docs/PRIVACY.md. Every assertion names a value AND
// the complete list of accounts that can decrypt it, so one reader too many fails, and so does one too few.
void describe('Access rules (local FHE mock)', async function () {
  const { fhevm, viem, networkHelpers } = await network.create();
  const [owner, agent, auditor, vendor, vendor2, stranger, agent2, auditor2] = await viem.getWalletClients();
  const pc = await viem.getPublicClient();
  type Wallet = typeof owner;
  const people = { owner, agent, agent2, auditor, auditor2, vendor, vendor2, stranger };
  const o = { account: owner.account };

  // Account 1: owner -> agent, auditor; `vendor` is allow-listed. The stranger runs an account of its own.
  async function deploy() {
    const usdc = await viem.deployContract('MockUSDC');
    const cusdc = await viem.deployContract('MockCUSDC', [usdc.address]);
    const budget = await viem.deployContract('AgentBudget', [cusdc.address]);
    const me = stranger.account.address;
    await budget.write.openAccount([agent.account.address, auditor.account.address], o);
    await budget.write.openAccount([me, me], { account: stranger.account });
    await budget.write.setVendor([1n, vendor.account.address, true], o);
    const { ACLAddress } = await fhevm.getCoprocessorConfig(budget.address);

    const enc = async (value: bigint, from: Wallet = owner, contract: Addr = budget.address) => {
      const e = await fhevm.helpers.encryptUint64({
        value,
        contractAddress: contract,
        userAddress: from.account.address,
      });
      return [e.externalEuint64, e.inputProof] as const;
    };

    // "<value>: <everyone who can decrypt it>", tried as every person through both contracts, and as the public.
    const who = async (handle: Addr) => {
      const chain = (await pc.getBlock()).timestamp;
      const wall = BigInt(Math.floor(Date.now() / 1000));
      const options = { validity: { startTimestamp: chain < wall ? chain : wall, durationDays: 365 } };
      const values = new Set<bigint>();
      const names = new Set<string>();
      for (const [name, wallet] of Object.entries(people)) {
        for (const contractAddress of [budget.address, cusdc.address]) {
          try {
            const userAddress = wallet.account.address;
            values.add(await fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress, options }));
            names.add(name);
          } catch (e) {
            assert.match(String(e), DENIED);
          }
        }
      }
      const acl = {
        address: ACLAddress,
        abi: parseAbi(['function isAllowedForDecryption(bytes32) view returns (bool)']),
      };
      if (await pc.readContract({ ...acl, functionName: 'isAllowedForDecryption', args: [handle] }))
        names.add('PUBLIC');
      return `${[...values].join('/')}: ${[...names].join(' ')}`;
    };

    const tokenMayUse = (handle: Addr) =>
      pc.readContract({
        address: ACLAddress,
        abi: parseAbi(['function persistAllowed(bytes32, address) view returns (bool)']),
        functionName: 'persistAllowed',
        args: [handle, cusdc.address],
      });

    const fund = async (value: bigint) => {
      await usdc.write.mint([owner.account.address, value]);
      await usdc.write.approve([cusdc.address, value], o);
      await cusdc.write.wrap([owner.account.address, value], o);
      const data = encodeAbiParameters([{ type: 'uint256' }], [1n]);
      const input = await enc(value, owner, cusdc.address);
      return cusdc.write.confidentialTransferAndCall([budget.address, ...input, data], o);
    };
    const pay = async (value: bigint, from: Wallet = agent, to: Wallet = vendor) =>
      budget.write.pay([1n, to.account.address, ...(await enc(value, from)), MEMO], { account: from.account });
    const reclaim = async (value: bigint) => budget.write.reclaim([1n, ...(await enc(value))], o);
    const setCap = async (value: bigint) => budget.write.setPerTxCap([1n, ...(await enc(value))], o);
    const setHold = async (value: bigint) => budget.write.setHoldPolicy([1n, ...(await enc(value)), HOUR, 0], o);
    // Starts at the first second of a day, so a test cannot straddle two periods by accident.
    const setPeriodCap = async (value: bigint) => {
      const now = await networkHelpers.time.latest();
      await networkHelpers.time.increaseTo((Math.floor(now / DAY) + 1) * DAY);
      return budget.write.setPeriodCap([1n, ...(await enc(value)), DAY], o);
    };

    const handles = async () => {
      const [balance, spent, perTxCap] = await budget.read.accountHandles([1n]);
      const [periodCap, periodSpent, , , holdThreshold] = await budget.read.policy([1n]);
      return { balance, spent, periodSpent, perTxCap, periodCap, holdThreshold };
    };
    const totals = async () => {
      const h = await handles();
      return [await who(h.balance), await who(h.spent), await who(h.periodSpent)];
    };
    const limits = async () => {
      const h = await handles();
      return [await who(h.perTxCap), await who(h.periodCap), await who(h.holdThreshold)];
    };
    const payment = async (index: bigint) => {
      const p = await budget.read.payments([1n, index]);
      return { amount: p[2], held: p[4] };
    };
    const snapshot = async () => {
      const [balance, spent] = await budget.read.sharedTotals([1n]);
      return [await who(balance), await who(spent)];
    };
    // The amount handle of the (first) token transfer in a transaction: topics[3] of ConfidentialTransfer.
    const moved = async (hash: Addr) => {
      const { logs } = await pc.getTransactionReceipt({ hash });
      const handle = logs.find((l) => l.address.toLowerCase() === cusdc.address.toLowerCase() && l.topics.length === 4)
        ?.topics[3];
      assert.ok(handle);
      return handle;
    };

    // The usual starting point: 10,000 in the budget, cap 2,000 per payment, 5,000 per day, held above 500.
    const setUp = async () => {
      await fund(10_000n);
      await setCap(2_000n);
      await setPeriodCap(5_000n);
      await setHold(500n);
    };

    return {
      budget,
      who,
      tokenMayUse,
      fund,
      pay,
      reclaim,
      setCap,
      setHold,
      setPeriodCap,
      handles,
      totals,
      limits,
      payment,
      snapshot,
      moved,
      setUp,
    };
  }

  const LIMITS = ['2000: owner', '5000: owner', '500: owner'];

  void it('table, row by row: every number opens for exactly the promised roles, from opening the account to release and veto', async function () {
    const f = await deploy();
    const open = await f.handles();
    assert.deepEqual([await f.who(open.balance), await f.who(open.spent)], ['0: owner agent', '0: owner agent']);
    const funding = await f.moved(await f.fund(10_000n));
    await f.setCap(2_000n);
    await f.setPeriodCap(5_000n);
    await f.setHold(500n);
    assert.deepEqual(await f.totals(), ['10000: owner agent', '0: owner agent', '0: owner agent']);
    assert.deepEqual(await f.limits(), LIMITS);

    // [asked, accepted, paid at once, held]
    const cases = [
      [300n, 300n, 300n, 0n], // paid at once
      [800n, 800n, 0n, 800n], // held, released below
      [2_001n, 0n, 0n, 0n], // over the per-payment cap
      [700n, 700n, 0n, 700n], // held, vetoed below
    ];
    const receipts: Addr[] = [];
    const checkPayments = async () => {
      for (const [i, [, accepted, atOnce, held]] of cases.entries()) {
        const p = await f.payment(BigInt(i));
        assert.equal(await f.who(p.amount), `${String(accepted)}: owner agent`);
        assert.equal(await f.who(p.held), `${String(held)}: owner`);
        assert.equal(await f.who(receipts[i]), `${String(atOnce)}: vendor`);
      }
    };
    for (const [asked] of cases) receipts.push(await f.moved(await f.pay(asked)));
    await checkPayments();
    assert.deepEqual(await f.totals(), ['8200: owner agent', '1800: owner agent', '1800: owner agent']);

    await f.budget.write.veto([1n, 3n], o);
    await networkHelpers.time.increase(HOUR);
    const released = await f.budget.write.release([1n, 1n], { account: stranger.account });
    assert.equal(await f.who(await f.moved(released)), '800: vendor'); // not even the one who sent the release
    await checkPayments(); // neither the veto nor the release opened a payment to anyone new
    assert.deepEqual(await f.totals(), ['8900: owner agent', '1100: owner agent', '1800: owner agent']);

    const reclaimed = await f.moved(await f.reclaim(900n));
    assert.deepEqual(await f.totals(), ['8000: owner agent', '1100: owner agent', '1800: owner agent']);
    assert.deepEqual(await f.limits(), LIMITS);
    assert.deepEqual([await f.who(funding), await f.who(reclaimed)], ['10000: owner', '900: owner']);
  });

  void it('new agent: reads the current totals and its own payments; not earlier payments, limits or held parts. The old one keeps its payments', async function () {
    const f = await deploy();
    await f.setUp();
    await f.pay(300n);
    await f.pay(800n); // held
    await f.budget.write.setAgent([1n, agent2.account.address], o);
    assert.deepEqual(await f.totals(), [
      '8900: owner agent agent2',
      '1100: owner agent agent2',
      '1100: owner agent agent2',
    ]);
    await f.budget.write.veto([1n, 1n], o); // "replace the agent, then veto": the old agent does not see the money return
    const h = await f.handles();
    assert.deepEqual([await f.who(h.balance), await f.who(h.spent)], ['9700: owner agent2', '300: owner agent2']);
    await f.pay(600n, agent2); // held
    assert.deepEqual(await f.totals(), ['9100: owner agent2', '900: owner agent2', '1700: owner agent2']);
    const [p0, p1, p2] = [await f.payment(0n), await f.payment(1n), await f.payment(2n)];
    assert.deepEqual(
      [await f.who(p0.amount), await f.who(p1.amount), await f.who(p2.amount)],
      ['300: owner agent', '800: owner agent', '600: owner agent2'],
    );
    assert.deepEqual(
      [await f.who(p0.held), await f.who(p1.held), await f.who(p2.held)],
      ['0: owner', '800: owner', '600: owner'],
    );
    assert.deepEqual(await f.limits(), LIMITS);
    await f.setHold(400n); // the new threshold the documents tell the owner to set
    assert.equal(await f.who((await f.handles()).holdThreshold), '400: owner');
  });

  // Known limit (docs/PRIVACY.md): each number closes to a replaced agent only when that number itself changes.
  void it('known limit: after funding or a reclaim a replaced agent still reads total spent and spent this period; a payment closes them', async function () {
    const f = await deploy();
    await f.setUp();
    await f.pay(300n);
    await f.budget.write.setAgent([1n, agent2.account.address], o);
    await f.fund(1_000n);
    assert.deepEqual(await f.totals(), ['10700: owner agent2', '300: owner agent agent2', '300: owner agent agent2']);
    await f.reclaim(700n);
    assert.deepEqual(await f.totals(), ['10000: owner agent2', '300: owner agent agent2', '300: owner agent agent2']);
    await f.pay(1n, agent2);
    assert.deepEqual(await f.totals(), ['9999: owner agent2', '301: owner agent2', '301: owner agent2']);
  });

  void it('removed vendor: keeps its own receipts, also one released after its removal, and reads nothing of the next vendor', async function () {
    const f = await deploy();
    await f.setUp();
    const small = await f.moved(await f.pay(300n));
    await f.pay(800n); // held
    await f.budget.write.setVendor([1n, vendor.account.address, false], o);
    await f.budget.write.setVendor([1n, vendor2.account.address, true], o);
    const next = await f.moved(await f.pay(200n, agent, vendor2));
    await networkHelpers.time.increase(HOUR);
    const late = await f.moved(await f.budget.write.release([1n, 1n], { account: vendor.account }));
    assert.deepEqual(
      [await f.who(small), await f.who(late), await f.who(next)],
      ['300: vendor', '800: vendor', '200: vendor2'],
    );
    for (const [i, value] of [300n, 800n, 200n].entries()) {
      assert.equal(await f.who((await f.payment(BigInt(i))).amount), `${String(value)}: owner agent`);
    }
    assert.deepEqual(await f.totals(), ['8700: owner agent', '1300: owner agent', '1300: owner agent']);
    assert.deepEqual(await f.limits(), LIMITS);
  });

  void it('new auditor: starts with no access, not even to what was shared before; the old one keeps exactly what it was given', async function () {
    const f = await deploy();
    await f.setUp();
    await f.pay(300n);
    await f.pay(800n); // held
    await f.budget.write.shareTotals([1n], o);
    await f.budget.write.shareWithAuditor([1n, [1n]], o);
    const amounts = async () => [await f.who((await f.payment(0n)).amount), await f.who((await f.payment(1n)).amount)];
    const before = async () => {
      assert.deepEqual(await f.snapshot(), ['8900: owner agent auditor', '1100: owner agent auditor']);
      assert.deepEqual(await amounts(), ['300: owner agent', '800: owner agent auditor']);
    };
    await before();
    await f.budget.write.setAuditor([1n, auditor2.account.address], o);
    await before(); // the change of auditor opened nothing and closed nothing

    await f.pay(100n);
    await f.budget.write.shareTotals([1n], o);
    await f.budget.write.shareWithAuditor([1n, [0n]], o);
    assert.deepEqual(await f.snapshot(), ['8800: owner agent auditor2', '1200: owner agent auditor2']);
    assert.deepEqual(await amounts(), ['300: owner agent auditor2', '800: owner agent auditor']);
    // Sharing never opens the period spend, the limits or a held part.
    assert.equal(await f.who((await f.handles()).periodSpent), '1200: owner agent');
    assert.deepEqual(await f.limits(), LIMITS);
    for (const i of [0n, 1n, 2n]) assert.match(await f.who((await f.payment(i)).held), /^\d+: owner$/);
  });

  void it('veto: the auditor’s snapshot stays at its moment, and nobody new can read the vetoed payment', async function () {
    const f = await deploy();
    await f.setUp();
    const receipt = await f.moved(await f.pay(800n)); // held
    await f.budget.write.shareTotals([1n], o);
    await f.budget.write.veto([1n, 0n], o);
    assert.deepEqual(await f.snapshot(), ['9200: owner agent auditor', '800: owner agent auditor']);
    assert.deepEqual(await f.totals(), ['10000: owner agent', '0: owner agent', '800: owner agent']);
    const p = await f.payment(0n);
    assert.deepEqual([await f.who(p.amount), await f.who(p.held)], ['800: owner agent', '800: owner']);
    assert.equal(await f.who(receipt), '0: vendor'); // all the vendor ever gets of it: not how much was held
  });

  // The transfer to the vendor and the accepted amount are the same number here.
  void it('without a hold policy the vendor, the owner and the agent read the transfer itself; a later policy closes only later payments', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    const first = await f.moved(await f.pay(300n));
    assert.equal(first, (await f.payment(0n)).amount);
    assert.equal(await f.who(first), '300: owner agent vendor');
    await f.budget.write.shareWithAuditor([1n, [0n]], o);
    await f.setHold(500n);
    const second = await f.moved(await f.pay(200n));
    assert.equal(await f.who(first), '300: owner agent auditor vendor');
    assert.equal(await f.who(second), '200: vendor');
    assert.equal(await f.who((await f.payment(1n)).amount), '200: owner agent');
  });

  void it('the token has lasting access to what it moved, but not to the balance, totals, limits or a held part', async function () {
    const f = await deploy();
    const funding = await f.moved(await f.fund(10_000n));
    await f.setCap(2_000n);
    await f.setPeriodCap(5_000n);
    await f.setHold(500n);
    const receipt = await f.moved(await f.pay(300n));
    await f.pay(800n); // held
    await f.budget.write.shareTotals([1n], o);
    const closed = [...Object.values(await f.handles()), (await f.payment(1n)).held, (await f.payment(1n)).amount];
    for (const handle of closed) assert.equal(await f.tokenMayUse(handle), false);
    await networkHelpers.time.increase(HOUR);
    const released = await f.moved(await f.budget.write.release([1n, 1n], o));
    for (const handle of [funding, receipt, released]) assert.equal(await f.tokenMayUse(handle), true);
  });

  // Known limit (docs/PRIVACY.md): nobody but the owner and the agent can decrypt this number, but it is a plain sum.
  void it('known limit: a sole vendor and an auditor work out "spent this period" from what they may read', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.budget.write.shareTotals([1n], o); // at the start of the period
    const start = await f.snapshot();
    await f.setPeriodCap(5_000n);
    const receipts = [await f.moved(await f.pay(300n)), await f.moved(await f.pay(450n))];
    await f.budget.write.shareTotals([1n], o);
    assert.deepEqual(
      [await f.who(receipts[0]), await f.who(receipts[1])],
      ['300: owner agent vendor', '450: owner agent vendor'],
    );
    assert.deepEqual([start[1], (await f.snapshot())[1]], ['0: owner agent auditor', '750: owner agent auditor']);
    assert.equal(await f.who((await f.handles()).periodSpent), '750: owner agent'); // 300 + 450, and 750 - 0
  });
});
