import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import {
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
  parseEventLogs,
  stringToHex,
  toFunctionSelector,
  zeroAddress,
} from 'viem';

type Addr = `0x${string}`;
const MEMO = stringToHex('invoice-42', { size: 32 });
const ZERO_HANDLE: Addr = `0x${'00'.repeat(32)}`;
const DAY = 86_400;
const HOUR = 3_600;
const USDC = 1_000_000n; // 6 decimals
const [NONE, PENDING, RELEASED, VETOED] = [0, 1, 2, 3]; // AgentBudget.HoldStatus

// A revert raised inside the token callback bubbles up through the token, whose ABI does not know our errors:
// viem then shows only the 4-byte selector.
const err = (name: string) => new RegExp(`${name}|${toFunctionSelector(`${name}()`)}`);
const DENIED = /not authorized/; // the decrypt was refused by the access list, not by a typo in the test
const lowerArgs = (args: object) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v.toLowerCase() : v]));

void describe('AgentBudget (local FHE mock)', async function () {
  const { fhevm, viem, networkHelpers } = await network.create();
  const [owner, agent, auditor, vendor, vendor2, stranger, agent2, auditor2] = await viem.getWalletClients();
  const pc = await viem.getPublicClient();
  type Wallet = typeof owner;

  // Decrypt permits must start no later than both the wall clock (SDK) and the chain clock (mock).
  const permitStart = async () => {
    const chain = (await pc.getBlock()).timestamp;
    const wall = BigInt(Math.floor(Date.now() / 1000));
    return chain < wall ? chain : wall;
  };

  // Jump to the first second of the next period, so a test's payments cannot straddle a boundary by accident.
  const nextPeriod = async (seconds = DAY) => {
    const now = await networkHelpers.time.latest();
    await networkHelpers.time.increaseTo((Math.floor(now / seconds) + 1) * seconds);
  };

  // Account 1: owner -> agent, auditor; `vendor` is allow-listed.
  type TokenName =
    | 'MockCUSDC'
    | 'MockCUSDCTransientOnly'
    | 'MockCUSDCFreezable'
    | 'MockCUSDCShort'
    | 'MockCUSDCReentrant'
    | 'MockCUSDCLying';
  async function deploy(tokenName: TokenName = 'MockCUSDC') {
    const usdc = await viem.deployContract('MockUSDC');
    const cusdc = await viem.getContractAt('MockCUSDC', (await viem.deployContract(tokenName, [usdc.address])).address);
    const budget = await viem.deployContract('AgentBudget', [cusdc.address]);
    await budget.write.openAccount([agent.account.address, auditor.account.address], { account: owner.account });
    await budget.write.setVendor([1n, vendor.account.address, true], { account: owner.account });

    const enc = (contract: Addr, user: Addr, value: bigint) =>
      fhevm.helpers.encryptUint64({ value, contractAddress: contract, userAddress: user });

    const dec = async (handle: Addr, user: Wallet, contract: Addr = budget.address) =>
      fhevm.helpers.decryptUint64({
        euint64: handle,
        contractAddress: contract,
        userAddress: user.account.address,
        options: { validity: { startTimestamp: await permitStart(), durationDays: 365 } },
      });

    // Mint USDCMock and wrap it to cUSDCMock.
    const mint = async (to: Wallet, value: bigint, token = cusdc) => {
      await usdc.write.mint([to.account.address, value]);
      await usdc.write.approve([token.address, value], { account: to.account });
      await token.write.wrap([to.account.address, value], { account: to.account });
    };

    // confidentialTransferAndCall into the budget contract with data = abi.encode(id). Does not mint.
    const send = async (from: Wallet, value: bigint, id = 1n, token = cusdc) => {
      const e = await enc(token.address, from.account.address, value);
      const data = encodeAbiParameters([{ type: 'uint256' }], [id]);
      return token.write.confidentialTransferAndCall([budget.address, e.externalEuint64, e.inputProof, data], {
        account: from.account,
      });
    };

    const fund = async (value: bigint, id = 1n) => {
      await mint(owner, value);
      return send(owner, value, id);
    };

    const pay = async (value: bigint, o: { id?: bigint; to?: Wallet; from?: Wallet; memo?: Addr } = {}) => {
      const from = o.from ?? agent;
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.pay(
        [o.id ?? 1n, (o.to ?? vendor).account.address, e.externalEuint64, e.inputProof, o.memo ?? MEMO],
        { account: from.account },
      );
    };

    const reclaim = async (value: bigint, from: Wallet = owner, id = 1n) => {
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.reclaim([id, e.externalEuint64, e.inputProof], { account: from.account });
    };

    const setCap = async (value: bigint, from: Wallet = owner) => {
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.setPerTxCap([1n, e.externalEuint64, e.inputProof], { account: from.account });
    };

    const setPeriodCap = async (value: bigint, seconds = DAY, from: Wallet = owner) => {
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.setPeriodCap([1n, e.externalEuint64, e.inputProof, seconds], { account: from.account });
    };

    const setRefusals = async (value: bigint, from: Wallet = owner) => {
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.setRefusalLimit([1n, e.externalEuint64, e.inputProof], { account: from.account });
    };
    const setHold = async (value: bigint, seconds = HOUR, from: Wallet = owner, window = 0) => {
      const e = await enc(budget.address, from.account.address, value);
      return budget.write.setHoldPolicy([1n, e.externalEuint64, e.inputProof, seconds, window], {
        account: from.account,
      });
    };

    const policy = async (id = 1n) => {
      const [periodCap, periodSpent, periodLength, periodIndex, holdThreshold, holdSeconds] = await budget.read.policy([
        id,
      ]);
      return { periodCap, periodSpent, periodLength, periodIndex, holdThreshold, holdSeconds };
    };

    const payment = async (index: bigint, id = 1n) => {
      const [to, timestamp, amount, memo, held, releaseAt, status] = await budget.read.payments([id, index]);
      return { to, timestamp, amount, memo, held, releaseAt, status };
    };

    // The amount handle of the token transfer in a transaction. ConfidentialTransfer(from, to, amount): all three
    // indexed, the handle is topics[3].
    const moved = async (hash: Addr) => {
      const receipt = await pc.getTransactionReceipt({ hash });
      const handle = receipt.logs.find((l) => l.address === cusdc.address && l.topics.length === 4)?.topics[3];
      assert.ok(handle);
      return handle;
    };

    // The amount handles of every token transfer in a transaction, in order.
    const transfers = async (hash: Addr) =>
      (await pc.getTransactionReceipt({ hash })).logs
        .filter((l) => l.address.toLowerCase() === cusdc.address.toLowerCase() && l.topics.length === 4)
        .flatMap((l) => (l.topics[3] ? [l.topics[3]] : []));

    const handles = async (id = 1n) => {
      const [balance, spent, perTxCap] = await budget.read.accountHandles([id]);
      return { balance, spent, perTxCap };
    };

    const totals = async (user: Wallet = owner, id = 1n) => {
      const h = await handles(id);
      return { balance: await dec(h.balance, user), spent: await dec(h.spent, user) };
    };

    const paymentHandle = async (index: bigint, id = 1n) => (await budget.read.payments([id, index]))[2];

    // A vendor is on the token's list, not ours: it decrypts with contract = the token.
    const paymentAmount = async (index: bigint, user: Wallet = owner, id = 1n, contract: Addr = budget.address) =>
      dec(await paymentHandle(index, id), user, contract);

    const tokenBalance = async (who: Wallet) =>
      dec(await cusdc.read.confidentialBalanceOf([who.account.address]), who, cusdc.address);

    const events = async (hash: Addr) =>
      parseEventLogs({ abi: budget.abi, logs: (await pc.getTransactionReceipt({ hash })).logs });

    return {
      usdc,
      cusdc,
      budget,
      enc,
      dec,
      mint,
      send,
      fund,
      pay,
      reclaim,
      setCap,
      setPeriodCap,
      setHold,
      setRefusals,
      policy,
      payment,
      moved,
      transfers,
      handles,
      totals,
      paymentAmount,
      tokenBalance,
      paymentHandle,
      events,
    };
  }

  // ───────────────────────────── accounts

  void it('anyone opens an account and becomes its owner; one owner can run several agents', async function () {
    const f = await deploy();
    const tx = await f.budget.write.openAccount([agent2.account.address, auditor.account.address], {
      account: owner.account,
    });
    // A transaction cannot read the returned id: clients learn it from this event.
    const [opened] = await f.events(tx);
    assert.equal(opened.eventName, 'AccountOpened');
    assert.deepEqual(lowerArgs(opened.args), {
      id: 2n,
      owner: owner.account.address,
      agent: agent2.account.address,
      auditor: auditor.account.address,
    });
    await f.budget.write.openAccount([agent.account.address, auditor.account.address], { account: stranger.account });
    assert.equal(await f.budget.read.accountCount(), 3n);
    const lower = (xs: readonly unknown[]) => xs.map((x) => (typeof x === 'string' ? x.toLowerCase() : x));
    assert.deepEqual(lower(await f.budget.read.accountInfo([2n])), [
      owner.account.address,
      agent2.account.address,
      auditor.account.address,
      false,
    ]);
    assert.equal((await f.budget.read.accountInfo([3n]))[0].toLowerCase(), stranger.account.address);
  });

  void it('rejects zero addresses and unknown accounts', async function () {
    const f = await deploy();
    const o = { account: owner.account };
    await assert.rejects(f.budget.write.openAccount([zeroAddress, auditor.account.address], o), /ZeroAddress/);
    await assert.rejects(f.budget.write.openAccount([agent.account.address, zeroAddress], o), /ZeroAddress/);
    await assert.rejects(f.budget.write.setAgent([1n, zeroAddress], o), /ZeroAddress/);
    await assert.rejects(f.budget.write.setAuditor([1n, zeroAddress], o), /ZeroAddress/);
    await assert.rejects(f.budget.write.setPaused([9n, true], o), /UnknownAccount/);
    await assert.rejects(viem.deployContract('AgentBudget', [zeroAddress]), /ZeroAddress/);
  });

  void it('vendor list rejects the zero address, the contract itself and the token', async function () {
    const f = await deploy();
    for (const bad of [zeroAddress, f.budget.address, f.cusdc.address]) {
      await assert.rejects(f.budget.write.setVendor([1n, bad, true], { account: owner.account }), /BadVendor/);
    }
  });

  void it('only the owner manages the account', async function () {
    const f = await deploy();
    const s = { account: agent.account }; // not even the agent
    const a = stranger.account.address;
    await assert.rejects(f.budget.write.setVendor([1n, a, true], s), /NotOwner/);
    await assert.rejects(f.budget.write.setPaused([1n, true], s), /NotOwner/);
    await assert.rejects(f.budget.write.setAgent([1n, a], s), /NotOwner/);
    await assert.rejects(f.budget.write.setAuditor([1n, a], s), /NotOwner/);
    await assert.rejects(f.setCap(1n, agent), /NotOwner/);
    await assert.rejects(f.reclaim(1n, agent), /NotOwner/);
    await assert.rejects(f.budget.write.shareTotals([1n], s), /NotOwner/);
    await assert.rejects(f.budget.write.shareWithAuditor([1n, []], s), /NotOwner/);
  });

  // ───────────────────────────── funding

  void it('owner funds the budget; owner and agent can decrypt balance and spent', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    assert.deepEqual(await f.totals(owner), { balance: 1_000n, spent: 0n });
    assert.deepEqual(await f.totals(agent), { balance: 1_000n, spent: 0n });
  });

  void it('credits what actually arrived: an owner who cannot cover the transfer is credited 0', async function () {
    const f = await deploy();
    await f.mint(owner, 50n);
    await f.send(owner, 100n);
    assert.equal((await f.totals()).balance, 0n);
    assert.equal(await f.tokenBalance(owner), 50n);
  });

  void it('rejects funding from anyone but the account owner', async function () {
    const f = await deploy();
    await f.mint(stranger, 10n);
    await assert.rejects(f.send(stranger, 10n), err('NotOwner'));
    await f.mint(owner, 10n);
    await assert.rejects(f.send(owner, 10n, 9n), err('UnknownAccount'));
  });

  void it('rejects a callback that does not come from the token: direct call and a fake token', async function () {
    const f = await deploy();
    const data = encodeAbiParameters([{ type: 'uint256' }], [1n]);
    await assert.rejects(
      f.budget.write.onConfidentialTransferReceived([owner.account.address, owner.account.address, ZERO_HANDLE, data], {
        account: owner.account,
      }),
      /NotToken/,
    );
    const fake = await viem.deployContract('MockCUSDC', [f.usdc.address]);
    await f.mint(owner, 10n, fake);
    await assert.rejects(f.send(owner, 10n, 1n, fake), err('NotToken'));
  });

  // ───────────────────────────── paying

  void it('agent pays an allow-listed vendor; balance, spent and the payment record follow', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    const tx = await f.pay(300n);
    assert.equal(await f.tokenBalance(vendor), 300n);
    assert.deepEqual(await f.totals(), { balance: 700n, spent: 300n });

    assert.equal(await f.budget.read.paymentCount([1n]), 1n);
    const [to, timestamp, , memo] = await f.budget.read.payments([1n, 0n]);
    const block = await pc.getBlock({ blockHash: (await pc.getTransactionReceipt({ hash: tx })).blockHash });
    assert.equal(to.toLowerCase(), vendor.account.address);
    assert.equal(timestamp, block.timestamp);
    assert.equal(memo, MEMO);
    assert.equal(await f.paymentAmount(0n, owner), 300n);
    assert.equal(await f.paymentAmount(0n, agent), 300n);

    const paid = async (hash: Addr) => (await f.events(hash)).filter((e) => e.eventName === 'Paid').map((e) => e.args);
    assert.deepEqual((await paid(tx)).map(lowerArgs), [
      { id: 1n, vendor: vendor.account.address, index: 0n, memo: MEMO },
    ]);
    assert.equal((await paid(await f.pay(1n)))[0].index, 1n); // the index the auditor is later pointed at
  });

  // Not every ERC-7984 token leaves the paying contract a permanent grant on the transferred amount.
  void it('keeps its own access to stored payment amounts (token that grants the caller transient access only)', async function () {
    const f = await deploy('MockCUSDCTransientOnly');
    await f.fund(100n);
    await f.pay(30n);
    assert.deepEqual(await f.totals(), { balance: 70n, spent: 30n });
    assert.equal(await f.paymentAmount(0n, owner), 30n);
    assert.equal(await f.paymentAmount(0n, agent), 30n);
    await f.budget.write.shareWithAuditor([1n, [0n]], { account: owner.account });
    assert.equal(await f.paymentAmount(0n, auditor), 30n);
  });

  // 2^63 units twice = 2^64. Only a free-mint test token gets there (the vendor hands the money back in between),
  // but a spent total that reads 0 after two payments would be a forged audit figure.
  void it('spent total sticks at the uint64 maximum instead of wrapping to 0', async function () {
    const f = await deploy();
    const half = 2n ** 63n;
    await f.fund(half);
    await f.pay(half);
    const e = await f.enc(f.cusdc.address, vendor.account.address, half);
    await f.cusdc.write.confidentialTransfer([owner.account.address, e.externalEuint64, e.inputProof], {
      account: vendor.account,
    });
    await f.send(owner, half);
    await f.pay(half);
    assert.equal(await f.tokenBalance(vendor), half); // control: the second payment really moved
    assert.deepEqual(await f.totals(), { balance: 0n, spent: 2n ** 64n - 1n });
  });

  // Once at the maximum the real figure is unknown: taking a veto off it would give a smaller, believable number.
  void it('spent total that has reached the uint64 maximum stays there after a veto; the money still comes back', async function () {
    const f = await deploy();
    const half = 2n ** 63n;
    await f.fund(half);
    await f.pay(half);
    const e = await f.enc(f.cusdc.address, vendor.account.address, half);
    await f.cusdc.write.confidentialTransfer([owner.account.address, e.externalEuint64, e.inputProof], {
      account: vendor.account,
    });
    await f.send(owner, half);
    await f.setHold(0n);
    await f.pay(half); // held
    assert.deepEqual(await f.totals(), { balance: 0n, spent: 2n ** 64n - 1n });
    await f.budget.write.veto([1n, 1n], { account: owner.account });
    assert.deepEqual(await f.totals(), { balance: half, spent: 2n ** 64n - 1n });
  });

  void it('a payment above the balance moves 0 and is recorded as 0', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.pay(101n);
    assert.equal(await f.tokenBalance(vendor), 0n);
    assert.deepEqual(await f.totals(), { balance: 100n, spent: 0n });
    assert.equal(await f.paymentAmount(0n), 0n);
    await f.pay(100n); // exactly the balance goes through
    assert.equal(await f.tokenBalance(vendor), 100n);
  });

  void it('per-payment cap: above the cap moves 0, at the cap goes through; only the owner can read the cap', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    assert.equal((await f.handles()).perTxCap, ZERO_HANDLE); // default: no cap
    await f.pay(900n);
    assert.equal(await f.tokenBalance(vendor), 900n);

    await f.fund(900n);
    await f.setCap(50n);
    await f.pay(51n);
    assert.equal(await f.tokenBalance(vendor), 900n);
    await f.pay(50n);
    assert.equal(await f.tokenBalance(vendor), 950n);
    assert.deepEqual(await f.totals(), { balance: 950n, spent: 950n });

    const { perTxCap } = await f.handles();
    assert.equal(await f.dec(perTxCap, owner), 50n);
    await assert.rejects(f.dec(perTxCap, agent));
    await assert.rejects(f.dec(perTxCap, auditor));
  });

  void it('with a cap set, a payment under the cap but over the balance still moves 0 (pool holds another account’s money)', async function () {
    const f = await deploy();
    await f.budget.write.openAccount([agent2.account.address, auditor.account.address], { account: owner.account });
    await f.fund(1_000n, 2n);
    await f.fund(100n, 1n);
    await f.setCap(500n);
    await f.pay(200n);
    assert.equal(await f.tokenBalance(vendor), 0n);
    assert.deepEqual(await f.totals(owner, 1n), { balance: 100n, spent: 0n });
    assert.deepEqual(await f.totals(owner, 2n), { balance: 1_000n, spent: 0n });
  });

  // Known limit (docs/PRIVACY.md): the cap stops one oversized payment; it is not a secret the agent cannot learn.
  void it('known limit: the agent finds the hidden cap by probing, and probes above the cap cost nothing', async function () {
    const f = await deploy();
    await f.fund(100_000n);
    await f.setCap(500n);
    let lo = 0n;
    let hi = 1_023n;
    let paid = 0n;
    let free = 0;
    let n = 0n;
    while (lo < hi) {
      const mid = (lo + hi + 1n) / 2n;
      await f.pay(mid);
      const got = await f.paymentAmount(n++, agent);
      if (got === 0n) {
        hi = mid - 1n;
        free++;
      } else {
        lo = mid;
        paid += got;
      }
    }
    console.log(
      `cap probe: found ${String(lo)} in ${String(n)} payments; ${String(free)} moved 0; paid ${String(paid)}`,
    );
    assert.equal(lo, 500n);
    assert.ok(free > 0);
    assert.equal(await f.tokenBalance(vendor), paid); // only the probes at or under the cap cost money
  });

  void it('refusal limit: after that many refused payments everything moves 0 until the owner sets the limit again', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setCap(500n);
    await f.setRefusals(2n);
    await f.pay(501n);
    await f.pay(100n); // one refusal is not enough
    assert.equal(await f.tokenBalance(vendor), 100n);
    await f.pay(502n);
    await f.pay(100n); // fits every limit, but the account is locked
    assert.equal(await f.tokenBalance(vendor), 100n);
    assert.deepEqual(await f.totals(), { balance: 9_900n, spent: 100n });

    const [count, limit] = await f.budget.read.refusals([1n]);
    assert.deepEqual([await f.dec(count, owner), await f.dec(limit, owner)], [3n, 2n]);
    // Not even the agent: it would stop one try before the lock.
    for (const who of [agent, auditor, vendor, stranger])
      for (const handle of [count, limit]) await assert.rejects(f.dec(handle, who));

    const hash = await f.setRefusals(2n);
    assert.deepEqual(
      (await f.events(hash)).map((e) => [e.eventName, e.args]),
      [['RefusalLimitSet', { id: 1n }]],
    );
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 200n);
  });

  void it('refusal limit: off by default, a huge number turns it off again, 0 locks at once; only the owner sets it', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await f.setCap(500n);
    assert.deepEqual(await f.budget.read.refusals([1n]), [ZERO_HANDLE, ZERO_HANDLE]);
    await f.setRefusals(1n);
    await f.pay(501n);
    await f.setRefusals(2n ** 64n - 1n);
    await f.pay(501n);
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 100n);
    await f.setRefusals(0n);
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 100n);
    for (const who of [agent, stranger]) await assert.rejects(f.setRefusals(9n, who), /NotOwner/);
  });

  void it('refusal limit: a new agent is locked out too, and a payment that was held before still goes out', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setCap(1_000n);
    await f.setHold(500n);
    await f.setRefusals(1n);
    await f.pay(800n); // held
    await f.pay(1_001n); // refused: locked from here on
    await f.budget.write.setAgent([1n, stranger.account.address], { account: owner.account });
    await f.pay(10n, { from: stranger });
    assert.equal(await f.tokenBalance(vendor), 0n);
    await networkHelpers.time.increase(HOUR);
    await f.budget.write.release([1n, 0n], { account: stranger.account });
    assert.equal(await f.tokenBalance(vendor), 800n);
  });

  void it('refusal limit: guessing downwards from far above the cap ends in a locked account, far from the answer', async function () {
    const f = await deploy();
    await f.fund(100_000n);
    await f.setCap(500n);
    await f.setRefusals(3n);
    let [lo, hi, n] = [0n, 100_000n, 0n];
    while (lo < hi && n < 12n) {
      const mid = (lo + hi + 1n) / 2n;
      await f.pay(mid);
      if ((await f.paymentAmount(n++, agent)) === 0n) hi = mid - 1n;
      else lo = mid;
    }
    assert.equal(lo, 0n); // every guess came back 0, also those under the cap: the search ends at the wrong end
    assert.equal(await f.tokenBalance(vendor), 0n);
  });

  // The limit does not keep the cap a secret from an agent that climbs from below and really pays. It ends the climb.
  void it('known limit: climbing from below gets close to the cap before the lock; afterwards nothing moves', async function () {
    const f = await deploy();
    await f.fund(100_000n);
    await f.setCap(500n);
    await f.setRefusals(2n);
    let [lo, hi, n, refused] = [0n, 0n, 0n, 0];
    while (refused < 2) {
      const next = hi === 0n ? (lo === 0n ? 1n : lo * 2n) : (lo + hi) / 2n;
      await f.pay(next);
      if ((await f.paymentAmount(n++, agent)) === 0n) [hi, refused] = [next, refused + 1];
      else lo = next;
    }
    const paid = await f.tokenBalance(vendor);
    console.log(
      `climb: cap 500 is in [${String(lo)}, ${String(hi)}) after ${String(n)} payments, ${String(paid)} paid`,
    );
    assert.ok(lo <= 500n && 500n < hi);
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), paid);
  });

  void it('the agent cannot pass a handle it has no access to (the cap) as the payment amount', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await f.setCap(5_000n);
    const h = await f.handles();
    const a = { account: agent.account };
    await assert.rejects(
      f.budget.write.pay([1n, vendor.account.address, h.perTxCap, '0x', MEMO], a),
      /SenderNotAllowedToUseHandle/,
    );
    // control: a handle the agent does have (the balance) is accepted with an empty proof
    await f.budget.write.pay([1n, vendor.account.address, h.balance, '0x', MEMO], a);
    assert.equal(await f.paymentAmount(0n, agent), 1_000n);
  });

  void it('an outsider with its own account cannot replay or reuse another account’s ciphertexts', async function () {
    const f = await deploy();
    const s = { account: stranger.account };
    const me = stranger.account.address;
    // The attacker is owner, agent and vendor of account 2, and funds it generously.
    await f.budget.write.openAccount([me, me], s);
    await f.budget.write.setVendor([2n, me, true], s);
    await f.mint(stranger, 1_000_000n);
    await f.send(stranger, 1_000_000n, 2n);

    await f.mint(owner, 1_000n);
    const fundIn = await f.enc(f.cusdc.address, owner.account.address, 1_000n);
    const data = (id: bigint) => encodeAbiParameters([{ type: 'uint256' }], [id]);
    await f.cusdc.write.confidentialTransferAndCall(
      [f.budget.address, fundIn.externalEuint64, fundIn.inputProof, data(1n)],
      { account: owner.account },
    );
    await f.setCap(800n);
    const payIn = await f.enc(f.budget.address, agent.account.address, 300n);
    await f.budget.write.pay([1n, vendor.account.address, payIn.externalEuint64, payIn.inputProof, MEMO], {
      account: agent.account,
    });
    const h = await f.handles();

    // (a) replay the agent's encrypted input with its proof
    await assert.rejects(f.budget.write.pay([2n, me, payIn.externalEuint64, payIn.inputProof, MEMO], s));
    await assert.rejects(f.budget.write.reclaim([2n, payIn.externalEuint64, payIn.inputProof], s));
    await assert.rejects(f.budget.write.setPerTxCap([2n, payIn.externalEuint64, payIn.inputProof], s));
    // (b) pass the victim's handles with an empty proof
    for (const handle of [payIn.externalEuint64, h.balance, h.spent, h.perTxCap, await f.paymentHandle(0n)]) {
      await assert.rejects(f.budget.write.pay([2n, me, handle, '0x', MEMO], s), /SenderNotAllowedToUseHandle/);
      await assert.rejects(f.budget.write.reclaim([2n, handle, '0x'], s), /SenderNotAllowedToUseHandle/);
      await assert.rejects(f.budget.write.setPerTxCap([2n, handle, '0x'], s), /SenderNotAllowedToUseHandle/);
    }
    // (c) replay the owner's funding input through the token, (d) hand the token a victim handle directly
    await assert.rejects(
      f.cusdc.write.confidentialTransferAndCall(
        [f.budget.address, fundIn.externalEuint64, fundIn.inputProof, data(2n)],
        s,
      ),
    );
    await assert.rejects(
      f.cusdc.write.confidentialTransferAndCall([f.budget.address, h.balance, data(2n)], s),
      /ERC7984UnauthorizedUseOfEncryptedAmount/,
    );
    assert.equal(await f.budget.read.paymentCount([2n]), 0n);
    assert.deepEqual(await f.totals(stranger, 2n), { balance: 1_000_000n, spent: 0n });
  });

  void it('blocks a vendor that is not allow-listed, a caller that is not the agent, and a paused account', async function () {
    const f = await deploy();
    await f.fund(100n);
    await assert.rejects(f.pay(10n, { to: vendor2 }), /VendorNotAllowed/);
    await assert.rejects(f.pay(10n, { from: owner }), /NotAgent/);
    await assert.rejects(f.pay(10n, { from: stranger }), /NotAgent/);

    await f.budget.write.setPaused([1n, true], { account: owner.account });
    await assert.rejects(f.pay(10n), /AccountPaused/);
    await f.budget.write.setPaused([1n, false], { account: owner.account });
    await f.budget.write.setVendor([1n, vendor.account.address, false], { account: owner.account });
    await assert.rejects(f.pay(10n), /VendorNotAllowed/);
    assert.equal(await f.budget.read.paymentCount([1n]), 0n);
    assert.equal((await f.totals()).balance, 100n);
  });

  void it('accounts are isolated: one account cannot spend another account’s budget', async function () {
    const f = await deploy();
    await f.budget.write.openAccount([agent2.account.address, auditor.account.address], { account: owner.account });
    await f.budget.write.setVendor([2n, vendor.account.address, true], { account: owner.account });
    await f.fund(100n, 1n);
    await f.pay(50n, { id: 2n, from: agent2 }); // account 2 is empty although the contract holds 100
    assert.equal(await f.tokenBalance(vendor), 0n);
    await assert.rejects(f.pay(50n, { id: 1n, from: agent2 }), /NotAgent/);
    await f.fund(30n, 2n);
    await f.pay(30n, { id: 2n, from: agent2 });
    assert.equal(await f.tokenBalance(vendor), 30n);
    await f.reclaim(50n, owner, 2n); // account 2 is empty again: reclaiming from it must not drain account 1
    assert.equal(await f.tokenBalance(owner), 0n);
    assert.deepEqual(await f.totals(owner, 1n), { balance: 100n, spent: 0n });
    assert.deepEqual(await f.totals(agent2, 2n), { balance: 0n, spent: 30n });
    await assert.rejects(f.dec((await f.handles(1n)).balance, agent2)); // agent 2 cannot read account 1
  });

  // ───────────────────────────── reclaim and key rotation

  void it('owner reclaims unspent budget; over-balance reclaims move 0; works while paused', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.budget.write.setPaused([1n, true], { account: owner.account });
    await f.reclaim(40n);
    assert.equal(await f.tokenBalance(owner), 40n);
    await f.reclaim(61n);
    assert.equal(await f.tokenBalance(owner), 40n);
    assert.deepEqual(await f.totals(), { balance: 60n, spent: 0n });
  });

  void it('after the owner replaces the agent, the old agent can neither pay nor read new values', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.budget.write.setAgent([1n, agent2.account.address], { account: owner.account });
    await assert.rejects(f.pay(10n), /NotAgent/);
    assert.equal((await f.totals(agent2)).balance, 100n); // new agent reads the current balance at once
    await f.pay(10n, { from: agent2 });
    assert.equal(await f.tokenBalance(vendor), 10n);
    assert.equal((await f.totals(agent2)).balance, 90n);
    await assert.rejects(f.dec((await f.handles()).balance, agent));
    await assert.rejects(f.paymentAmount(0n, agent));
  });

  // Known limit (docs/PRIVACY.md): the spent total is granted to the current agent, so it shows the earlier sum.
  void it('known limit: a replacement agent cannot open earlier payments but reads their sum in the spent total', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await f.pay(321n);
    await f.budget.write.setAgent([1n, agent2.account.address], { account: owner.account });
    await assert.rejects(f.paymentAmount(0n, agent2), DENIED);
    assert.equal((await f.totals(agent2)).spent, 321n);
    // The replaced agent still reads the numbers it already knew, each until the contract rewrites it.
    assert.equal((await f.totals(agent)).balance, 679n);
  });

  // ───────────────────────────── who can decrypt what

  void it('a vendor reads only its own receipts; a sole vendor can add them up to the spent total', async function () {
    const f = await deploy();
    await f.budget.write.setVendor([1n, vendor2.account.address, true], { account: owner.account });
    await f.fund(1_000n);
    await f.pay(40n);
    await f.pay(60n);
    await f.pay(2_000n); // moves 0: the vendor sees a 0 receipt
    let sum = 0n;
    for (const i of [0n, 1n, 2n]) sum += await f.paymentAmount(i, vendor, 1n, f.cusdc.address);
    assert.equal(await f.paymentAmount(2n, vendor, 1n, f.cusdc.address), 0n);
    assert.equal(sum, (await f.totals()).spent); // known limit: its receipts are the whole spent total
    await f.pay(5n, { to: vendor2 });
    await assert.rejects(f.paymentAmount(3n, vendor, 1n, f.cusdc.address), DENIED); // another vendor's receipt
    await assert.rejects(f.paymentAmount(0n, vendor2, 1n, f.cusdc.address), DENIED);
    const h = await f.handles();
    for (const handle of [h.balance, h.spent]) await assert.rejects(f.dec(handle, vendor), DENIED);
  });

  void it('the funding and reclaim amounts (handles in the token event) open for the owner only', async function () {
    const f = await deploy();
    const funded = await f.moved(await f.fund(1_000n));
    const reclaimed = await f.moved(await f.reclaim(400n));
    assert.equal(await f.dec(funded, owner, f.cusdc.address), 1_000n);
    assert.equal(await f.dec(reclaimed, owner, f.cusdc.address), 400n);
    for (const who of [agent, auditor, vendor, stranger]) {
      for (const handle of [funded, reclaimed]) {
        await assert.rejects(f.dec(handle, who, f.cusdc.address), DENIED);
        await assert.rejects(f.dec(handle, who), DENIED);
      }
    }
  });

  // ───────────────────────────── selective disclosure

  void it('the auditor, the vendor and strangers can decrypt nothing by default', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.setCap(80n);
    await f.pay(30n);
    const h = await f.handles();
    const [, , amount] = await f.budget.read.payments([1n, 0n]);
    assert.equal(await f.dec(h.balance, owner), 70n); // control: the same call works for the owner
    for (const who of [auditor, stranger]) {
      for (const handle of [h.balance, h.spent, h.perTxCap, amount]) await assert.rejects(f.dec(handle, who), DENIED);
    }
    for (const handle of [h.balance, h.spent, h.perTxCap]) await assert.rejects(f.dec(handle, vendor), DENIED);
    assert.deepEqual(await f.budget.read.sharedTotals([1n]), [ZERO_HANDLE, ZERO_HANDLE]);
    // The contract's pooled token balance (all accounts together) opens for nobody.
    const pool = await f.cusdc.read.confidentialBalanceOf([f.budget.address]);
    for (const who of [owner, agent, auditor, vendor, stranger]) {
      await assert.rejects(f.dec(pool, who, f.cusdc.address), DENIED);
      await assert.rejects(f.dec(pool, who), DENIED);
    }
  });

  void it('sharing on one account opens nothing on another account with the same auditor', async function () {
    const f = await deploy();
    await f.budget.write.openAccount([agent2.account.address, auditor.account.address], { account: owner.account });
    await f.budget.write.setVendor([2n, vendor.account.address, true], { account: owner.account });
    await f.fund(100n, 1n);
    await f.fund(200n, 2n);
    await f.pay(10n);
    await f.pay(20n, { id: 2n, from: agent2 });
    await f.budget.write.shareTotals([1n], { account: owner.account });
    await f.budget.write.shareWithAuditor([1n, [0n]], { account: owner.account });
    const h2 = await f.handles(2n);
    for (const handle of [h2.balance, h2.spent, await f.paymentHandle(0n, 2n)]) {
      await assert.rejects(f.dec(handle, auditor), DENIED);
    }
    assert.deepEqual(await f.budget.read.sharedTotals([2n]), [ZERO_HANDLE, ZERO_HANDLE]);
  });

  void it('shareWithAuditor opens exactly the chosen payments', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.pay(10n);
    await f.pay(20n);
    await f.pay(30n);
    await f.budget.write.shareWithAuditor([1n, [0n, 2n]], { account: owner.account });
    assert.equal(await f.paymentAmount(0n, auditor), 10n);
    assert.equal(await f.paymentAmount(2n, auditor), 30n);
    await assert.rejects(f.paymentAmount(1n, auditor));
    await assert.rejects(f.paymentAmount(0n, stranger));
    const h = await f.handles();
    await assert.rejects(f.dec(h.balance, auditor)); // sharing payments does not open the totals
    await assert.rejects(f.budget.write.shareWithAuditor([1n, [3n]], { account: owner.account })); // no such payment
  });

  void it('shareTotals is a point-in-time snapshot: later payments are not visible to the auditor', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.pay(10n);
    await f.budget.write.shareTotals([1n], { account: owner.account });
    const [snapBalance, snapSpent] = await f.budget.read.sharedTotals([1n]);
    assert.equal(await f.dec(snapBalance, auditor), 90n);
    assert.equal(await f.dec(snapSpent, auditor), 10n);
    // The payment ciphertext stays closed, but its value may still follow from the totals (see the next test).
    await assert.rejects(f.paymentAmount(0n, auditor));

    await f.pay(25n);
    const live = await f.handles();
    assert.equal(await f.dec(live.balance, owner), 65n);
    await assert.rejects(f.dec(live.balance, auditor));
    await assert.rejects(f.dec(live.spent, auditor));
    assert.deepEqual(await f.budget.read.sharedTotals([1n]), [snapBalance, snapSpent]);
    assert.equal(await f.dec(snapBalance, auditor), 90n); // the old snapshot still reads the old numbers

    // A payment that moves 0 also replaces the handles: the auditor loses the live view again.
    await f.budget.write.shareTotals([1n], { account: owner.account });
    assert.equal(await f.dec((await f.handles()).balance, auditor), 65n);
    await f.pay(1_000n);
    await assert.rejects(f.dec((await f.handles()).balance, auditor), DENIED);
    await assert.rejects(f.dec((await f.handles()).spent, auditor), DENIED);
  });

  // Known limit (docs/PRIVACY.md): the ciphertexts that were not shared stay closed, their values do not stay secret.
  void it('known limit: shared totals let the auditor work out amounts that were never shared', async function () {
    const f = await deploy();
    const o = { account: owner.account };
    const snapshot = async () => {
      await f.budget.write.shareTotals([1n], o);
      const [balance, spent] = await f.budget.read.sharedTotals([1n]);
      return { balance: await f.dec(balance, auditor), spent: await f.dec(spent, auditor) };
    };
    await f.fund(1_000n);
    await f.pay(123n);
    const s1 = await snapshot();
    assert.equal(s1.balance + s1.spent, 1_000n); // the funding amount
    assert.equal(s1.spent, 123n); // one payment so far (the count is public): this is payment 0
    await f.pay(77n);
    const s2 = await snapshot();
    assert.equal(s2.spent - s1.spent, 77n); // two snapshots bracket payment 1
    await f.pay(25n);
    await f.budget.write.shareWithAuditor([1n, [0n, 1n]], o);
    const s3 = await snapshot();
    const known = (await f.paymentAmount(0n, auditor)) + (await f.paymentAmount(1n, auditor));
    assert.equal(s3.spent - known, 25n); // all but one shared: the last one follows
    await assert.rejects(f.paymentAmount(2n, auditor), DENIED); // although its ciphertext is still closed
  });

  // Known limit (docs/PRIVACY.md): ERC7984.requestDiscloseEncryptedAmount needs only "caller and token have access".
  void it('known limit: whoever can decrypt a payment can make it public through the token; totals cannot via the token', async function () {
    const f = await deploy();
    const isPublic = (handle: Addr) =>
      fhevm.helpers.decryptPublicUint64({ euint64: handle }).then(
        (v) => v,
        () => 'not public',
      );
    await f.fund(1_000n);
    await f.pay(321n);
    await f.pay(111n);
    const [p0, p1] = [await f.paymentHandle(0n), await f.paymentHandle(1n)];
    assert.equal(await isPublic(p0), 'not public');
    await assert.rejects(f.cusdc.write.requestDiscloseEncryptedAmount([p0], { account: stranger.account }));
    await f.cusdc.write.requestDiscloseEncryptedAmount([p0], { account: vendor.account });
    assert.equal(await isPublic(p0), 321n);

    await assert.rejects(f.cusdc.write.requestDiscloseEncryptedAmount([p1], { account: auditor.account }));
    await f.budget.write.shareWithAuditor([1n, [1n]], { account: owner.account });
    await f.cusdc.write.requestDiscloseEncryptedAmount([p1], { account: auditor.account });
    assert.equal(await isPublic(p1), 111n);

    // Balance and spent total never pass through the token, so the token cannot publish them.
    await f.budget.write.shareTotals([1n], { account: owner.account });
    const h = await f.handles();
    for (const who of [owner, agent, auditor]) {
      for (const handle of [h.balance, h.spent]) {
        await assert.rejects(f.cusdc.write.requestDiscloseEncryptedAmount([handle], { account: who.account }));
        assert.equal(await isPublic(handle), 'not public');
      }
    }
  });

  void it('after the owner replaces the auditor, the old auditor gets no new access', async function () {
    const f = await deploy();
    await f.fund(100n);
    await f.pay(10n);
    await f.budget.write.setAuditor([1n, auditor2.account.address], { account: owner.account });
    await f.budget.write.shareTotals([1n], { account: owner.account });
    await f.budget.write.shareWithAuditor([1n, [0n]], { account: owner.account });
    const [snapBalance] = await f.budget.read.sharedTotals([1n]);
    assert.equal(await f.dec(snapBalance, auditor2), 90n);
    assert.equal(await f.paymentAmount(0n, auditor2), 10n);
    await assert.rejects(f.dec(snapBalance, auditor));
    await assert.rejects(f.paymentAmount(0n, auditor));
  });

  // ───────────────────────────── period cap (running total per period)

  void it('period cap: a large amount split into small payments cannot pass the period total', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setCap(100n);
    await nextPeriod();
    await f.setPeriodCap(250n);
    await f.pay(100n);
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 200n);
    await f.pay(100n); // 200 + 100 > 250: moves 0 although it is within the per-payment cap and the balance
    assert.equal(await f.tokenBalance(vendor), 200n);
    assert.equal(await f.paymentAmount(2n), 0n);
    await f.pay(50n); // a refused payment used up none of the allowance: exactly up to the cap still goes
    assert.equal(await f.tokenBalance(vendor), 250n);
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), 250n);
    assert.deepEqual(await f.totals(), { balance: 9_750n, spent: 250n });
    const p = await f.policy();
    assert.equal(await f.dec(p.periodSpent, owner), 250n);
    assert.equal(await f.dec(p.periodSpent, agent), 250n);
    assert.equal(p.periodLength, DAY);
  });

  void it('period cap: the allowance comes back when the next period starts', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await nextPeriod();
    await f.setPeriodCap(100n);
    await f.pay(100n);
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 100n);
    const before = (await f.policy()).periodIndex;
    await nextPeriod();
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 200n);
    const p = await f.policy();
    assert.equal(p.periodIndex, before + 1n);
    assert.equal(await f.dec(p.periodSpent, owner), 100n); // only this period's spend
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), 200n);
  });

  void it('period cap, per-payment cap and balance combine: any one of them refuses the payment', async function () {
    const f = await deploy();
    await f.fund(300n);
    await f.setCap(100n);
    await nextPeriod();
    await f.setPeriodCap(500n);
    await f.pay(101n); // over the per-payment cap
    assert.equal(await f.tokenBalance(vendor), 0n);
    for (let i = 0; i < 3; i++) await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 300n);
    await f.pay(1n); // over the balance (0 left), within both caps
    assert.equal(await f.tokenBalance(vendor), 300n);
    await f.fund(1_000n);
    await f.pay(100n);
    await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 500n);
    await f.pay(1n); // over the period cap, within the per-payment cap and the balance
    assert.equal(await f.tokenBalance(vendor), 500n);
    assert.deepEqual(await f.totals(), { balance: 800n, spent: 500n });
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 500n);
  });

  void it('period cap lowered below what is already spent refuses everything; a new period length restarts the count', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await nextPeriod();
    await f.setPeriodCap(500n);
    await f.pay(300n);
    await f.setPeriodCap(200n); // same length: the 300 already spent this period still counts
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 300n);
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), 300n);
    await f.setPeriodCap(200n, 2 * DAY);
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 0n);
    await f.pay(200n);
    assert.equal(await f.tokenBalance(vendor), 500n);
  });

  void it('period cap: only the owner sets and reads it; owner and current agent read the period spend', async function () {
    const f = await deploy();
    assert.deepEqual(await f.policy(), {
      periodCap: ZERO_HANDLE,
      periodSpent: ZERO_HANDLE,
      periodLength: 0,
      periodIndex: 0n,
      holdThreshold: ZERO_HANDLE,
      holdSeconds: 0,
    });
    await assert.rejects(f.setPeriodCap(1n, DAY, agent), /NotOwner/);
    await assert.rejects(f.setPeriodCap(1n, 0), /BadPeriod/);
    await f.fund(1_000n);
    await f.setPeriodCap(400n);
    await f.pay(30n);
    const p = await f.policy();
    assert.equal(await f.dec(p.periodCap, owner), 400n);
    for (const who of [agent, auditor, vendor, stranger]) await assert.rejects(f.dec(p.periodCap, who), DENIED);
    for (const who of [auditor, vendor, stranger]) await assert.rejects(f.dec(p.periodSpent, who), DENIED);
    await assert.rejects(
      f.budget.write.pay([1n, vendor.account.address, p.periodCap, '0x', MEMO], { account: agent.account }),
      /SenderNotAllowedToUseHandle/,
    );
    await f.budget.write.setAgent([1n, agent2.account.address], { account: owner.account });
    assert.equal(await f.dec(p.periodSpent, agent2), 30n); // the replacement agent reads the current period spend
  });

  // ───────────────────────────── hold above a hidden threshold; the owner can veto

  void it('hold: at or under the threshold the vendor is paid at once, above it nothing arrives; both leave the budget at once', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setHold(500n);
    const tx = await f.pay(500n);
    assert.equal(await f.tokenBalance(vendor), 500n);
    await f.pay(501n);
    assert.equal(await f.tokenBalance(vendor), 500n);
    assert.deepEqual(await f.totals(), { balance: 8_999n, spent: 1_001n });
    const [small, large] = [await f.payment(0n), await f.payment(1n)];
    const block = await pc.getBlock({ blockHash: (await pc.getTransactionReceipt({ hash: tx })).blockHash });
    assert.equal(small.releaseAt, block.timestamp + BigInt(HOUR));
    assert.deepEqual([small.status, large.status], [PENDING, PENDING]);
    assert.equal(await f.dec(small.amount, owner), 500n);
    assert.equal(await f.dec(large.amount, owner), 501n);
    assert.equal(await f.dec(small.held, owner), 0n);
    assert.equal(await f.dec(large.held, owner), 501n);
  });

  void it('hold: release fails before the time; after it anyone can release and the vendor is paid, once', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setHold(500n);
    await f.pay(100n);
    await f.pay(800n);
    const s = { account: stranger.account };
    await assert.rejects(f.budget.write.release([1n, 1n], s), /TooEarly/);
    await assert.rejects(f.budget.write.release([1n, 1n], { account: owner.account }), /TooEarly/);
    await assert.rejects(f.budget.write.releaseMany([1n, [0n, 1n]], { account: agent.account }), /TooEarly/);
    assert.equal(await f.tokenBalance(vendor), 100n);
    const { releaseAt } = await f.payment(1n);
    await networkHelpers.time.setNextBlockTimestamp(releaseAt - 1n);
    await assert.rejects(f.budget.write.release([1n, 1n], s), /TooEarly/);
    await networkHelpers.time.setNextBlockTimestamp(releaseAt); // the first second in which it may go out
    const tx = await f.budget.write.release([1n, 1n], s);
    assert.equal(await f.tokenBalance(vendor), 900n);
    assert.equal((await f.payment(1n)).status, RELEASED);
    assert.deepEqual(
      (await f.events(tx)).map((e) => [e.eventName, e.args]),
      [['Released', { id: 1n, index: 1n }]],
    );
    await assert.rejects(f.budget.write.release([1n, 1n], s), /NotPending/);
    await assert.rejects(f.budget.write.veto([1n, 1n], { account: owner.account }), /NotPending/); // too late to veto
    await f.budget.write.release([1n, 0n], s); // nothing was held on the small one: releasing it moves 0
    assert.equal(await f.tokenBalance(vendor), 900n);
    assert.deepEqual(await f.totals(), { balance: 9_100n, spent: 900n }); // fully paid: the totals keep their values
    await assert.rejects(f.budget.write.release([1n, 2n], s)); // no such payment
  });

  // Known limit (docs/PRIVACY.md): a veto is public and the agent reads the balance, so it learns this one was held.
  void it('hold: the owner vetoes a pending payment: the money is back in the budget and can never be released', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await f.setHold(500n);
    await f.pay(800n);
    assert.deepEqual(await f.totals(), { balance: 200n, spent: 800n });
    for (const who of [agent, auditor, vendor, stranger]) {
      await assert.rejects(f.budget.write.veto([1n, 0n], { account: who.account }), /NotOwner/);
    }
    const o = { account: owner.account };
    await f.budget.write.setPaused([1n, true], o); // the emergency stop does not get in the way of a veto
    const tx = await f.budget.write.veto([1n, 0n], o);
    assert.deepEqual(
      (await f.events(tx)).map((e) => [e.eventName, e.args]),
      [['Vetoed', { id: 1n, index: 0n }]],
    );
    assert.deepEqual(await f.totals(), { balance: 1_000n, spent: 0n });
    assert.deepEqual(await f.totals(agent), { balance: 1_000n, spent: 0n });
    assert.equal((await f.payment(0n)).status, VETOED);
    await f.budget.write.setPaused([1n, false], o);
    await networkHelpers.time.increase(HOUR);
    await assert.rejects(f.budget.write.release([1n, 0n], o), /NotPending/);
    await assert.rejects(f.budget.write.releaseMany([1n, [0n]], o), /NotPending/);
    await assert.rejects(f.budget.write.veto([1n, 0n], o), /NotPending/);
    assert.equal(await f.tokenBalance(vendor), 0n);
    await f.reclaim(1_000n); // the vetoed money really is the owner's again
    assert.equal(await f.tokenBalance(owner), 1_000n);
  });

  void it('hold: a paused account releases nothing; after the hold time the owner can still veto what nobody released', async function () {
    const f = await deploy();
    await f.fund(2_000n);
    await f.setHold(500n);
    await f.pay(800n);
    await f.pay(700n);
    await networkHelpers.time.increase(HOUR);
    const o = { account: owner.account };
    await f.budget.write.setPaused([1n, true], o);
    await assert.rejects(f.budget.write.release([1n, 0n], { account: vendor.account }), /AccountPaused/);
    await assert.rejects(f.budget.write.releaseMany([1n, [0n, 1n]], { account: agent.account }), /AccountPaused/);
    await f.budget.write.veto([1n, 0n], o);
    await f.budget.write.setPaused([1n, false], o);
    await f.budget.write.release([1n, 1n], { account: vendor.account });
    assert.equal(await f.tokenBalance(vendor), 700n);
    assert.deepEqual(await f.totals(), { balance: 1_300n, spent: 700n });
  });

  void it('hold: a held payment counts against the period cap at once, and a veto does not give that allowance back', async function () {
    const f = await deploy();
    await f.fund(5_000n);
    await nextPeriod();
    await f.setPeriodCap(1_000n);
    await f.setHold(500n);
    await f.pay(800n);
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 800n);
    await f.budget.write.veto([1n, 0n], { account: owner.account });
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 800n);
    assert.deepEqual(await f.totals(), { balance: 5_000n, spent: 0n });
    await f.pay(300n); // 800 + 300 > 1000 although the 800 went back to the budget
    assert.equal(await f.paymentAmount(1n), 0n);
    await f.pay(200n);
    assert.equal(await f.tokenBalance(vendor), 200n);
  });

  void it('without a hold policy nothing is held: such a payment can be neither released nor vetoed', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    await f.pay(100n);
    const p = await f.payment(0n);
    assert.deepEqual([p.held, p.releaseAt, p.status], [ZERO_HANDLE, 0n, NONE]);
    assert.equal(await f.tokenBalance(vendor), 100n);
    await assert.rejects(f.budget.write.release([1n, 0n], { account: owner.account }), /NotPending/);
    await assert.rejects(f.budget.write.veto([1n, 0n], { account: owner.account }), /NotPending/);
  });

  // The hold time is the owner's veto window: with 0 the agent could release its own large payment in the next
  // transaction, and the chain would still show a hold policy.
  void it('hold: a hold time of 0 seconds is refused; nothing is set', async function () {
    const f = await deploy();
    await assert.rejects(f.setHold(500n, 0), /BadPeriod/);
    const unset = await f.policy();
    assert.deepEqual([unset.holdThreshold, unset.holdSeconds], [ZERO_HANDLE, 0]);
    await f.setHold(500n, 1);
    assert.equal((await f.policy()).holdSeconds, 1);
  });

  void it('hold: over the per-payment cap or over the balance is refused outright, not held', async function () {
    const f = await deploy();
    await f.fund(2_000n);
    await f.setCap(1_000n);
    await f.setHold(500n);
    await f.pay(1_001n); // over the cap: hard stop
    await f.pay(700n); // within the cap, above the threshold: held
    await f.pay(1_000n); // held
    await f.pay(400n); // under the threshold but only 300 left: refused
    const got = [];
    for (const i of [0n, 1n, 2n, 3n]) {
      const p = await f.payment(i);
      got.push([await f.dec(p.amount, owner), await f.dec(p.held, owner)]);
    }
    assert.deepEqual(got, [
      [0n, 0n],
      [700n, 700n],
      [1_000n, 1_000n],
      [0n, 0n],
    ]);
    assert.equal(await f.tokenBalance(vendor), 0n);
    assert.deepEqual(await f.totals(), { balance: 300n, spent: 1_700n });
  });

  void it('hold: only the owner sets and reads the threshold and the held amounts; the agent sees only the accepted total', async function () {
    const f = await deploy();
    await assert.rejects(f.setHold(1n, HOUR, agent), /NotOwner/);
    await f.fund(10_000n);
    await f.setHold(500n);
    const txs = [await f.pay(100n), await f.pay(800n)];
    const { holdThreshold, holdSeconds } = await f.policy();
    assert.equal(holdSeconds, HOUR);
    assert.equal(await f.dec(holdThreshold, owner), 500n);
    const others = [agent, auditor, vendor, stranger];
    for (const who of others) await assert.rejects(f.dec(holdThreshold, who), DENIED);
    const asked = [100n, 800n];
    for (const i of [0, 1]) {
      const p = await f.payment(BigInt(i));
      assert.equal(await f.dec(p.amount, agent), asked[i]); // same answer whether it was paid at once or held
      assert.equal(await f.dec(p.held, owner), i === 0 ? 0n : 800n);
      const instant = await f.moved(txs[i]); // what the token moved at once: the vendor's receipt
      assert.equal(await f.dec(instant, vendor, f.cusdc.address), i === 0 ? 100n : 0n);
      for (const who of others) {
        await assert.rejects(f.dec(p.held, who), DENIED);
        await assert.rejects(f.dec(p.held, who, f.cusdc.address), DENIED);
      }
      for (const who of [agent, auditor, stranger]) {
        await assert.rejects(f.dec(instant, who), DENIED);
        await assert.rejects(f.dec(instant, who, f.cusdc.address), DENIED);
      }
      for (const who of [auditor, vendor, stranger]) await assert.rejects(f.dec(p.amount, who), DENIED);
      for (const handle of [p.held, holdThreshold]) {
        await assert.rejects(
          f.budget.write.pay([1n, vendor.account.address, handle, '0x', MEMO], { account: agent.account }),
          /SenderNotAllowedToUseHandle/,
        );
      }
    }
    // Sharing a payment with the auditor opens its accepted total, not how much of it was held.
    await f.budget.write.shareWithAuditor([1n, [0n, 1n]], { account: owner.account });
    assert.equal(await f.paymentAmount(1n, auditor), 800n);
    await assert.rejects(f.dec((await f.payment(1n)).held, auditor), DENIED);
  });

  for (const window of [0, DAY])
    void it(`hold: a small (paid at once), a large (held), a refused and a locked-out payment look the same on chain, and so do their releases (window ${String(window)})`, async function () {
      const f = await deploy();
      await f.fund(0x2000n);
      await nextPeriod();
      await f.setHold(0x0300n, HOUR, owner, window);
      await f.setRefusals(1n);
      await f.pay(1n); // warm-up: the first receipt initialises the vendor's token balance
      const pays = [
        ['small', await f.pay(0x0111n)],
        ['large', await f.pay(0x0311n)],
        ['small again', await f.pay(0x0111n)],
        ['over balance', await f.pay(0x7f11n)],
        ['locked out', await f.pay(0x0111n)],
      ] as const;
      await networkHelpers.time.increase(HOUR);
      const s = { account: stranger.account };
      const releases = [
        ['release small', await f.budget.write.release([1n, 1n], s)],
        ['release large', await f.budget.write.release([1n, 2n], s)],
        ['release refused', await f.budget.write.release([1n, 4n], s)],
      ] as const;
      const ours = [f.budget.address, f.cusdc.address];
      for (const group of [pays, releases]) {
        const rows: { hcu: string; shape: string }[] = [];
        for (const [name, hash] of group) {
          const receipt = await pc.getTransactionReceipt({ hash });
          assert.equal(receipt.status, 'success');
          const h = await fhevm.computeTransactionHCU(hash);
          const hcu = `${String(h.globalHCU)}/${String(h.maxHCUDepth)}`;
          const shape = receipt.logs
            .filter((l) => ours.includes(l.address))
            .map((l) => `${l.topics[0]?.slice(0, 10) ?? ''}/${String(l.topics.length)}/${String(l.data.length)}`)
            .join(',');
          console.log(`hold side channel ${name}: HCU ${hcu}, gas ${String(receipt.gasUsed)}`);
          rows.push({ hcu, shape });
        }
        for (const r of rows) assert.deepEqual(r, rows[0]);
      }
      assert.equal(await f.tokenBalance(vendor), 1n + 0x0111n + 0x0311n + 0x0111n); // control: the three cases differed
      for (const i of [1n, 2n, 3n, 4n, 5n]) assert.equal((await f.payment(i)).releaseAt > 0n, true);
    });

  void it('hold window: a large amount split into small payments is held from the point where the sum passes the threshold', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await nextPeriod();
    await f.setHold(500n, HOUR, owner, DAY);
    for (const amount of [300n, 150n, 100n, 50n, 1n]) await f.pay(amount);
    const held = async (i: bigint) => f.dec((await f.payment(i)).held, owner);
    // 300 and 150 fit, 100 would make 550, 50 makes exactly 500, and then nothing is left for the day.
    assert.deepEqual(
      [await held(0n), await held(1n), await held(2n), await held(3n), await held(4n)],
      [0n, 0n, 100n, 0n, 1n],
    );
    assert.equal(await f.tokenBalance(vendor), 500n);

    await nextPeriod();
    await f.pay(500n);
    assert.equal(await f.tokenBalance(vendor), 1_000n);
    await f.pay(1n);
    assert.equal(await held(6n), 1n);
  });

  void it('hold window: what is refused, held or vetoed uses nothing of the allowance; a new policy starts the count again', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setCap(1_000n);
    await nextPeriod();
    await f.setHold(500n, HOUR, owner, DAY);
    await f.pay(1_001n); // refused
    await f.pay(900n); // held
    await f.budget.write.veto([1n, 1n], { account: owner.account });
    await f.pay(500n);
    assert.equal(await f.tokenBalance(vendor), 500n);
    await f.setHold(200n, HOUR, owner, DAY);
    await f.pay(200n);
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), 700n);
  });

  void it('hold window: only the owner reads how much went out without waiting', async function () {
    const f = await deploy();
    await f.fund(1_000n);
    assert.deepEqual(await f.budget.read.holdWindow([1n]), [ZERO_HANDLE, 0, 0n]);
    await nextPeriod();
    await f.setHold(500n, HOUR, owner, DAY);
    await f.pay(300n);
    const [passed, window, index] = await f.budget.read.holdWindow([1n]);
    assert.equal(window, DAY);
    assert.equal(index, (await pc.getBlock()).timestamp / BigInt(DAY));
    assert.equal(await f.dec(passed, owner), 300n);
    for (const who of [agent, auditor, vendor, stranger]) await assert.rejects(f.dec(passed, who));
    // A new policy: the old number is still there, but it belongs to no window.
    await f.setHold(200n, HOUR, owner, DAY);
    assert.equal((await f.budget.read.holdWindow([1n]))[2], 2n ** 64n - 1n);
  });

  void it('known limit: around the start of a window twice the threshold can go out without waiting', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await nextPeriod();
    await f.setHold(500n, HOUR, owner, DAY);
    const now = await networkHelpers.time.latest();
    const next = (Math.floor(now / DAY) + 1) * DAY;
    // The payments themselves, at the last second of one day and the first of the next.
    await networkHelpers.time.setNextBlockTimestamp(next - 1);
    await f.pay(500n);
    await networkHelpers.time.setNextBlockTimestamp(next);
    await f.pay(500n);
    assert.equal(await f.tokenBalance(vendor), 1_000n);
    await f.pay(1n);
    assert.equal(await f.tokenBalance(vendor), 1_000n);
  });

  void it('known limit: all vendors share the allowance of a window, so one can work out what another was paid at once', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.budget.write.setVendor([1n, stranger.account.address, true], { account: owner.account });
    await nextPeriod();
    await f.setHold(500n, HOUR, owner, DAY);
    await f.pay(300n, { to: stranger });
    await f.pay(201n);
    assert.equal(await f.tokenBalance(vendor), 0n);
    await f.pay(200n);
    assert.equal(await f.tokenBalance(vendor), 200n); // 200 of 500 were left: the other one got 300
  });

  // Why the threshold has to be a secret, and not just a rule.
  void it('measure: a thief who can read the threshold never sets it off; one who has to guess sets it off on the first day', async function () {
    const DAILY = 500n;
    const steal = async (guess: (payment: number) => bigint, days: number, perDay: number) => {
      const f = await deploy();
      await f.fund(100_000n);
      await nextPeriod();
      await f.setHold(DAILY, HOUR, owner, DAY);
      let n = 0;
      for (let day = 0; day < days; day++) {
        for (let i = 0; i < perDay; i++) {
          await f.pay(guess(n));
          const held = await f.dec((await f.payment(BigInt(n))).held, owner);
          n++;
          if (held > 0n) return { stolen: await f.tokenBalance(vendor), alarm: n, day: day + 1 };
        }
        await nextPeriod();
      }
      return { stolen: await f.tokenBalance(vendor), alarm: 0, day: days };
    };
    // Same key, same limits. The first thief reads 500 on a chain where rules are public and takes 250 twice a day.
    const reads = await steal(() => DAILY / 2n, 5, 2);
    // The second one doubles its amount each time: the fastest way up without a hint.
    const guesses = await steal((i) => 2n ** BigInt(i), 5, 20);
    console.log(
      `thief who reads the threshold: ${String(reads.stolen)} in ${String(reads.day)} days, nothing held; ` +
        `thief who guesses: ${String(guesses.stolen)}, held at payment ${String(guesses.alarm)} on day ${String(guesses.day)}`,
    );
    assert.deepEqual(reads, { stolen: 2_500n, alarm: 0, day: 5 });
    assert.deepEqual(guesses, { stolen: 255n, alarm: 9, day: 1 });
  });

  void it('releaseMany: the agent program releases every due payment in one transaction, up to the batch limit', async function () {
    const f = await deploy();
    const max = Number(await f.budget.read.MAX_RELEASE_BATCH());
    await f.fund(100_000n);
    await f.setHold(500n);
    let total = 0n;
    for (let i = 0; i <= max; i++) {
      const value = i % 2 ? 600n : 100n; // max + 1 payments, every other one held
      await f.pay(value);
      if (i < max || value <= 500n) total += value;
    }
    await networkHelpers.time.increase(HOUR);
    const all = Array.from({ length: max + 1 }, (_, i) => BigInt(i));
    const a = { account: agent.account };
    await assert.rejects(f.budget.write.releaseMany([1n, all], a), /TooMany/);
    const tx = await f.budget.write.releaseMany([1n, all.slice(0, max)], a);
    assert.equal(await f.tokenBalance(vendor), total);
    for (const i of all) assert.equal((await f.payment(i)).status, i < BigInt(max) ? RELEASED : PENDING);
    const h = await fhevm.computeTransactionHCU(tx);
    const receipt = await pc.getTransactionReceipt({ hash: tx });
    const gas = receipt.gasUsed;
    // The agent is granted the balance and spent total after the batch only, not the steps in between.
    const { ACLAddress } = await fhevm.getCoprocessorConfig(f.budget.address);
    const toAgent = receipt.logs.filter(
      (l) =>
        l.address.toLowerCase() === ACLAddress.toLowerCase() &&
        l.topics[2]?.endsWith(agent.account.address.slice(2).toLowerCase()),
    );
    const now = await f.handles();
    assert.deepEqual(toAgent.map((l) => l.data.slice(0, 66)).sort(), [now.balance, now.spent].sort());
    console.log(
      `HCU releaseMany(${String(max)}): total ${String(h.globalHCU)}, depth ${String(h.maxHCUDepth)}, gas ${String(gas)}`,
    );
    assert.ok(h.globalHCU < 20_000_000 && h.maxHCUDepth < 5_000_000);
    // All or nothing: one index that is not pending fails the whole batch.
    await assert.rejects(f.budget.write.releaseMany([1n, [BigInt(max), 0n]], a), /NotPending/);
    assert.equal((await f.payment(BigInt(max))).status, PENDING);
  });

  // Known limit (docs/PRIVACY.md): the agent cannot decrypt the threshold or the held amount, but the vendor knows
  // whether it was paid at once. Unlike the per-payment cap, no probe is free: each one is paid or locked.
  void it('known limit: an agent told by the vendor whether it was paid at once finds the threshold by probing; no probe is free', async function () {
    const f = await deploy();
    await f.fund(100_000n);
    await f.setHold(500n);
    await f.pay(1n); // warm-up: the first receipt initialises the vendor's token balance
    let lo = 0n;
    let hi = 1_023n;
    let committed = 1n;
    let n = 0;
    while (lo < hi) {
      const mid = (lo + hi + 1n) / 2n;
      const before = await f.tokenBalance(vendor);
      await f.pay(mid);
      if ((await f.tokenBalance(vendor)) === before) hi = mid - 1n;
      else lo = mid;
      committed += mid;
      n++;
    }
    console.log(`threshold probe: found ${String(lo)} in ${String(n)} payments; committed ${String(committed)}`);
    assert.equal(lo, 500n);
    assert.equal((await f.totals()).balance, 100_000n - committed);
  });

  // Known limit (docs/PRIVACY.md): the ACL lets any account that may use a handle pass it on, to one account or to all.
  void it('known limit: whoever can decrypt a value can re-grant it or make it public directly at the Zama ACL contract; a stranger cannot', async function () {
    const f = await deploy();
    const { ACLAddress: address } = await fhevm.getCoprocessorConfig(f.budget.address);
    const abi = parseAbi([
      'function allow(bytes32 handle, address account)',
      'function allowForDecryption(bytes32[] handlesList)',
      'error SenderNotAllowed(address sender)',
    ]);
    const allow = (from: Wallet, handle: Addr, to: Wallet) =>
      from.writeContract({ address, abi, functionName: 'allow', args: [handle, to.account.address] });
    const publish = (from: Wallet, handle: Addr) =>
      from.writeContract({ address, abi, functionName: 'allowForDecryption', args: [[handle]] });
    const isPublic = (handle: Addr) =>
      fhevm.helpers.decryptPublicUint64({ euint64: handle }).then(
        (v) => v,
        () => 'not public',
      );
    await f.fund(1_000n);
    await f.pay(300n);
    const h = await f.handles();
    for (const who of [stranger, auditor, vendor]) {
      await assert.rejects(allow(who, h.balance, stranger), /SenderNotAllowed/);
      await assert.rejects(publish(who, h.balance), /SenderNotAllowed/);
    }
    await assert.rejects(f.dec(h.balance, stranger), DENIED);
    assert.equal(await isPublic(h.spent), 'not public');

    await allow(agent, h.balance, stranger); // the agent hands the balance to an outsider
    assert.equal(await f.dec(h.balance, stranger), 700n);
    await publish(agent, h.spent); // and makes the spent total readable by everyone
    assert.equal(await isPublic(h.spent), 300n);

    await f.budget.write.shareTotals([1n], { account: owner.account });
    const [, snapSpent] = await f.budget.read.sharedTotals([1n]);
    await allow(auditor, snapSpent, vendor); // the auditor passes on the snapshot it was given
    assert.equal(await f.dec(snapSpent, vendor), 300n);

    // The grant sticks to that ciphertext, not to the account: the next payment makes new ones.
    await f.pay(1n);
    await assert.rejects(f.dec((await f.handles()).balance, stranger), DENIED);
    assert.equal(await isPublic((await f.handles()).spent), 'not public');
  });

  // ───────────────────────────── limits of the hold, pinned as tests

  // Known limit (docs/PRIVACY.md): anyone may release, so a single release or veto that lands first fails the batch.
  void it('known limit: releaseMany fails as a whole when someone releases or vetoes one of its payments first', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setHold(500n);
    for (let i = 0; i < 4; i++) await f.pay(600n);
    await networkHelpers.time.increase(HOUR);
    const a = { account: agent.account };
    await f.budget.write.release([1n, 3n], { account: vendor.account }); // the vendor collects its own, first
    await assert.rejects(f.budget.write.releaseMany([1n, [0n, 1n, 2n, 3n]], a), /NotPending/);
    assert.equal(await f.tokenBalance(vendor), 600n); // nothing else was released
    await f.budget.write.veto([1n, 2n], { account: owner.account }); // a veto landing first does the same
    await assert.rejects(f.budget.write.releaseMany([1n, [0n, 1n, 2n]], a), /NotPending/);
    await f.budget.write.releaseMany([1n, [0n, 1n]], a); // read the statuses again, send again
    assert.equal(await f.tokenBalance(vendor), 1_800n);
  });

  // A release books what the token really moved. With a token whose issuer can freeze part of our pool, nothing may
  // arrive: the payment is still marked Released (the contract cannot see the encrypted outcome), but the money goes
  // back to the budget instead of belonging to no account.
  void it('a release that a freezable token refuses gives the money back to the budget', async function () {
    const f = await deploy('MockCUSDCFreezable');
    const token = await viem.getContractAt('MockCUSDCFreezable', f.cusdc.address);
    await f.fund(1_000n);
    await f.setHold(500n);
    await f.pay(800n); // held
    await token.write.freeze([f.budget.address, 900n]); // the issuer freezes most of the pool: 100 can move
    await networkHelpers.time.increase(HOUR);
    await f.budget.write.release([1n, 0n], { account: vendor.account });
    assert.equal((await f.payment(0n)).status, RELEASED);
    assert.equal(await f.tokenBalance(vendor), 0n);
    assert.equal(await f.paymentAmount(0n), 800n); // known limit: the record does not say that nothing arrived
    assert.deepEqual(await f.totals(), { balance: 1_000n, spent: 0n }); // all 800 came back, exactly once
    const o = { account: owner.account };
    await assert.rejects(f.budget.write.veto([1n, 0n], o), /NotPending/);
    await assert.rejects(f.budget.write.release([1n, 0n], o), /NotPending/);
    assert.deepEqual(await f.totals(), { balance: 1_000n, spent: 0n });
    await token.write.freeze([f.budget.address, 0n]); // unfrozen again
    await f.reclaim(1_000n);
    assert.equal(await f.tokenBalance(owner), 1_000n); // real tokens, not just a number in our books
    assert.deepEqual(await f.totals(), { balance: 0n, spent: 0n });
    // Control: a payment made under the same freeze books what really moved, which is nothing.
    await f.fund(300n);
    await token.write.freeze([f.budget.address, 300n]);
    await f.pay(250n);
    assert.equal(await f.paymentAmount(1n), 0n);
    assert.deepEqual(await f.totals(), { balance: 300n, spent: 0n });
  });

  void it('a release that the token moves only in part gives the rest back, also in a batch; the pool covers every account', async function () {
    const f = await deploy('MockCUSDCShort');
    const token = await viem.getContractAt('MockCUSDCShort', f.cusdc.address);
    const o = { account: owner.account };
    await f.budget.write.openAccount([agent.account.address, auditor.account.address], o); // shares the pool
    await f.fund(5_000n);
    await f.fund(1_000n, 2n);
    await nextPeriod();
    await f.setPeriodCap(4_000n);
    await f.setHold(500n);
    for (const value of [800n, 100n, 900n, 600n]) await f.pay(value); // the second one is paid at once
    assert.deepEqual(await f.totals(), { balance: 2_600n, spent: 2_400n });
    await token.write.setCeiling([250n]);
    await networkHelpers.time.increase(HOUR);
    await f.budget.write.release([1n, 0n], { account: stranger.account });
    assert.equal(await f.tokenBalance(vendor), 350n); // 100 at once + 250 of the 800
    assert.deepEqual(await f.totals(), { balance: 3_150n, spent: 1_850n });
    await f.budget.write.releaseMany([1n, [1n, 2n, 3n]], { account: agent.account });
    assert.equal(await f.tokenBalance(vendor), 850n); // + 0 + 250 + 250
    assert.deepEqual(await f.totals(), { balance: 4_150n, spent: 850n }); // spent = what the vendor really has
    assert.deepEqual(await f.totals(agent), { balance: 4_150n, spent: 850n });
    assert.equal(await f.dec((await f.policy()).periodSpent, owner), 2_400n); // like a veto: not given back
    await token.write.setCeiling([2n ** 64n - 1n]);
    await f.reclaim(4_150n);
    await f.reclaim(1_000n, owner, 2n); // the other account is still whole
    assert.equal(await f.tokenBalance(owner), 5_150n);
  });

  // Known limit: when the token refuses a release, the balance goes up by the held part, so the agent learns that
  // this payment was held and how much it was, as with a veto, but here anyone can trigger it. With such a token the
  // agent already knows on which side of the threshold a payment is from its own payment record, before any release.
  void it('known limit: a refused release shows the current agent the held amount; the auditor needs a snapshot on each side; the vendor and strangers learn nothing', async function () {
    const f = await deploy('MockCUSDCFreezable');
    const token = await viem.getContractAt('MockCUSDCFreezable', f.cusdc.address);
    await f.fund(2_000n);
    await f.setHold(500n);
    await token.write.freeze([f.budget.address, 2_000n]);
    await f.pay(300n);
    await f.pay(800n);
    assert.equal(await f.paymentAmount(0n, agent), 0n); // under the threshold: sent at once, refused by the token
    assert.equal(await f.paymentAmount(1n, agent), 800n); // over it: held, so the token was not asked yet
    await f.budget.write.setAgent([1n, agent2.account.address], { account: owner.account });
    await assert.rejects(f.paymentAmount(1n, agent2), DENIED);
    await networkHelpers.time.increase(HOUR);
    const read = async (index: bigint) => {
      const before = (await f.totals(agent2)).balance;
      const tx = await f.budget.write.release([1n, index], { account: stranger.account });
      const h = await f.handles();
      for (const handle of [h.balance, h.spent]) {
        for (const who of [agent, vendor, auditor, stranger]) await assert.rejects(f.dec(handle, who), DENIED);
      }
      assert.equal(await f.dec(await f.moved(tx), vendor, f.cusdc.address), 0n); // the vendor sees 0 either way
      return (await f.totals(agent2)).balance - before;
    };
    assert.equal(await read(0n), 0n);
    const snapshot = async () => {
      await f.budget.write.shareTotals([1n], { account: owner.account });
      return (await f.totals(auditor)).balance;
    };
    const before = await snapshot();
    assert.equal(await read(1n), 800n);
    assert.equal((await snapshot()) - before, 800n);
  });

  // Without the guard the veto runs before pay has booked the payment: spent goes below 0 and wraps to the maximum.
  void it('the token cannot call the owner’s veto back into a running pay, release, releaseMany or reclaim, nor a funding into a reclaim', async function () {
    const f = await deploy('MockCUSDCReentrant');
    const token = await viem.getContractAt('MockCUSDCReentrant', f.cusdc.address);
    const abi = f.budget.abi;
    const run = (to: Addr, data: Addr) => token.write.exec([to, data]);
    const args = async (contract: Addr, value: bigint) => {
      const e = await f.enc(contract, token.address, value);
      return [e.externalEuint64, e.inputProof] as const;
    };
    // Account 2 belongs to the token itself.
    const roles = [agent.account.address, auditor.account.address] as const;
    await run(f.budget.address, encodeFunctionData({ abi, functionName: 'openAccount', args: roles }));
    const listed = [2n, vendor.account.address, true] as const;
    await run(f.budget.address, encodeFunctionData({ abi, functionName: 'setVendor', args: listed }));
    await f.usdc.write.mint([owner.account.address, 1_000n]);
    await f.usdc.write.approve([token.address, 1_000n], { account: owner.account });
    await token.write.wrap([token.address, 1_000n], { account: owner.account });
    const [amount, proof] = await args(token.address, 1_000n);
    const data = encodeAbiParameters([{ type: 'uint256' }], [2n]);
    await run(
      token.address,
      encodeFunctionData({
        abi: f.cusdc.abi,
        functionName: 'confidentialTransferAndCall',
        args: [f.budget.address, amount, proof, data],
      }),
    );
    const policyArgs = [2n, ...(await args(f.budget.address, 100n)), HOUR, 0] as const;
    await run(f.budget.address, encodeFunctionData({ abi, functionName: 'setHoldPolicy', args: policyArgs }));

    const guard = toFunctionSelector('ReentrancyGuardReentrantCall()');
    const veto = encodeFunctionData({ abi, functionName: 'veto', args: [2n, 0n] });
    const books = async () => {
      const h = await f.handles(2n);
      return { balance: await f.dec(h.balance, agent), spent: await f.dec(h.spent, agent) };
    };
    await token.write.setCallback([veto]);
    await f.pay(400n, { id: 2n }); // held
    assert.deepEqual(await books(), { balance: 600n, spent: 400n });
    assert.deepEqual([await token.read.entered(), await token.read.lastError()], [false, guard]);
    await token.write.setCallback(['0x']);
    await f.pay(300n, { id: 2n }); // index 1, held
    await f.pay(200n, { id: 2n }); // index 2, held: still pending while the others are released
    await networkHelpers.time.increase(HOUR);
    const reclaim = async () => {
      const reclaimArgs = [2n, ...(await args(f.budget.address, 10n))] as const;
      return run(f.budget.address, encodeFunctionData({ abi, functionName: 'reclaim', args: reclaimArgs }));
    };
    const veto2 = encodeFunctionData({ abi, functionName: 'veto', args: [2n, 2n] });
    // An amount that both contracts may use: nothing but the guard refuses this funding.
    const pool = await f.cusdc.read.confidentialBalanceOf([f.budget.address]);
    const fundArgs = [token.address, token.address, pool, data] as const;
    const funding = encodeFunctionData({ abi, functionName: 'onConfidentialTransferReceived', args: fundArgs });
    for (const [name, callback, go] of [
      ['veto in release', veto2, () => f.budget.write.release([2n, 0n])],
      ['veto in releaseMany', veto2, () => f.budget.write.releaseMany([2n, [1n]])],
      ['veto in reclaim', veto2, reclaim],
      ['funding in reclaim', funding, reclaim],
    ] as const) {
      await token.write.setCallback([callback]);
      await go();
      assert.deepEqual([await token.read.entered(), await token.read.lastError()], [false, guard], name);
    }
    assert.equal((await f.payment(2n, 2n)).status, PENDING);
    assert.deepEqual(await books(), { balance: 80n, spent: 900n });
    await token.write.setCallback(['0x']);
    await run(f.budget.address, veto2); // control
    assert.deepEqual(await books(), { balance: 280n, spent: 700n });
  });

  // A token that turned hostile, and an account of its accomplice (the stranger) next to the victim's account 1.
  async function deployLying() {
    const f = await deploy('MockCUSDCLying');
    const token = await viem.getContractAt('MockCUSDCLying', f.cusdc.address);
    const s = { account: stranger.account };
    const me = stranger.account.address;
    await f.fund(5_000n);
    await f.budget.write.openAccount([me, me], s);
    await f.budget.write.setVendor([2n, me, true], s);
    const e = await f.enc(f.budget.address, me, 0n);
    await f.budget.write.setHoldPolicy([2n, e.externalEuint64, e.inputProof, HOUR, 0], s);
    await f.mint(stranger, 1_000n);
    await f.send(stranger, 1_000n, 2n);
    await f.pay(100n, { id: 2n, from: stranger, to: stranger }); // held
    const ways = {
      fund: () => token.write.fakeFunding([f.budget.address, me, 2n]),
      pay: () => f.pay(100n, { id: 2n, from: stranger, to: stranger }),
      release: () => f.budget.write.release([2n, 0n], s),
      releaseMany: () => f.budget.write.releaseMany([2n, [0n]], s),
      reclaim: () => f.reclaim(100n, stranger, 2n),
    };
    return { ...f, token, ways };
  }

  // Without the check the accomplice reads the number in its own balance or payment record.
  void it('a token cannot pass off another account’s number as money that moved: funding, pay, release and reclaim all fail', async function () {
    const f = await deployLying();
    await f.setCap(700n);
    await f.setPeriodCap(1_900n);
    await f.setHold(450n);
    await f.pay(600n); // held
    const [totals, limits, victim] = [await f.handles(), await f.policy(), await f.payment(0n)];
    const { periodCap, periodSpent, holdThreshold } = limits;
    const { amount, held } = victim;
    await networkHelpers.time.increase(HOUR);
    const before = await f.handles(2n);
    for (const [name, handle] of Object.entries({ ...totals, periodCap, periodSpent, holdThreshold, amount, held })) {
      await f.token.write.claim([handle]);
      for (const [way, go] of Object.entries(f.ways)) {
        await assert.rejects(go(), err('NotTokenHandle'), `${name} through ${way}`);
      }
    }
    assert.deepEqual(await f.handles(2n), before);
    assert.equal(await f.budget.read.paymentCount([2n]), 1n);
    assert.equal((await f.payment(0n, 2n)).status, PENDING); // so its owner can still veto it
    await f.token.write.claim([ZERO_HANDLE]); // control: the same calls work once the token tells the truth
    for (const go of [f.ways.pay, f.ways.release, f.ways.reclaim]) await go();
    assert.deepEqual(await f.totals(stranger, 2n), { balance: 700n, spent: 200n });
  });

  // Known limit: a number the token made up itself passes the check. Whoever controls the token controls the pool.
  void it('known limit: a token that reports made-up numbers can hand the whole pool to an accomplice', async function () {
    const f = await deployLying();
    await networkHelpers.time.increase(HOUR);
    const balance = async () => (await f.totals(stranger, 2n)).balance;
    assert.equal(await balance(), 900n);
    await f.token.write.claimNumber([1_000n, f.budget.address]);
    await f.ways.fund(); // nothing arrived
    assert.equal(await balance(), 1_900n);
    await f.token.write.claimNumber([2n ** 64n - 1_000n, f.budget.address]); // more than was asked for: the subtraction wraps
    await f.ways.release(); // 100 left the pool
    assert.equal(await balance(), 3_000n);
    await f.ways.reclaim(); // 100 left the pool
    assert.equal(await balance(), 4_000n);
    await f.token.write.claim([ZERO_HANDLE]); // an honest token again
    await f.reclaim(4_000n, stranger, 2n);
    assert.equal(await f.tokenBalance(stranger), 4_200n); // it had put in 1,000
    await f.reclaim(5_000n);
    assert.equal(await f.tokenBalance(owner), 0n); // the victim's books still say 5,000, the pool holds 1,800
  });

  // Known limit (docs/PRIVACY.md): neither a new agent key nor delisting the vendor cancels what is already held.
  // After a stolen key the owner has to pause first and veto payment by payment.
  void it('known limit: replacing the agent and delisting the vendor do not cancel a held payment; pause and veto do', async function () {
    const f = await deploy();
    await f.fund(20_000n);
    await f.setHold(500n);
    await f.pay(9_000n);
    await f.pay(8_000n);
    const o = { account: owner.account };
    await f.budget.write.setAgent([1n, agent2.account.address], o);
    await f.budget.write.setVendor([1n, vendor.account.address, false], o);
    await networkHelpers.time.increase(HOUR);
    await f.budget.write.release([1n, 0n], { account: agent.account }); // the replaced agent, or anyone
    assert.equal(await f.tokenBalance(vendor), 9_000n);
    await f.budget.write.setPaused([1n, true], o); // the order that works: pause, then veto
    await assert.rejects(f.budget.write.release([1n, 1n], { account: agent.account }), /AccountPaused/);
    await f.budget.write.veto([1n, 1n], o);
    await f.budget.write.setPaused([1n, false], o);
    await assert.rejects(f.budget.write.release([1n, 1n], { account: agent.account }), /NotPending/);
    assert.equal(await f.tokenBalance(vendor), 9_000n);
  });

  // Known limit (docs/PRIVACY.md): the vendor cannot decrypt the threshold, but its ordinary receipts bracket it,
  // with no probing and no help from anyone, and it can prove a hold to the public through the token.
  void it('known limit: the vendor brackets the hidden threshold from its own receipts and can publish which payment was held', async function () {
    const f = await deploy();
    await f.fund(100_000n);
    await f.setHold(500n);
    await f.pay(1n); // warm-up
    const asked = [120n, 900n, 480n, 650n, 510n];
    const instants: Addr[] = [];
    for (const a of asked) instants.push((await f.transfers(await f.pay(a)))[0]);
    const atOnce: bigint[] = [];
    for (const h of instants) atOnce.push(await f.dec(h, vendor, f.cusdc.address));
    assert.deepEqual(atOnce, [120n, 0n, 480n, 0n, 0n]);
    // The owner cannot open what the token moved at once (it has the accepted total and the held part instead).
    for (const c of [f.budget.address, f.cusdc.address]) await assert.rejects(f.dec(instants[1], owner, c), DENIED);
    await networkHelpers.time.increase(HOUR);
    const tx = await f.budget.write.releaseMany([1n, [1n, 2n, 3n, 4n, 5n]], { account: agent.account });
    const later: bigint[] = [];
    for (const h of await f.transfers(tx)) later.push(await f.dec(h, vendor, f.cusdc.address));
    assert.deepEqual(later, [0n, 900n, 0n, 650n, 510n]); // after release it knows every held amount exactly
    const lo = atOnce.reduce((a, b) => (b > a ? b : a), 0n);
    const hi = later.filter((x) => x > 0n).reduce((a, b) => (b < a ? b : a));
    console.log(`vendor view: threshold is in [${String(lo)}, ${String(hi)}) after ${String(asked.length)} receipts`);
    assert.deepEqual([lo, hi], [480n, 510n]); // the threshold is 500
    await assert.rejects(f.dec((await f.policy()).holdThreshold, vendor), DENIED); // the ciphertext stays closed

    // The vendor makes "payment 2 moved 0 at once, then 900 at release" publicly decryptable through the token.
    const isPublic = (handle: Addr) =>
      fhevm.helpers.decryptPublicUint64({ euint64: handle }).then(
        (v) => v,
        () => 'not public',
      );
    const released = (await f.transfers(tx))[1];
    assert.equal(await isPublic(instants[1]), 'not public');
    await f.cusdc.write.requestDiscloseEncryptedAmount([instants[1]], { account: vendor.account });
    await f.cusdc.write.requestDiscloseEncryptedAmount([released], { account: vendor.account });
    assert.equal(await isPublic(instants[1]), 0n);
    assert.equal(await isPublic(released), 900n);
  });

  // Known limit (docs/PRIVACY.md). A veto is a public event and changes the balance the agent reads.
  // Vetoed only means "can no longer be released": with a hold policy every payment is Pending, also one that
  // was paid in full at once, and the owner can veto that one too.
  void it('known limit: a veto shows everyone which payment was held, gives the current agent its amount, and can mark a payment that was paid in full as Vetoed', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setHold(500n);
    await f.pay(800n); // index 0: held
    await f.pay(300n); // index 1: paid at once
    assert.equal(await f.tokenBalance(vendor), 300n);
    const o = { account: owner.account };
    // A replacement agent never saw payment 0 and cannot open it...
    await f.budget.write.setAgent([1n, agent2.account.address], o);
    await assert.rejects(f.dec((await f.payment(0n)).amount, agent2), DENIED);
    const before = (await f.totals(agent2)).balance;
    const vetoHeld = await f.budget.write.veto([1n, 0n], o);
    // ...but the veto hands it the exact figure, and the public event says which payment it was.
    assert.equal((await f.totals(agent2)).balance - before, 800n);
    assert.deepEqual(
      (await f.events(vetoHeld)).map((e) => [e.eventName, e.args]),
      [['Vetoed', { id: 1n, index: 0n }]],
    );

    // The owner can also veto payment 1, which was paid in full: nothing comes back, the status says Vetoed.
    await f.budget.write.shareWithAuditor([1n, [1n]], o);
    const totals = await f.totals();
    const vetoPaid = await f.budget.write.veto([1n, 1n], o);
    assert.equal((await f.payment(1n)).status, VETOED);
    assert.equal(await f.tokenBalance(vendor), 300n); // the vendor kept the money
    assert.deepEqual(await f.totals(), totals); // nothing returned to the budget
    // The auditor reads 300 on a payment whose public status is Vetoed, and cannot open the held part (0) that
    // would tell it the 300 was in fact paid. The totals snapshot is what tells it: spent still includes the 300.
    assert.equal(await f.paymentAmount(1n, auditor), 300n);
    await assert.rejects(f.dec((await f.payment(1n)).held, auditor), DENIED);
    await f.budget.write.shareTotals([1n], o);
    assert.equal(await f.dec((await f.budget.read.sharedTotals([1n]))[1], auditor), 300n);
    // To an outsider the two vetoes cost the same.
    const [h1, h2] = [await fhevm.computeTransactionHCU(vetoHeld), await fhevm.computeTransactionHCU(vetoPaid)];
    assert.deepEqual([h1.globalHCU, h1.maxHCUDepth], [h2.globalHCU, h2.maxHCUDepth]);
    await networkHelpers.time.increase(HOUR);
    await assert.rejects(f.budget.write.release([1n, 1n], o), /NotPending/);
  });

  // What probing costs at a realistic scale (6 decimals). Figures quoted in docs/PRIVACY.md.
  void it('measure: finding a 250 USDC threshold with the vendor’s help: number of payments and money committed', async function () {
    const f = await deploy();
    const T = 250n * USDC;
    await f.fund(1_000_000n * USDC);
    await f.setHold(T);
    await f.pay(1n); // warm-up
    let lo = 0n;
    let hi = 2n ** 30n - 1n; // the agent only knows "somewhere under about 1,074 USDC"
    let paidOut = 0n;
    let held = 0n;
    let n = 0;
    let coarse = '';
    while (lo < hi) {
      const mid = (lo + hi + 1n) / 2n;
      const before = await f.tokenBalance(vendor);
      await f.pay(mid);
      if ((await f.tokenBalance(vendor)) === before) {
        hi = mid - 1n;
        held += mid;
      } else {
        lo = mid;
        paidOut += mid;
      }
      n++;
      if (!coarse && lo > 0n && (hi - lo) * 20n <= lo) {
        coarse = `within 5% after ${String(n)} payments (paid out ${String(paidOut / USDC)} USDC, held ${String(held / USDC)} USDC)`;
      }
    }
    console.log(
      `threshold probe (250 USDC): exact after ${String(n)} payments; paid out for good ${String(paidOut / USDC)} USDC, ` +
        `locked for the hold time ${String(held / USDC)} USDC; ${coarse}`,
    );
    assert.equal(lo, T);
    assert.equal(n, 30);
    assert.ok(paidOut >= T); // no way around it: proving "threshold >= X" takes a real payment of X
    // Without the vendor's word the agent has nothing: every value it can decrypt is the same for both outcomes.
    const [small, large] = [await f.payment(1n), await f.payment(2n)];
    assert.equal(await f.dec(small.amount, agent), 2n ** 29n);
    assert.equal(await f.dec(large.amount, agent), 2n ** 28n);
    assert.deepEqual(
      [small.status, large.status, small.releaseAt > 0n, large.releaseAt > 0n],
      [PENDING, PENDING, true, true],
    );
  });

  void it('measure: the period cap: refused probes are free but give only an upper bound; pinning it exactly spends the whole allowance', async function () {
    const f = await deploy();
    const C = 1_000n * USDC;
    await f.fund(1_000_000n * USDC);
    await nextPeriod();
    await f.setPeriodCap(C);
    await f.pay(123_456_789n); // ordinary spending before the agent turns curious
    let hi = 2n ** 31n - 1n; // upper bound on what is left this period
    let n = 0n;
    let free = 0;
    let freeBeforeFirstHit = 0;
    let spent = 0n;
    while (hi > 0n) {
      const mid = (hi + 1n) / 2n;
      await f.pay(mid);
      const got = await f.paymentAmount(++n, agent);
      if (got === 0n) {
        hi = mid - 1n;
        free++;
        if (spent === 0n) freeBeforeFirstHit++;
      } else {
        hi -= mid;
        spent += mid;
      }
    }
    const periodSpent = await f.dec((await f.policy()).periodSpent, agent);
    console.log(
      `period cap probe (1,000 USDC): cap = ${String(periodSpent)} found in ${String(n)} payments, ${String(free)} of them free ` +
        `(${String(freeBeforeFirstHit)} free ones first: upper bound only); spent on probes ${String(spent)} = the whole rest of the period`,
    );
    assert.equal(periodSpent, C); // the agent now knows the cap exactly, for every later period too
    assert.equal(spent, C - 123_456_789n);
    await assert.rejects(f.dec((await f.policy()).periodCap, agent), DENIED); // the ciphertext stays closed
  });

  // Every permanent grant the ACL logs, per transaction and per party. This is what catches a later "helpful"
  // FHE.allow(instant, agent): one such grant and a single payment tells the agent which side of the threshold
  // it is on. Also: small, held and refused payments match in every log of every contract (ACL, executor, token,
  // AgentBudget), and no handle-shaped word in those logs opens for a party it was not meant for.
  void it('every ACL grant goes to the intended party only (the agent never gets the instant or the held part); small, held and refused payments match in every log; no handle in the logs opens for the wrong party', async function () {
    const f = await deploy();
    const cfg = await fhevm.getCoprocessorConfig(f.budget.address);
    const o = { account: owner.account };
    const aclAbi = parseAbi([
      'event Allowed(address indexed caller, address indexed account, bytes32 handle)',
      'event AllowedForDecryption(address indexed caller, bytes32[] handlesList)',
      'event DelegatedForUserDecryption(address indexed delegator, address indexed delegate, address contractAddress, uint64 delegationCounter, uint64 oldExpirationDate, uint64 newExpirationDate)',
    ]);
    const execAbi = parseAbi([
      'event TrivialEncrypt(address indexed caller, uint256 pt, uint8 toType, bytes32 result)',
    ]);
    const names: Record<string, string> = {
      [f.budget.address.toLowerCase()]: 'budget',
      [f.cusdc.address.toLowerCase()]: 'token',
      [cfg.ACLAddress.toLowerCase()]: 'acl',
      [cfg.CoprocessorAddress.toLowerCase()]: 'executor',
      [owner.account.address.toLowerCase()]: 'owner',
      [agent.account.address.toLowerCase()]: 'agent',
      [auditor.account.address.toLowerCase()]: 'auditor',
      [vendor.account.address.toLowerCase()]: 'vendor',
      [stranger.account.address.toLowerCase()]: 'stranger',
    };
    const role = (address: string) => names[address.toLowerCase()] ?? address.toLowerCase();
    const vendorBalanceHandle = () => f.cusdc.read.confidentialBalanceOf([vendor.account.address]);
    const state = async () => ({
      ...(await f.handles()),
      ...(await f.policy()),
      unheld: (await f.budget.read.holdWindow([1n]))[0],
      refused: (await f.budget.read.refusals([1n]))[0],
    });

    await f.fund(10_000n);
    await f.setCap(2_000n);
    await nextPeriod();
    type Snap = Awaited<ReturnType<typeof state>> & { vendorBal: Addr; transfers: Addr[] };
    const snap = async (hash: Addr): Promise<Snap> => ({
      ...(await state()),
      vendorBal: await vendorBalanceHandle(),
      transfers: await f.transfers(hash),
    });
    const run = async (name: string, hash: Addr) => ({ name, hash, snap: await snap(hash) });
    const setters = [
      await run('setPeriodCap', await f.setPeriodCap(5_000n)),
      await run('setHoldPolicy', await f.setHold(500n, HOUR, owner, DAY)),
      await run('setRefusalLimit', await f.setRefusals(9n)),
    ];
    const [setPeriodTx, setHoldTx] = [setters[0].hash, setters[1].hash];
    // warm-up (index 0): first receipt initialises the vendor's token balance
    const warm = await run('warm-up', await f.pay(1n));

    const pays = [
      await run('pay small', await f.pay(300n)), // index 1
      await run('pay large', await f.pay(800n)), // index 2
      await run('pay refused', await f.pay(3_000n)), // index 3, over the per-payment cap
      await run('pay large 2', await f.pay(700n)), // index 4, will be vetoed
    ];
    const vetoRun = await run('veto', await f.budget.write.veto([1n, 4n], o));
    await networkHelpers.time.increase(HOUR);
    const s = { account: stranger.account };
    const releases = [
      await run('release small', await f.budget.write.release([1n, 1n], s)),
      await run('release large', await f.budget.write.release([1n, 2n], s)),
      await run('release refused', await f.budget.write.release([1n, 3n], s)),
    ];
    const many = await run('releaseMany', await f.budget.write.releaseMany([1n, [0n]], { account: agent.account }));

    const grantsOf = async (hash: Addr) => {
      const receipt = await pc.getTransactionReceipt({ hash });
      const raw = receipt.logs.filter((l) => l.address.toLowerCase() === cfg.ACLAddress.toLowerCase());
      const logs = parseEventLogs({ abi: aclAbi, logs: raw });
      // Every ACL log is a plain grant: nothing is made public and nothing is delegated by the contract.
      assert.equal(logs.length, raw.length);
      assert.ok(logs.every((l) => l.eventName === 'Allowed'));
      return logs.map((l) => ({
        caller: role(l.args.caller),
        account: role(l.args.account),
        handle: l.args.handle,
      }));
    };
    const granted = (gs: Awaited<ReturnType<typeof grantsOf>>, account: string) =>
      [...new Set(gs.filter((g) => g.account === account).map((g) => g.handle))].sort();
    const set = (...hs: Addr[]) => [...new Set(hs)].sort();
    const logShape = async (hash: Addr) =>
      (await pc.getTransactionReceipt({ hash })).logs
        .map(
          (l) =>
            `${role(l.address)}:${l.topics[0]?.slice(0, 10) ?? ''}/${String(l.topics.length)}/${String(l.data.length)}`,
        )
        .join(',');

    // (a) Payments: the agent gets the accepted total, balance, spent, period spend and nothing else; the owner
    // additionally the held amount; the vendor only what the token gives it (its receipt and its own balance).
    const indexes = [1n, 2n, 3n, 4n];
    const shapes: string[] = [];
    const logShapes: string[] = [];
    const inputLengths: number[] = [];
    for (const [i, r] of pays.entries()) {
      const p = await f.payment(indexes[i]);
      const gs = await grantsOf(r.hash);
      for (const g of gs) assert.ok(['budget', 'token', 'owner', 'agent', 'vendor'].includes(g.account), g.account);
      assert.deepEqual(granted(gs, 'agent'), set(p.amount, r.snap.balance, r.snap.spent, r.snap.periodSpent));
      const { balance, spent, periodSpent, unheld, refused } = r.snap;
      assert.deepEqual(granted(gs, 'owner'), set(p.amount, p.held, balance, spent, periodSpent, unheld, refused));
      assert.deepEqual(granted(gs, 'vendor'), set(r.snap.transfers[0], r.snap.vendorBal));
      assert.ok(gs.filter((g) => g.account === 'vendor').every((g) => g.caller === 'token'));
      shapes.push(gs.map((g) => `${g.caller}>${g.account}`).join(','));
      logShapes.push(await logShape(r.hash));
      inputLengths.push((await pc.getTransaction({ hash: r.hash })).input.length);
    }
    for (const x of shapes) assert.equal(x, shapes[0]);
    for (const x of logShapes) assert.equal(x, logShapes[0]); // ACL + executor + token + budget, all of them
    for (const x of inputLengths) assert.equal(x, inputLengths[0]);

    // (b) Releases: the owner and the agent are granted the new balance and spent total, on every release and
    // nothing else (not what moved, not what came back); the three look identical.
    const relShapes: string[] = [];
    for (const r of [...releases, many]) {
      const gs = await grantsOf(r.hash);
      for (const g of gs) assert.ok(['budget', 'token', 'owner', 'agent', 'vendor'].includes(g.account), g.account);
      for (const who of ['owner', 'agent']) assert.deepEqual(granted(gs, who), set(r.snap.balance, r.snap.spent));
      assert.deepEqual(granted(gs, 'vendor'), set(r.snap.transfers[0], r.snap.vendorBal));
      relShapes.push(await logShape(r.hash));
    }
    for (const x of relShapes.slice(0, 3)) assert.equal(x, relShapes[0]);

    // (c) Veto: the agent is granted the new balance and spent total (this is how it learns the held amount).
    const vetoGrants = await grantsOf(vetoRun.hash);
    for (const g of vetoGrants) assert.ok(['budget', 'owner', 'agent'].includes(g.account), g.account);
    assert.deepEqual(granted(vetoGrants, 'agent'), set(vetoRun.snap.balance, vetoRun.snap.spent));

    // (d) Setters: the two limits go to the owner (and the contract) only. setPeriodCap also starts a period.
    const periodGrants = await grantsOf(setPeriodTx);
    const holdGrants = await grantsOf(setHoldTx);
    assert.deepEqual(granted(holdGrants, 'agent'), []);
    assert.deepEqual(granted(holdGrants, 'owner'), set(setters[1].snap.holdThreshold));
    assert.deepEqual(granted(periodGrants, 'agent'), set(setters[0].snap.periodSpent)); // a public zero
    assert.deepEqual(granted(periodGrants, 'owner'), set(setters[0].snap.periodCap, setters[0].snap.periodSpent));
    const refusalGrants = await grantsOf(setters[2].hash);
    assert.deepEqual(granted(refusalGrants, 'agent'), []);
    assert.deepEqual(
      granted(refusalGrants, 'owner'),
      set(...(await f.budget.read.refusals([1n])).slice(1), setters[2].snap.refused),
    );
    for (const g of [...periodGrants, ...holdGrants, ...refusalGrants])
      assert.ok(['budget', 'owner', 'agent'].includes(g.account));

    // (e) No stored secret is a trivially encrypted handle (those carry their plaintext in a public event).
    const trivial = new Set<string>();
    for (const r of [...pays, vetoRun, ...releases, many]) {
      const receipt = await pc.getTransactionReceipt({ hash: r.hash });
      for (const l of parseEventLogs({ abi: execAbi, logs: receipt.logs })) trivial.add(l.args.result);
    }
    assert.ok(trivial.size > 0); // control: the pays do emit trivial zeros
    for (const [i, r] of pays.entries()) {
      const p = await f.payment(indexes[i]);
      for (const h of [p.amount, p.held, r.snap.balance, r.snap.spent, r.snap.periodSpent, r.snap.transfers[0]]) {
        assert.ok(!trivial.has(h), `${r.name}: a stored value is a public trivial handle`);
      }
    }

    // (f) Brute force: take every 32-byte word of every log of these transactions that is shaped like a
    // euint64 or ebool handle, and try to decrypt it as the agent, the auditor, the vendor and a stranger.
    const known = pays[0].snap.balance;
    const chain = known.slice(46, 62);
    const version = known.slice(64);
    const all = [...setters, ...pays, vetoRun, ...releases, many];
    const candidates = new Set<Addr>();
    for (const r of all) {
      const receipt = await pc.getTransactionReceipt({ hash: r.hash });
      for (const l of receipt.logs) {
        const words = [...l.topics.map((t) => t.slice(2)), ...(l.data.slice(2).match(/.{64}/g) ?? [])];
        for (const w of words) {
          const type = w.slice(60, 62);
          if (w.slice(44, 60) === chain && w.slice(62) === version && (type === '05' || type === '00')) {
            candidates.add(`0x${w}`);
          }
        }
      }
    }
    const agentMay = new Set<string>();
    const vendorMay = new Set<string>();
    // The state before the first scanned payment shows up as an operand: the agent and vendor knew it already.
    for (const r of [warm, ...all]) {
      for (const h of [r.snap.balance, r.snap.spent, r.snap.periodSpent]) agentMay.add(h);
      for (const h of [...r.snap.transfers, r.snap.vendorBal]) vendorMay.add(h);
    }
    for (const i of [0n, ...indexes]) agentMay.add((await f.payment(i)).amount);
    const tryDec = async (h: Addr, who: Wallet, contract: Addr) => {
      const options = { validity: { startTimestamp: await permitStart(), durationDays: 365 } };
      const args = { contractAddress: contract, userAddress: who.account.address, options };
      try {
        if (h.slice(62, 64) === '00') await fhevm.helpers.decryptBool({ ebool: h, ...args });
        else await fhevm.helpers.decryptUint64({ euint64: h, ...args });
        return true;
      } catch (e) {
        assert.match(String(e), DENIED); // refused by the access list, not a broken test
        return false;
      }
    };
    const opened = { agent: 0, vendor: 0 };
    for (const h of candidates) {
      for (const contract of [f.budget.address, f.cusdc.address]) {
        assert.equal(await tryDec(h, auditor, contract), false, 'auditor decrypted something');
        assert.equal(await tryDec(h, stranger, contract), false, 'stranger decrypted something');
        if (await tryDec(h, agent, contract)) {
          assert.ok(contract === f.budget.address && agentMay.has(h), `agent decrypted an unexpected handle ${h}`);
          opened.agent++;
        }
        if (await tryDec(h, vendor, contract)) {
          assert.ok(vendorMay.has(h), `vendor decrypted an unexpected handle ${h}`);
          opened.vendor++;
        }
      }
    }
    console.log(
      `brute force: ${String(candidates.size)} handle-shaped words in ${String(all.length)} transactions; ` +
        `agent opened ${String(opened.agent)}, vendor ${String(opened.vendor)}, auditor 0, stranger 0`,
    );
    assert.ok(candidates.size > 100 && opened.agent > 0 && opened.vendor > 0); // control: the scan found real handles
    // The secrets by name, once more: threshold, period cap, per-payment cap, held amounts, instant transfers.
    const st = await state();
    const secrets = [st.holdThreshold, st.periodCap, st.perTxCap];
    for (const i of indexes) secrets.push((await f.payment(i)).held);
    for (const h of secrets) {
      await f.dec(h, owner); // control: it is a real ciphertext the owner can open
      for (const who of [agent, auditor, vendor, stranger]) await assert.rejects(f.dec(h, who), DENIED);
      // and the agent cannot smuggle it in as its payment amount to read it back from the record
      await assert.rejects(
        f.budget.write.pay([1n, vendor.account.address, h, '0x', MEMO], { account: agent.account }),
        /SenderNotAllowedToUseHandle/,
      );
    }
    for (const r of [...pays, ...releases]) {
      await assert.rejects(
        f.budget.write.pay([1n, vendor.account.address, r.snap.transfers[0], '0x', MEMO], { account: agent.account }),
        /SenderNotAllowedToUseHandle/,
      );
    }
  });

  // ───────────────────────────── what the chain shows

  // The local mock computes on cleartext and appends the cleartext to the tail of every input proof (see
  // @fhevm/host-contracts-cleartext LibInputVerifier: "the proof tail — for this stack, the cleartexts"); its
  // executor then echoes the proof in its own event. A real network's proof holds no cleartext, so this test
  // covers what our code controls: every calldata argument except the proof, and every event of AgentBudget and
  // the token. The proof itself has to be checked on testnet.
  void it('no plaintext amount in our calldata arguments or in AgentBudget/token events (fund, pay, reclaim and the three limit setters)', async function () {
    const f = await deploy();
    const amount = 0x1234567890abn; // distinctive: 12 hex digits
    const needle = amount.toString(16);
    await f.mint(owner, amount);
    const data = encodeAbiParameters([{ type: 'uint256' }], [1n]);
    const e1 = await f.enc(f.cusdc.address, owner.account.address, amount);
    const e2 = await f.enc(f.budget.address, agent.account.address, amount);
    const e3 = await f.enc(f.budget.address, owner.account.address, amount);
    const e4 = await f.enc(f.budget.address, owner.account.address, amount);
    const e5 = await f.enc(f.budget.address, owner.account.address, amount);
    const e6 = await f.enc(f.budget.address, owner.account.address, amount);
    const o = { account: owner.account };
    const txs = [
      [
        'fund',
        e1,
        await f.cusdc.write.confidentialTransferAndCall([f.budget.address, e1.externalEuint64, e1.inputProof, data], o),
      ],
      [
        'pay',
        e2,
        await f.budget.write.pay([1n, vendor.account.address, e2.externalEuint64, e2.inputProof, MEMO], {
          account: agent.account,
        }),
      ],
      ['reclaim', e3, await f.budget.write.reclaim([1n, e3.externalEuint64, e3.inputProof], o)],
      ['setPerTxCap', e4, await f.budget.write.setPerTxCap([1n, e4.externalEuint64, e4.inputProof], o)],
      ['setPeriodCap', e5, await f.budget.write.setPeriodCap([1n, e5.externalEuint64, e5.inputProof, DAY], o)],
      ['setHoldPolicy', e6, await f.budget.write.setHoldPolicy([1n, e6.externalEuint64, e6.inputProof, HOUR, DAY], o)],
    ] as const;
    assert.equal(await f.paymentAmount(0n), amount); // the amount really moved
    assert.equal(await f.dec((await f.handles()).perTxCap, owner), amount);
    assert.equal(await f.dec((await f.policy()).periodCap, owner), amount);
    assert.equal(await f.dec((await f.policy()).holdThreshold, owner), amount);
    const ours = [f.budget.address, f.cusdc.address];
    for (const [name, e, hash] of txs) {
      const tx = await pc.getTransaction({ hash });
      const receipt = await pc.getTransactionReceipt({ hash });
      const proof = e.inputProof.slice(2).toLowerCase();
      assert.ok(tx.input.includes(proof), `${name}: control, the proof is in the calldata`);
      const logs = receipt.logs.filter((l) => ours.includes(l.address));
      assert.ok(logs.length > 0, `${name}: has events`);
      const haystack = [tx.input.replace(proof, ''), ...logs.flatMap((l) => [l.data, ...l.topics])].join('|');
      assert.ok(!haystack.includes(needle), `${name}: plaintext amount found on chain`);
      if (name === 'pay') assert.ok(haystack.includes(MEMO.slice(2)), 'control: the public memo is findable');
    }
    // No AgentBudget event has an amount field: ids, addresses, flags and memos only.
    const eventInputs = f.budget.abi.filter((x) => x.type === 'event').flatMap((ev) => ev.inputs.map((i) => i.name));
    assert.ok(eventInputs.length > 0 && eventInputs.every((n) => !/amount|balance|spent|cap|held|threshold/i.test(n)));
  });

  // Gas is printed, not asserted: the local mock stores cleartexts, and storing a 0 is cheaper than a non-zero, so
  // gas differs here (known limit in docs/PRIVACY.md). Whether it differs on testnet has to be measured there.
  void it('ok, over-cap and over-balance payments look the same: status, event shape and HCU', async function () {
    const f = await deploy();
    await f.fund(0x2000n);
    await f.setCap(0x0200n);
    await f.setRefusals(9n);
    await f.pay(1n); // warm-up: the first receipt initialises the vendor's token balance
    const runs = [
      ['ok', await f.pay(0x0111n)],
      ['over cap', await f.pay(0x0311n)],
      ['over balance', await f.pay(0x7f11n)],
      ['ok again', await f.pay(0x0111n)],
    ] as const;
    const ours = [f.budget.address, f.cusdc.address];
    const rows: { hcu: string; shape: string }[] = [];
    for (const [name, hash] of runs) {
      const tx = await pc.getTransaction({ hash });
      const receipt = await pc.getTransactionReceipt({ hash });
      assert.equal(receipt.status, 'success');
      const h = await fhevm.computeTransactionHCU(hash);
      const hcu = `${String(h.globalHCU)}/${String(h.maxHCUDepth)}`;
      const shape = receipt.logs
        .filter((l) => ours.includes(l.address))
        .map((l) => `${l.topics[0]?.slice(0, 10) ?? ''}/${String(l.topics.length)}/${String(l.data.length)}`)
        .join(',');
      // execution gas = total - 21000 - calldata (16 per non-zero byte, 4 per zero byte)
      const calldata = (tx.input.slice(2).match(/../g) ?? []).reduce((a, b) => a + (b === '00' ? 4n : 16n), 0n);
      console.log(`side channel ${name}: HCU ${hcu}, execution gas ${String(receipt.gasUsed - 21_000n - calldata)}`);
      rows.push({ hcu, shape });
    }
    assert.deepEqual(await f.totals(), { balance: 0x2000n - 1n - 0x0222n, spent: 1n + 0x0222n }); // 2 of 4 moved
    for (const r of rows) assert.deepEqual(r, rows[0]);
  });

  void it('fund, pay (with cap) and reclaim stay under the 20M HCU per-tx and 5M depth limits', async function () {
    const f = await deploy();
    const fundTx = await f.fund(1_000n);
    const payNoCapTx = await f.pay(100n);
    const capTx = await f.setCap(500n);
    const payTx = await f.pay(100n);
    const reclaimTx = await f.reclaim(100n);
    for (const [name, tx] of [
      ['fund', fundTx],
      ['pay (no cap)', payNoCapTx],
      ['setPerTxCap', capTx],
      ['pay (with cap)', payTx],
      ['reclaim', reclaimTx],
    ] as const) {
      const h = await fhevm.computeTransactionHCU(tx);
      const gas = (await pc.getTransactionReceipt({ hash: tx })).gasUsed;
      console.log(`HCU ${name}: total ${String(h.globalHCU)}, depth ${String(h.maxHCUDepth)}, gas ${String(gas)}`);
      assert.ok(h.globalHCU < 20_000_000 && h.maxHCUDepth < 5_000_000);
    }
  });
  void it('setPeriodCap, setHoldPolicy, pay with every limit set, release and veto stay under the HCU limits', async function () {
    const f = await deploy();
    await f.fund(10_000n);
    await f.setCap(1_000n);
    await nextPeriod();
    const periodTx = await f.setPeriodCap(5_000n);
    const holdTx = await f.setHold(500n);
    await f.setHold(500n, HOUR, owner, DAY);
    const refusalTx = await f.setRefusals(9n);
    const payTx = await f.pay(800n);
    await f.pay(700n);
    const vetoTx = await f.budget.write.veto([1n, 1n], { account: owner.account });
    await nextPeriod(); // also past the hold time
    const releaseTx = await f.budget.write.release([1n, 0n], { account: stranger.account });
    const payNewPeriodTx = await f.pay(100n);
    assert.equal(await f.tokenBalance(vendor), 900n); // control: every step really ran
    for (const [name, tx] of [
      ['setPeriodCap', periodTx],
      ['setHoldPolicy', holdTx],
      ['setRefusalLimit', refusalTx],
      ['pay (per-payment cap + period cap + hold + refusal limit)', payTx],
      ['pay (same, first of a new period)', payNewPeriodTx],
      ['release', releaseTx],
      ['veto', vetoTx],
    ] as const) {
      const h = await fhevm.computeTransactionHCU(tx);
      const gas = (await pc.getTransactionReceipt({ hash: tx })).gasUsed;
      console.log(`HCU ${name}: total ${String(h.globalHCU)}, depth ${String(h.maxHCUDepth)}, gas ${String(gas)}`);
      assert.ok(h.globalHCU < 20_000_000 && h.maxHCUDepth < 5_000_000);
    }
  });
});
