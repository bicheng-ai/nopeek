import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  numberToHex,
  parseAbi,
  parseEventLogs,
  toFunctionSelector,
  toHex,
  zeroAddress,
  type Abi,
} from 'viem';
import { getUserOperationHash } from 'viem/account-abstraction';
import { mnemonicToAccount } from 'viem/accounts';

type Addr = `0x${string}`;
const USDC = 1_000_000n; // 6 decimals
const DAY = 86_400;
const [CAP, HOLD, BUDGET] = [50n * USDC, 10n * USDC, 1_000n * USDC];
const MAX_FEE = 100_000_000n; // 0.1 gwei
const PER_DAY = 6n;
const [PENDING, VETOED] = [1, 3]; // AgentBudget.HoldStatus
const DENIED = /not authorized/;
// The entry point wraps a refusal of the desk: its ABI does not know our errors, viem shows the 4 bytes.
const err = (signature: string) => new RegExp(toFunctionSelector(signature).slice(2));

void describe('GuestDesk (local FHE mock, mock entry point)', async function () {
  const { fhevm, viem, networkHelpers } = await network.create();
  const [admin, vendor, bundler, stranger] = await viem.getWalletClients();
  const pc = await viem.getPublicClient();
  // Hardhat's public test accounts 4 to 19 in turn: the mock decrypts only for accounts the node knows.
  let last = 0;
  const newGuest = () =>
    mnemonicToAccount('test test test test test test test test test test test junk', {
      addressIndex: 4 + (last++ % 16),
    });
  type Guest = ReturnType<typeof newGuest>;

  const today = async () => Math.floor((await networkHelpers.time.latest()) / DAY);

  async function deploy() {
    const usdc = await viem.deployContract('MockUSDC');
    const cusdc = await viem.deployContract('MockCUSDC', [usdc.address]);
    const budget = await viem.deployContract('AgentBudget', [cusdc.address]);
    const entryPoint = await viem.deployContract('MockEntryPoint');
    const desk = await viem.deployContract('GuestDesk', [entryPoint.address, budget.address]);

    const enc = async (contract: Addr, value: bigint) => {
      const e = await fhevm.helpers.encryptUint64({
        value,
        contractAddress: contract,
        userAddress: desk.address,
      });
      return [e.externalEuint64, e.inputProof] as const;
    };
    const act = (to: Addr, data: Addr) => desk.write.execute([to, data]);
    const abi: Abi = budget.abi;
    const budgetCall = (functionName: string, args: readonly unknown[]) =>
      act(budget.address, encodeFunctionData({ abi, functionName, args }));

    // The demo account: the desk is owner and agent, one vendor, cap 50, hold line 10, one hour.
    await budgetCall('openAccount', [desk.address, admin.account.address]);
    await budgetCall('setVendor', [1n, vendor.account.address, true]);
    await budgetCall('setPerTxCap', [1n, ...(await enc(budget.address, CAP))]);
    await budgetCall('setHoldPolicy', [1n, ...(await enc(budget.address, HOLD)), 3_600, 0]);
    await usdc.write.mint([admin.account.address, BUDGET]);
    await usdc.write.approve([cusdc.address, BUDGET]);
    await cusdc.write.wrap([desk.address, BUDGET]);
    await act(
      cusdc.address,
      encodeFunctionData({
        abi: parseAbi(['function confidentialTransferAndCall(address,bytes32,bytes,bytes)']),
        args: [budget.address, ...(await enc(cusdc.address, BUDGET)), encodeAbiParameters([{ type: 'uint256' }], [1n])],
      }),
    );
    await desk.write.configure([1n, vendor.account.address, PER_DAY, MAX_FEE]);
    await networkHelpers.time.increaseTo((await today()) * DAY + DAY + 60); // the start of a day: no midnight in a test

    const payData = async (guest: Guest, value: bigint, day?: number) =>
      encodeFunctionData({
        abi: desk.abi,
        functionName: 'guestPay',
        args: [guest.address, day ?? (await today()), ...(await enc(budget.address, value))],
      });
    const vetoData = async (guest: Guest, index: bigint, day?: number) =>
      encodeFunctionData({
        abi: desk.abi,
        functionName: 'guestVeto',
        args: [guest.address, day ?? (await today()), index],
      });

    type Fields = {
      key?: bigint;
      sequence?: bigint;
      callGas?: bigint;
      verificationGas?: bigint;
      preVerificationGas?: bigint;
      maxFee?: bigint;
      paymasterAndData?: Addr;
      signer?: Guest;
      signature?: Addr;
    };
    const makeOp = async (guest: Guest, callData: Addr, o: Fields = {}) => {
      const key = o.key ?? BigInt(guest.address);
      const nonce = await entryPoint.read.getNonce([desk.address, key]);
      const fee = o.maxFee ?? MAX_FEE;
      const op = {
        sender: desk.address,
        nonce: o.sequence === undefined ? nonce : (key << 64n) | o.sequence,
        initCode: '0x' as Addr,
        callData,
        accountGasLimits: concatHex([
          numberToHex(o.verificationGas ?? 150_000n, { size: 16 }),
          numberToHex(o.callGas ?? 2_500_000n, { size: 16 }),
        ]),
        preVerificationGas: o.preVerificationGas ?? 100_000n,
        gasFees: concatHex([numberToHex(fee, { size: 16 }), numberToHex(fee, { size: 16 })]),
        paymasterAndData: o.paymasterAndData ?? '0x',
        signature: '0x' as Addr,
      };
      const hash = await entryPoint.read.getUserOpHash([op]);
      op.signature = o.signature ?? (await (o.signer ?? guest).signMessage({ message: { raw: hash } }));
      return op;
    };
    type Op = Awaited<ReturnType<typeof makeOp>>;

    /** Sends the operations as a bundler would. Returns for each one whether it ran, and why not. */
    const handle = async (...ops: Op[]) => {
      const hash = await entryPoint.write.handleOps([ops, bundler.account.address], {
        account: bundler.account,
        gas: 12_000_000n,
      });
      const { logs } = await pc.getTransactionReceipt({ hash });
      const reasons = parseEventLogs({ abi: entryPoint.abi, logs, eventName: 'UserOperationRevertReason' });
      return parseEventLogs({ abi: entryPoint.abi, logs, eventName: 'UserOperationEvent' }).map((l) => ({
        ok: l.args.success,
        reason: reasons.find((r) => r.args.userOpHash === l.args.userOpHash)?.args.revertReason,
        hash,
      }));
    };
    const pay = async (guest: Guest, value: bigint, o: Fields = {}) => {
      const [done] = await handle(await makeOp(guest, await payData(guest, value), o));
      assert.ok(done.ok, done.reason);
      const [paid] = parseEventLogs({
        abi: desk.abi,
        logs: (await pc.getTransactionReceipt({ hash: done.hash })).logs,
        eventName: 'GuestPaid',
      });
      assert.equal(paid.args.guest, guest.address);
      return paid.args.index;
    };
    const veto = async (guest: Guest, index: bigint, o: Fields = {}) =>
      (await handle(await makeOp(guest, await vetoData(guest, index), o)))[0];

    const payment = async (index: bigint) => {
      const [to, , amount, memo, held, , status] = await budget.read.payments([1n, index]);
      return { to, amount, memo, held, status };
    };
    const dec = async (handle_: Addr, user: Addr, contract: Addr = budget.address) => {
      const [chain, wall] = [await networkHelpers.time.latest(), Math.floor(Date.now() / 1000)];
      return fhevm.helpers.decryptUint64({
        euint64: handle_,
        contractAddress: contract,
        userAddress: user,
        options: { validity: { startTimestamp: BigInt(Math.min(chain, wall)), durationDays: 365 } },
      });
    };
    const received = async () =>
      dec(await cusdc.read.confidentialBalanceOf([vendor.account.address]), vendor.account.address, cusdc.address);

    return { budget, entryPoint, desk, enc, act, payData, vetoData, makeOp, handle, pay, veto, payment, dec, received };
  }

  // ───────────────────────────── the visit

  void it('a visitor without a wallet pays, sees that it was held, and takes it back', async function () {
    const f = await deploy();
    const guest = newGuest();
    const index = await f.pay(guest, 40n * USDC);
    let p = await f.payment(index);
    assert.equal(p.to.toLowerCase(), vendor.account.address);
    assert.equal(p.memo, toHex(BigInt(guest.address), { size: 32 }));
    assert.equal(p.status, PENDING);
    assert.equal(await f.dec(p.amount, guest.address), 40n * USDC);
    assert.equal(await f.dec(p.held, guest.address), 40n * USDC);

    assert.ok((await f.veto(guest, index)).ok);
    p = await f.payment(index);
    assert.equal(p.status, VETOED);

    // The vendor who works with the thief got nothing of the 40, only the 9 of the next visitor.
    await f.pay(newGuest(), 9n * USDC);
    assert.equal(await f.received(), 9n * USDC);
  });

  void it('up to the hold line it is paid at once, over the cap it moves 0, and the visitor sees both', async function () {
    const f = await deploy();
    const guest = newGuest();
    const small = await f.payment(await f.pay(guest, HOLD));
    assert.deepEqual([await f.dec(small.amount, guest.address), await f.dec(small.held, guest.address)], [HOLD, 0n]);
    assert.equal(await f.received(), HOLD);
    const big = await f.payment(await f.pay(guest, CAP + 1n));
    assert.deepEqual([await f.dec(big.amount, guest.address), await f.dec(big.held, guest.address)], [0n, 0n]);
    assert.equal(await f.received(), HOLD);
  });

  void it('two visitors do not wait for each other: both run in one bundle', async function () {
    const f = await deploy();
    const [a, b] = [newGuest(), newGuest()];
    const done = await f.handle(
      await f.makeOp(a, await f.payData(a, 20n * USDC)),
      await f.makeOp(b, await f.payData(b, 30n * USDC)),
    );
    assert.deepEqual(
      done.map((d) => d.ok),
      [true, true],
    );
    assert.equal((await f.desk.read.guestOf([0n])).toLowerCase(), a.address.toLowerCase());
    assert.equal((await f.desk.read.guestOf([1n])).toLowerCase(), b.address.toLowerCase());
  });

  // ───────────────────────────── what a visitor may read

  void it('a visitor reads only the own payment, not the ones of others and not the account', async function () {
    const f = await deploy();
    const [a, b] = [newGuest(), newGuest()];
    const [pa, pb] = [await f.payment(await f.pay(a, 20n * USDC)), await f.payment(await f.pay(b, 21n * USDC))];
    await assert.rejects(f.dec(pa.amount, b.address), DENIED);
    await assert.rejects(f.dec(pa.held, b.address), DENIED);
    await assert.rejects(f.dec(pb.held, a.address), DENIED);
    const [balance, spent, cap] = await f.budget.read.accountHandles([1n]);
    const [, , , , threshold] = await f.budget.read.policy([1n]);
    for (const handle of [balance, spent, cap, threshold]) await assert.rejects(f.dec(handle, a.address), DENIED);
  });

  void it('a copied amount and proof is refused, or the copier could decrypt it as an own payment', async function () {
    const f = await deploy();
    const [victim, thief] = [newGuest(), newGuest()];
    const amount = await f.enc(f.budget.address, 23n * USDC);
    const day = await today();
    const data = (g: Guest) =>
      encodeFunctionData({ abi: f.desk.abi, functionName: 'guestPay', args: [g.address, day, ...amount] });
    assert.ok((await f.handle(await f.makeOp(victim, data(victim))))[0].ok);
    const [copy] = await f.handle(await f.makeOp(thief, data(thief)));
    assert.equal(copy.ok, false);
    assert.equal(copy.reason, toFunctionSelector('AmountUsed()'));
    assert.equal(await f.budget.read.paymentCount([1n]), 1n);
  });

  void it('without a proof a stored value of the account cannot be passed off as an own amount', async function () {
    const f = await deploy();
    const [victim, thief] = [newGuest(), newGuest()];
    const secret = (await f.payment(await f.pay(victim, 23n * USDC))).amount;
    const [, , cap] = await f.budget.read.accountHandles([1n]);
    for (const handle of [secret, cap]) {
      const data = encodeFunctionData({
        abi: f.desk.abi,
        functionName: 'guestPay',
        args: [thief.address, await today(), handle, '0x'],
      });
      const [done] = await f.handle(await f.makeOp(thief, data));
      assert.equal(done.ok, false);
      assert.equal(done.reason, toFunctionSelector('NoProof()'));
    }
    assert.equal(await f.budget.read.paymentCount([1n]), 1n);
  });

  // ───────────────────────────── who may do what

  void it('only the payer takes a payment back, and asks only once', async function () {
    const f = await deploy();
    const [a, b] = [newGuest(), newGuest()];
    const index = await f.pay(a, 40n * USDC);
    await assert.rejects(f.veto(b, index), err('NotYourPayment()'));
    await assert.rejects(f.veto(a, index + 1n), err('NotYourPayment()'));
    assert.ok((await f.veto(a, index)).ok);
    await assert.rejects(f.veto(a, index), err('NotYourPayment()')); // refused before it costs the deposit anything
  });

  void it('the guest functions and the validation are closed to everyone but the entry point', async function () {
    const f = await deploy();
    const guest = newGuest();
    const data = await f.payData(guest, USDC);
    const op = await f.makeOp(guest, data);
    const amount = await f.enc(f.budget.address, USDC);
    for (const { account } of [stranger, admin]) {
      await assert.rejects(f.desk.write.validateUserOp([op, op.accountGasLimits, 0n], { account }), /NotEntryPoint/);
      await assert.rejects(f.desk.write.guestPay([guest.address, 1, ...amount], { account }), /NotEntryPoint/);
      await assert.rejects(f.desk.write.guestVeto([guest.address, 1, 0n], { account }), /NotEntryPoint/);
    }
    const o = { account: stranger.account };
    await assert.rejects(f.desk.write.execute([f.budget.address, '0x'], o), /NotAdmin/);
    await assert.rejects(f.desk.write.configure([1n, stranger.account.address, 9n, 9n], o), /NotAdmin/);
  });

  void it('a wrong signature is reported, not reverted, and changes nothing', async function () {
    const f = await deploy();
    const guest = newGuest();
    const data = await f.payData(guest, USDC);
    const bad = [
      await f.makeOp(guest, data, { signer: newGuest() }),
      await f.makeOp(guest, data, { signature: '0x' }),
      await f.makeOp(guest, data, { signature: `0x${'00'.repeat(65)}` }),
    ];
    for (const op of bad) {
      await assert.rejects(f.handle(op), /AA24/);
      const { result } = await f.desk.simulate.validateUserOp([op, await f.entryPoint.read.getUserOpHash([op]), 0n], {
        account: f.entryPoint.address,
      });
      assert.equal(result, 1n);
    }
    assert.equal(await f.desk.read.paysOn([BigInt(await today())]), 0n);
  });

  void it('nobody signs for the zero address', async function () {
    const f = await deploy();
    const zero = { ...newGuest(), address: zeroAddress };
    const op = await f.makeOp(zero, await f.payData(zero, USDC), { signature: `0x${'00'.repeat(65)}` });
    await assert.rejects(f.handle(op), /AA24/);
  });

  void it('a signed operation runs once, and any change to it breaks the signature', async function () {
    const f = await deploy();
    const guest = newGuest();
    const op = await f.makeOp(guest, await f.payData(guest, USDC));
    await assert.rejects(f.handle({ ...op, preVerificationGas: op.preVerificationGas - 1n }), /AA24/);
    await assert.rejects(f.handle({ ...op, callData: await f.payData(guest, USDC) }), /AA24/);
    assert.ok((await f.handle(op))[0].ok);
    await assert.rejects(f.handle(op), /AA25/);
  });

  void it('only the two guest functions, for the guest of the nonce key', async function () {
    const f = await deploy();
    const [guest, other] = [newGuest(), newGuest()];
    // The nonce key belongs to one guest and the first argument to another, or the key has extra bits on top.
    await assert.rejects(f.makeOp(guest, await f.payData(other, USDC)).then(f.handle), err('WrongGuest()'));
    const extra = { key: BigInt(guest.address) | (1n << 160n) };
    await assert.rejects(f.makeOp(guest, await f.payData(guest, USDC), extra).then(f.handle), err('WrongGuest()'));
    // `execute` and `configure`, with arguments that look like guest and day.
    const args = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [guest.address, 64n]);
    for (const fn of ['execute(address,bytes)', 'configure(uint256,address,uint256,uint256)', 'admin()']) {
      const data = concatHex([toFunctionSelector(fn), args]);
      await assert.rejects(f.makeOp(guest, data).then(f.handle), err('WrongFunction()'), fn);
    }
    await assert.rejects(f.makeOp(guest, '0x').then(f.handle), /AA23/);
  });

  // ───────────────────────────── the deposit

  void it('the fee and every gas field have a ceiling, and there is no paymaster', async function () {
    const f = await deploy();
    const guest = newGuest();
    const data = await f.payData(guest, USDC);
    const over = [
      { maxFee: MAX_FEE + 1n },
      { callGas: 2_500_001n },
      { verificationGas: 150_001n },
      { preVerificationGas: 100_001n },
      { paymasterAndData: `0x${'11'.repeat(20)}${'00'.repeat(32)}` as Addr },
    ];
    for (const o of over) await assert.rejects(f.makeOp(guest, data, o).then(f.handle), err('TooExpensive()'));
    assert.ok((await f.makeOp(guest, data).then(f.handle))[0].ok); // exactly at the ceilings
  });

  void it('one guest key pays with its first 5 operations, and can still take every payment back', async function () {
    const f = await deploy();
    const guest = newGuest();
    for (let i = 0; i < 5; i++) await f.pay(guest, 20n * USDC);
    await assert.rejects(f.pay(guest, 20n * USDC), err('GuestDone()'));
    for (let i = 0n; i < 5n; i++) assert.ok((await f.veto(guest, i)).ok);
  });

  void it('the day is full after the quota: no more payments, vetoes still work, the next day is fresh', async function () {
    const f = await deploy();
    const first = newGuest();
    const index = await f.pay(first, 20n * USDC);
    for (let i = 1n; i < PER_DAY; i++) await f.pay(newGuest(), USDC);
    await assert.rejects(f.pay(newGuest(), USDC), err('DayFull()'));
    assert.ok((await f.veto(first, index)).ok);
    await networkHelpers.time.increase(DAY);
    await f.pay(newGuest(), USDC);
  });

  void it('the day in the call data must be the real one, also when it is huge', async function () {
    const f = await deploy();
    const guest = newGuest();
    const day = await today();
    for (const wrong of [day - 1, day + 1])
      await assert.rejects(f.makeOp(guest, await f.payData(guest, USDC, wrong)).then(f.handle), /AA22/);
    // validAfter has 48 bits, the top one is a flag: without a limit on the day, this one wraps around to now.
    const now = BigInt(await networkHelpers.time.latest());
    const wrapped = (2n ** 47n + now) / BigInt(DAY);
    const data = await f.payData(guest, USDC);
    const forged = concatHex([data.slice(0, 74) as Addr, toHex(wrapped, { size: 32 }), `0x${data.slice(138)}`]);
    await assert.rejects(f.makeOp(guest, forged).then(f.handle), /AA23/);
    // The day counts up to its last second and not one longer.
    const next = (day + 1) * DAY;
    await networkHelpers.time.setNextBlockTimestamp(next - 1);
    await f.pay(guest, USDC);
    await networkHelpers.time.setNextBlockTimestamp(next);
    await assert.rejects(f.makeOp(guest, await f.payData(guest, USDC, day)).then(f.handle), /AA22/);
  });

  void it('a payment that fails after validation still counts, so failing is not free', async function () {
    const f = await deploy();
    const guest = newGuest();
    const [done] = await f.handle(await f.makeOp(guest, await f.payData(guest, USDC), { callGas: 60_000n }));
    assert.equal(done.ok, false);
    assert.equal(await f.desk.read.paysOn([BigInt(await today())]), 1n);
    assert.equal(await f.budget.read.paymentCount([1n]), 0n);
    await f.pay(guest, USDC); // the same visitor can go on
  });

  void it('the admin closes the desk by setting the quota to 0', async function () {
    const f = await deploy();
    await f.desk.write.configure([1n, vendor.account.address, 0n, MAX_FEE]);
    await assert.rejects(f.pay(newGuest(), USDC), err('DayFull()'));
  });

  // ───────────────────────────── what the browser has to compute

  void it('viem computes the same operation hash as the entry point', async function () {
    const f = await deploy();
    const guest = newGuest();
    const op = await f.makeOp(guest, await f.payData(guest, USDC));
    const hash = getUserOperationHash({
      chainId: await pc.getChainId(),
      entryPointAddress: f.entryPoint.address,
      entryPointVersion: '0.7',
      userOperation: {
        sender: op.sender,
        nonce: op.nonce,
        callData: op.callData,
        callGasLimit: 2_500_000n,
        verificationGasLimit: 150_000n,
        preVerificationGas: op.preVerificationGas,
        maxFeePerGas: MAX_FEE,
        maxPriorityFeePerGas: MAX_FEE,
        signature: op.signature,
      },
    });
    assert.equal(hash, await f.entryPoint.read.getUserOpHash([op]));
  });
});
