// The payment programs (scripts/agent-pay.ts, agent-ai.ts) against a made-up node, wallet, SDK and model: no network, no keys.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { InMemoryTransport } from '@modelcontextprotocol/server';
import { NotEntitledError, ZamaSDK } from '@zama-fhe/sdk';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  numberToHex,
  parseTransaction,
  stringToHex,
  WaitForTransactionReceiptTimeoutError,
  type Abi,
  type Hex,
} from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';

const root = join(import.meta.dirname, '..');
const BUDGET = `0x${'b1'.repeat(20)}` as const;
const VENDOR = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2';
const NOW = 1_800_000_000;
const [PENDING, RELEASED, VETOED] = [1, 2, 3]; // AgentBudget.HoldStatus
const word = (n: number | bigint) => numberToHex(n, { size: 32 });
const account = privateKeyToAccount(word(1), { nonceManager }); // a made-up key
const AGENT = account.address;

type Call = { functionName: string; args: unknown[] };

void describe('Payment program (fake node, wallet and SDK)', function () {
  let home: string; // stands for the files this computer keeps for the programs: settings, notes, own lists, deployment
  const put = (path: string, content: unknown) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), typeof content === 'string' ? content : JSON.stringify(content));
  };
  let program: typeof import('../scripts/agent-pay.ts');
  let abi: Abi;
  let payments: { memo: Hex; amount: bigint; status: number; tx: Hex }[];
  let released: bigint[][];
  let blocked: bigint[]; // payments whose vendor the token refuses
  let lost: Hex | undefined; // a transaction that never lands: the first payment's transaction took its nonce
  let onBlock: () => void;
  let clock: number; // seconds the node that answers is ahead of the release times
  let batch: bigint; // MAX_RELEASE_BATCH as the node tells it
  let onGas: (call: Call) => void; // throws: the node says no before anything is sent
  let onCount: () => void;
  let onSend: (call: Call, hash: Hex) => void;
  let forged: boolean; // the token writes an event that looks like ours
  let told: { id?: bigint; vendor?: Hex; memo?: Hex }; // what the node changes in the event of our contract
  let releaseAt: (index: number) => bigint;
  let gas: bigint; // the estimate of the node
  let owner: Hex;
  let mined: Hex; // what the node says about a transaction that is on chain: 0x1 went through, 0x0 failed
  let reads: number[]; // the payments the program asked for
  let patience: string | null; // seconds the program waits for the model, as the Anthropic SDK tells the service
  let nonce = 0;
  let behind: number; // transactions the node that answers has not seen yet

  const decode = (data: Hex) => decodeFunctionData({ abi, data }) as Call;
  /** What the contract does with a transaction. Throws when it reverts. */
  function run({ functionName, args }: Call, tx?: Hex) {
    if (functionName === 'pay') {
      if (tx) payments.push({ memo: args[4] as Hex, amount: BigInt(args[2] as Hex), status: PENDING, tx });
      return;
    }
    const indexes = [args[1]].flat() as bigint[];
    if (indexes.some((i) => blocked.includes(i) || payments[Number(i)].status !== PENDING))
      throw new Error(`${functionName} reverted`);
    if (!tx) return;
    for (const i of indexes) payments[Number(i)].status = RELEASED;
    released.push(indexes);
  }

  function answer(method: string, params: unknown[]): unknown {
    const tx = (hash: Hex, mined: boolean) => ({
      hash,
      from: AGENT,
      to: BUDGET,
      nonce: '0x5',
      value: '0x0',
      input: mined ? '0x02' : '0x01',
      gas: '0x1',
      gasPrice: '0x1',
      type: '0x0',
      blockNumber: mined ? '0x64' : null,
      blockHash: mined ? word(100) : null,
      transactionIndex: '0x0',
    });
    switch (method) {
      case 'eth_chainId':
        return '0x61';
      case 'eth_blockNumber':
        return '0x64';
      case 'eth_estimateGas': {
        const call = decode((params[0] as { data: Hex }).data);
        onGas(call);
        run(call);
        return numberToHex(gas);
      }
      case 'eth_getTransactionCount':
        onCount();
        return numberToHex(nonce - behind);
      case 'eth_sendRawTransaction': {
        const raw = params[0] as Hex;
        const { type, gas: limit, gasPrice, chainId, to, data, nonce: used } = parseTransaction(raw);
        assert.deepEqual(
          [type, limit, gasPrice, chainId, to],
          ['legacy', (gas * 12n) / 10n, 100_000_000n, 97, BUDGET],
          'the node has no say in it',
        );
        assert.equal(used, nonce, 'no gap and no reuse');
        const [call, hash] = [decode(data ?? '0x'), keccak256(raw)];
        onSend(call, hash);
        if (lost !== hash) run(call, hash);
        nonce++;
        return word(0xbad); // the program works with the hash it computed itself
      }
      case 'eth_getBalance':
        return numberToHex(10n ** 18n);
      case 'eth_getBlockByNumber':
        onBlock();
        return {
          number: '0x64',
          hash: word(100),
          timestamp: numberToHex(NOW + clock),
          transactions: lost ? [tx(payments[0].tx, true)] : [],
        };
      case 'eth_getTransactionByHash':
        return params[0] === lost ? tx(params[0] as Hex, false) : null;
      case 'eth_getTransactionReceipt': {
        if (params[0] === lost) return null;
        const index = payments.findIndex((p) => p.tx === params[0]);
        const place = {
          transactionHash: params[0],
          transactionIndex: '0x0',
          blockHash: word(100),
          blockNumber: '0x64',
        };
        const { id = 1n, vendor = VENDOR, memo } = told;
        const paid = {
          ...place,
          address: BUDGET,
          logIndex: '0x0',
          topics: encodeEventTopics({ abi, eventName: 'Paid', args: { id, vendor } }),
          data:
            index < 0
              ? '0x'
              : encodeAbiParameters(
                  [{ type: 'uint256' }, { type: 'bytes32' }],
                  [BigInt(index), memo ?? payments[index].memo],
                ),
        };
        const fake = {
          ...paid,
          address: VENDOR,
          data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes32' }], [0n, word(0)]),
        };
        const logs = index < 0 ? [] : forged ? [fake, paid] : [paid];
        return { ...place, status: mined, from: AGENT, to: BUDGET, gasUsed: '0x1', logs };
      }
      case 'eth_call': {
        const { functionName, args } = decodeFunctionData({ abi, data: (params[0] as { data: Hex }).data });
        const record = () => {
          const index = Number((args as unknown[])[1]);
          reads.push(index);
          const p = payments[index];
          return [VENDOR, BigInt(NOW - 100), word(p.amount), p.memo, word(0), releaseAt(index), p.status];
        };
        const result =
          functionName === 'paymentCount'
            ? BigInt(payments.length)
            : functionName === 'MAX_RELEASE_BATCH'
              ? batch
              : functionName === 'isVendor'
                ? (args as unknown[])[1] === VENDOR
                : functionName === 'accountInfo'
                  ? [owner, AGENT, AGENT, false]
                  : record();
        return encodeFunctionResult({ abi, functionName, result });
      }
      default:
        throw new Error(`The fake node does not know ${method}`);
    }
  }

  // The fake SDK keeps the amount readable in the handle, so a test sees what was really encrypted.
  const agent = {
    name: 'agent',
    address: AGENT,
    wallet: { account },
    sdk: {
      encrypt: ({ values }: { values: { value: bigint }[] }) =>
        Promise.resolve({ encryptedValues: [word(values[0].value)], inputProof: '0x' }),
      decryption: {
        decryptValues: (list: { encryptedValue: Hex }[]) =>
          Promise.resolve(Object.fromEntries(list.map((x) => [x.encryptedValue, BigInt(x.encryptedValue)]))),
      },
    },
  } as unknown as import('../scripts/agent-pay.ts').Party;
  const bill = (memo: string, amount = '1000001') => ({ vendor: VENDOR, amount, memo }) as const;
  const log = mock.method(console, 'log', () => undefined);
  const printed = () => log.mock.calls.map((c) => String((c.arguments as unknown[])[0])).join('\n');
  const modelSaysPay = {
    type: 'message',
    role: 'assistant',
    model: 'made-up',
    content: [{ type: 'text', text: JSON.stringify({ decision: 'pay', reason: 'test' }) }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const waiting = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ memo: word(i), amount: 1n, status: PENDING, tx: word(0xe000 + i) }));

  before(async function () {
    const artifact = fs.readFileSync(join(root, 'artifacts/contracts/AgentBudget.sol/AgentBudget.json'), 'utf8');
    abi = (JSON.parse(artifact) as { abi: Abi }).abi;
    mock.method(globalThis, 'fetch', (url: unknown, init: { body: string; headers: Headers }) => {
      if (String(url).startsWith('https://api.anthropic.com')) {
        patience = init.headers.get('x-stainless-timeout');
        return Promise.resolve(Response.json(modelSaysPay));
      }
      const { id, method, params } = JSON.parse(init.body) as { id: number; method: string; params?: unknown[] };
      const reply = () => {
        try {
          return { result: answer(method, params ?? []) };
        } catch (e) {
          return { error: { code: 3, message: (e as Error).message } };
        }
      };
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id, ...reply() }));
    });
    process.env.BSC_TESTNET_RPC_URL = 'http://node.invalid/v2/Not%20a%2Freal%20Key';
    home = mkdtempSync(join(tmpdir(), 'nopeek-home-'));
    put('ignition/deployments/chain-97/deployed_addresses.json', { 'AgentBudgetModule#AgentBudget': BUDGET });
    put('ignition/deployments/chain-97/artifacts/AgentBudgetModule#AgentBudget.json', artifact);
    put('ai.env', 'ANTHROPIC_API_KEY=not-a-key');
    mkdirSync(join(home, 'evidence'));
    const moved = (path: unknown) => {
      const own = relative(root, String(path));
      return /^(evidence|ignition|private|ai\.env)/.test(own) ? join(home, own) : path;
    };
    const touched = ['existsSync', 'mkdirSync', 'readdirSync', 'readFileSync', 'rmSync', 'statSync', 'writeFileSync'];
    for (const name of touched as 'readFileSync'[]) {
      const real = fs[name] as (...args: unknown[]) => unknown;
      mock.method(fs, name, ((path: unknown, ...rest: unknown[]) => real(moved(path), ...rest)) as never);
    }
    syncBuiltinESMExports();
    program = await import('../scripts/agent-pay.ts');
  });
  beforeEach(function () {
    payments = [];
    released = [];
    blocked = [];
    lost = undefined;
    onBlock = () => undefined;
    clock = 0;
    batch = 8n;
    onGas = onCount = onSend = () => undefined;
    forged = false;
    told = {};
    releaseAt = () => BigInt(NOW - 1);
    gas = 21_000n;
    owner = VENDOR;
    mined = '0x1';
    reads = [];
    behind = 0;
    log.mock.resetCalls();
  });
  after(function () {
    mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(home, { recursive: true });
  });

  /** Runs a part of the program and gives back the exit code it asked for, without failing this test file. */
  async function exitCodeOf<T>(run: () => Promise<T>) {
    const before = process.exitCode;
    process.exitCode = undefined;
    try {
      const result = await run();
      return { result, exitCode: process.exitCode as number | undefined };
    } finally {
      process.exitCode = before;
    }
  }
  const release = () => program.releaseDue(agent, 1n);

  void it('pays every bill, reports what was accepted and releases', async function () {
    const bills = [bill('invoice-001'), bill('invoice-002', '7')];
    const { result: run, exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, bills));
    assert.equal(exitCode, undefined);
    assert.deepEqual(
      run.payments.map((p) => [p.index, p.accepted, p.status]),
      [
        [0n, 1000001n, RELEASED],
        [1n, 7n, RELEASED],
      ],
    );
    assert.deepEqual(released, [[0n, 1n]]);
  });

  void it('the same memo twice in one list stops the run before the first payment', async function () {
    await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001'), bill('invoice-001')]), /same memo/);
    assert.deepEqual(payments, []);
  });

  for (const amount of [9007199254740992, '0x1000000', true, ['7'], '1e6', '-1', '18446744073709551616'])
    void it(`the amount ${JSON.stringify(amount)} stops the run before the first payment`, async function () {
      const bills = [bill('invoice-001'), bill('invoice-002', amount as string)];
      await assert.rejects(program.runAgent(agent, 1n, bills), { name: 'ZodError' });
      assert.deepEqual(payments, []);
    });

  void it('the receipt of a transaction that took the place of ours is no proof of payment', async function () {
    payments = [{ ...waiting(1)[0], status: RELEASED }];
    onSend = (_call, hash) => {
      lost = hash;
    };
    await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001')]), /was replaced by/);
  });

  void it('an event of the token that looks like ours does not hide a refused payment', async function () {
    payments = [{ memo: word(1), amount: 777n, status: RELEASED, tx: word(0xe000) }];
    forged = true;
    const decryption = agent.sdk.decryption as unknown as { decryptValues: () => Promise<Record<Hex, bigint>> };
    const overLimit = mock.method(decryption, 'decryptValues', () =>
      Promise.resolve({ [word(777)]: 777n, [word(1000001)]: 0n }),
    );
    const { result, exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    overLimit.mock.restore();
    assert.deepEqual([result.payments[0].index, result.payments[0].accepted, exitCode], [1n, 0n, 1]);
  });

  void it('a payment vetoed during the run is not reported as paid', async function () {
    onBlock = () => {
      for (const p of payments) p.status = VETOED;
    };
    const { result, exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    assert.equal(result.payments[0].status, VETOED);
    assert.equal(exitCode, 1);
    assert.match(printed(), /invoice-001: VETOED.*held amount.*0 means the vendor was paid, do not pay it again/);
    assert.deepEqual(released, []);
  });

  void it('one refused bill among paid ones is reported, and the exit code tells', async function () {
    const decryption = agent.sdk.decryption as unknown as { decryptValues: () => Promise<Record<Hex, bigint>> };
    const overLimit = mock.method(decryption, 'decryptValues', () =>
      Promise.resolve({ [word(1000001)]: 1000001n, [word(7)]: 0n }),
    );
    const bills = [bill('invoice-001'), bill('invoice-002', '7')];
    const { result, exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, bills));
    overLimit.mock.restore();
    assert.deepEqual(
      result.payments.map((p) => p.accepted),
      [1000001n, 0n],
    );
    assert.match(printed(), /invoice-002: REFUSED.*new id.*another node/);
    assert.equal(exitCode, 1);
  });

  void it('an accepted amount that is not the amount of the bill is reported in the first run', async function () {
    const decryption = agent.sdk.decryption as unknown as { decryptValues: () => Promise<Record<Hex, bigint>> };
    const less = mock.method(decryption, 'decryptValues', () => Promise.resolve({ [word(1000001)]: 500000n }));
    const { exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    less.mock.restore();
    assert.equal(exitCode, 1);
    assert.match(printed(), /WARNING.*accepted 500000.*1000001/);
  });

  for (const lie of [{ id: 2n }, { vendor: AGENT }, { memo: word(7) }])
    void it(`a receipt about another ${Object.keys(lie)[0]} is not taken for the payment of the bill`, async function () {
      told = lie;
      await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001')]), /no Paid event for invoice-001/);
    });

  void it('a payment with a status the contract does not have is refused', async function () {
    payments = [{ ...waiting(1)[0], status: 4 }];
    await assert.rejects(release(), /payment 0 has the unknown status 4/);
  });

  void it('a new period between the estimate and the block does not use up the gas: the limit has room, up to a ceiling', async function () {
    gas = 10_000_000n;
    await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')])); // the fake node checks the signed limit
    gas = 10_000_001n;
    await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-002')]), /10000001 gas/);
    assert.equal(payments.length, 1);
  });

  void it('a receipt that does not come in time: the message says that the payment may still arrive', async function () {
    const late = mock.method(program.publicClient, 'waitForTransactionReceipt', () =>
      Promise.reject(new WaitForTransactionReceiptTimeoutError({ hash: word(1) })),
    );
    await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001')]), /may still arrive/);
    late.mock.restore();
  });

  void it('a vendor the token refuses does not stop the release of the others, and the exit code tells', async function () {
    payments = waiting(10);
    blocked = [2n];
    assert.equal((await exitCodeOf(release)).exitCode, 1);
    assert.deepEqual(released.flat(), [0n, 1n, 3n, 4n, 5n, 6n, 7n, 8n, 9n]);
    assert.match(printed(), /NOT RELEASED: payment 2\. .*release reverted/);
    assert.equal(printed().split('NOT RELEASED').length, 2, 'only that one');
  });

  void it('a release that is not on chain in time is reported and not sent again one by one', async function () {
    payments = waiting(10);
    const late = mock.method(program.publicClient, 'waitForTransactionReceipt', () =>
      Promise.reject(new WaitForTransactionReceiptTimeoutError({ hash: word(1) })),
    );
    const { exitCode } = await exitCodeOf(release).finally(() => {
      late.mock.restore();
    });
    assert.equal(exitCode, 1);
    assert.equal(late.mock.callCount(), 1);
    assert.match(printed(), /NOT CONFIRMED: releaseMany .*may still arrive/);
  });

  void it('a payment vetoed just before its release is skipped without an error', async function () {
    payments = waiting(3);
    onSend = (call) => {
      if (call.functionName === 'releaseMany') payments[1].status = VETOED;
    };
    assert.equal((await exitCodeOf(release)).exitCode, undefined);
    assert.deepEqual(released, [[0n], [2n]]);
  });

  void it('a fresh payment that is "not entitled" for a moment is asked again, not left held', async function () {
    const decryption = agent.sdk.decryption as unknown as {
      decryptValues: (list: { encryptedValue: Hex }[]) => unknown;
    };
    const real = decryption.decryptValues;
    let asked = 0;
    const late = mock.method(decryption, 'decryptValues', (list: { encryptedValue: Hex }[]) =>
      ++asked === 1
        ? Promise.reject(new NotEntitledError({ encryptedValue: word(5), contractAddress: BUDGET, account: AGENT }))
        : real(list),
    );
    try {
      const { exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
      assert.equal(exitCode, undefined);
      assert.deepEqual(released, [[0n]]);
    } finally {
      late.mock.restore();
    }
  });

  void it('a node that is behind the one that said the time is up does not leave the money held', async function () {
    let asked = 0;
    onBlock = () => {
      if (payments.length > 0 && ++asked > 1) clock = -30;
    };
    const { exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    assert.equal(exitCode, undefined);
    assert.deepEqual(released, [[0n]]);
  });

  void it('money that is still held after the run is reported, and the exit code tells', async function () {
    payments = waiting(2);
    clock = -30;
    assert.equal((await exitCodeOf(release)).exitCode, 1);
    assert.match(printed(), /STILL HELD: 2 payments/);
    assert.deepEqual(released, []);
  });

  void it('a release time that is no date does not stop the release of the others', async function () {
    payments = waiting(2);
    releaseAt = (index) => (index === 0 ? 2n ** 64n - 1n : BigInt(NOW - 1));
    assert.equal((await exitCodeOf(release)).exitCode, 1);
    assert.match(printed(), /STILL HELD: 1 payments/);
    assert.deepEqual(released, [[1n]]);
  });

  void it('payments that are due are released before new ones are paid and waited for', async function () {
    payments = waiting(1);
    const { exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    assert.deepEqual(released, [[0n], [1n]]);
    assert.equal(exitCode, undefined);
  });

  void it('a payment that a node behind the others leaves out of the release is not reported as done', async function () {
    const { readContract } = program.publicClient;
    const behind = mock.method(program.publicClient, 'readContract', (call: Parameters<typeof readContract>[0]) =>
      call.functionName === 'paymentCount' ? Promise.resolve(0n) : readContract(call),
    );
    const { exitCode } = await exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
    behind.mock.restore();
    assert.equal(exitCode, 1);
    assert.match(printed(), /invoice-001: STILL HELD/);
  });

  void describe('One sender at a time for an agent wallet', function () {
    const lock = () => join(home, 'evidence/ai-sent', `${AGENT}.lock`);
    afterEach(function () {
      rmSync(lock(), { force: true });
    });

    void it('a second program waits until the first one has sent, and does not ask for the nonce before', async function () {
      put(`evidence/ai-sent/${AGENT}.lock`, 'another program');
      let asked = false;
      onCount = () => {
        asked = true;
      };
      onSend = () => {
        assert.ok(existsSync(lock()), 'held until the transaction is out');
      };
      const run = exitCodeOf(() => program.runAgent(agent, 1n, [bill('invoice-001')]));
      await sleep(1500);
      assert.equal(asked, false);
      rmSync(lock());
      await run;
      assert.equal(payments.length, 1);
      assert.equal(existsSync(lock()), false);
    });

    void it('a lock left behind by a crash is explained, and stays for a person to remove', async function () {
      put(`evidence/ai-sent/${AGENT}.lock`, 'a program that was cut off');
      utimesSync(lock(), 1, 1);
      await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001')]), /cut off.*delete/s);
      assert.deepEqual(payments, []);
      assert.ok(existsSync(lock()));
    });

    void it('a lock dated in the future, after the computer clock was set back, is not waited for', async function () {
      put(`evidence/ai-sent/${AGENT}.lock`, 'a program that was cut off');
      utimesSync(lock(), 1, Date.now() / 1000 + 3600);
      await assert.rejects(program.runAgent(agent, 1n, [bill('invoice-001')]), /cut off.*delete/s);
    });
  });

  void it('a node that says a batch has room for 0 payments does not start an endless loop', async function () {
    payments = waiting(1);
    batch = 0n;
    await assert.rejects(release(), /MAX_RELEASE_BATCH/);
  });

  void describe('A bill list from the command line', function () {
    let dir: string; // the notes of what was sent, kept between runs
    const listOf = (bills: unknown[]) => ({ contract: BUDGET, accountId: '1', bills });
    const pay = (bills: unknown[]) => program.payList(agent, 1n, listOf(bills), dir);
    const run = (bills: unknown[]) => exitCodeOf(() => pay(bills));
    const memos = () => payments.map((p) => Buffer.from(p.memo.slice(2), 'hex').toString().replaceAll('\0', ''));
    beforeEach(function () {
      dir = mkdtempSync(join(tmpdir(), 'pay-list-'));
    });
    afterEach(function () {
      rmSync(dir, { recursive: true });
    });

    void it('the same list again pays only what is new', async function () {
      await run([bill('invoice-001'), bill('invoice-002')]);
      const { exitCode } = await run([bill('invoice-001'), bill('invoice-002'), bill('invoice-003')]);
      assert.equal(exitCode, undefined);
      assert.deepEqual(memos(), ['invoice-001', 'invoice-002', 'invoice-003']);
      assert.match(printed(), /invoice-001 is already on chain as payment 0/);
    });

    void it('one vendor outside the allowlist at the end: nothing is paid', async function () {
      const stranger = { ...bill('invoice-002'), vendor: AGENT };
      await assert.rejects(pay([bill('invoice-001'), stranger]), /not an allowed vendor/);
      assert.deepEqual(payments, []);
    });

    void it('a list for another contract or account, or one that names none, is not paid', async function () {
      const bills = [bill('invoice-001')];
      for (const list of [
        { ...listOf(bills), contract: VENDOR },
        { ...listOf(bills), accountId: '2' },
      ])
        await assert.rejects(program.payList(agent, 1n, list, dir), /nothing is paid/);
      await assert.rejects(program.payList(agent, 1n, bills, dir), /names its contract and accountId/);
      assert.deepEqual(payments, []);
    });

    void it('the old payments of the account are not read again for every bill', async function () {
      payments = waiting(1).map((p) => ({ ...p, status: RELEASED }));
      await run([bill('invoice-001'), bill('invoice-002'), bill('invoice-003')]);
      assert.equal(payments.length, 4);
      assert.equal(reads.filter((index) => index === 0).length, 3, 'at the start and in the two release steps');
    });

    void it('a run that broke halfway: the next ones pay only what was never signed, and warn', async function () {
      onSend = () => {
        if (payments.length === 1) throw new Error('node down');
      };
      const list = [bill('invoice-001'), bill('invoice-002')];
      await assert.rejects(pay(list), /node down/);
      onSend = () => undefined;
      for (const next of [[...list, bill('invoice-003')], [bill('invoice-new-id')]]) {
        log.mock.resetCalls();
        assert.equal((await run(next)).exitCode, 1);
        assert.match(printed(), /invoice-002 was signed before but is not on chain.*Do not pay it under a new id/);
      }
      assert.deepEqual(memos(), ['invoice-001', 'invoice-003', 'invoice-new-id']);
    });

    for (const [what, happens] of [
      [
        'the reply to the sent payment is lost',
        () => {
          onSend = () => {
            throw new Error('connection lost');
          };
        },
      ],
      [
        'the node says that the payment failed',
        () => {
          mined = '0x0';
        },
      ],
    ] as const)
      void it(`${what}: the first message warns against a new id, and the bill is not sent again`, async function () {
        happens();
        await assert.rejects(pay([bill('invoice-001')]), /invoice-001 was signed.*may still arrive.*new id/s);
        payments = [];
        mined = '0x1';
        onSend = () => undefined;
        assert.equal((await run([bill('invoice-001')])).exitCode, 1);
        assert.deepEqual(memos(), []);
      });

    void it('a payment that cannot be sent leaves no note: the next run pays it', async function () {
      const no = () => {
        throw new Error('busy');
      };
      onGas = no;
      await assert.rejects(pay([bill('invoice-001')]), /busy/);
      onGas = () => undefined;
      onCount = no;
      await assert.rejects(pay([bill('invoice-001')]), /busy/);
      onCount = () => undefined;
      await run([bill('invoice-001')]);
      assert.deepEqual(memos(), ['invoice-001']);
    });

    void it('after a change of the agent key: old payments are reported as unreadable, new bills are paid', async function () {
      await run([bill('invoice-001', '5'), bill('invoice-002', '6')]);
      const decryption = agent.sdk.decryption as unknown as {
        decryptValues: (list: { encryptedValue: Hex }[]) => unknown;
      };
      const real = decryption.decryptValues;
      const denied = mock.method(decryption, 'decryptValues', (list: { encryptedValue: Hex }[]) =>
        list.some((x) => BigInt(x.encryptedValue) === 5n)
          ? Promise.reject(new NotEntitledError({ encryptedValue: word(5), contractAddress: BUDGET, account: AGENT }))
          : real(list),
      );
      const { exitCode } = await run([bill('invoice-001', '5'), bill('invoice-002', '6'), bill('invoice-003')]);
      denied.mock.restore();
      assert.equal(exitCode, 1);
      assert.match(printed(), /PLEASE CHECK.*invoice-001 is already on chain.*cannot read/);
      assert.match(printed(), /invoice-002 is already on chain as payment 1, status released, accepted 6/);
      assert.deepEqual(memos(), ['invoice-001', 'invoice-002', 'invoice-003']);
    });

    void it('a memo used before with another amount or vendor is not reported as paid', async function () {
      await run([bill('invoice-001')]);
      for (const other of [{ amount: '999' }, { vendor: AGENT }]) {
        const { exitCode } = await run([{ ...bill('invoice-001'), ...other }]);
        assert.equal(exitCode, 1);
        assert.match(printed(), /NOT THIS BILL: invoice-001/);
      }
      assert.equal(payments.length, 1);
    });

    void it('a bill vetoed in an earlier run: it says that the vendor may have the money, and does not send it again', async function () {
      await run([bill('invoice-001')]);
      payments[0].status = VETOED;
      assert.equal((await run([bill('invoice-001')])).exitCode, 1);
      assert.match(printed(), /VETOED.*: invoice-001.*held amount.*0 means the vendor was paid, do not pay it again/);
      assert.doesNotMatch(printed(), /NOT PAID|nothing was paid/);
      assert.equal(payments.length, 1);
    });

    void it('a bill refused in an earlier run: check with another node or the owner before it gets a new id', async function () {
      await run([bill('invoice-001')]);
      payments[0].amount = 0n;
      assert.equal((await run([bill('invoice-001')])).exitCode, 1);
      assert.match(printed(), /REFUSED, nothing was paid: invoice-001.*new id.*another node.*owner/);
    });
  });

  void it("does not start next to the owner's key: whoever gets into the agent would have both", async function () {
    process.env.OWNER_PRIVATE_KEY = word(2);
    try {
      await assert.rejects(program.agentAlone(1n), /The owner's key is in the settings/);
    } finally {
      delete process.env.OWNER_PRIVATE_KEY;
    }
  });

  void it('does not start when the agent wallet owns the account', async function () {
    process.env.AGENT_PRIVATE_KEY = word(1);
    owner = AGENT;
    try {
      await assert.rejects(program.agentAlone(1n), /The agent wallet is the owner of account 1/);
    } finally {
      delete process.env.AGENT_PRIVATE_KEY;
    }
  });

  void it('a key that the provider quotes decoded or in capitals is not printed', function () {
    for (const quoted of ['Not a/real Key', 'NOT%20A%2FREAL%20KEY', 'not%20a%2Freal%20key'])
      assert.equal(program.withoutRpc(`Invalid key: ${quoted}.`), 'Invalid key: [RPC].');
  });

  void describe('The agent with judgement (scripts/agent-ai.ts)', function () {
    let runs = 0;
    /** Runs the program as if it was started with these arguments. */
    async function start(...args: string[]) {
      const { argv } = process;
      process.argv = [...argv.slice(0, 2), ...args];
      try {
        return await exitCodeOf(() => import(`../scripts/agent-ai.ts?run=${String(++runs)}`) as Promise<unknown>);
      } finally {
        process.argv = argv;
      }
    }
    let closed: { mock: { callCount: () => number; resetCalls: () => void } };
    before(function () {
      process.env.AGENT_PRIVATE_KEY = word(1);
      const { sdk } = program.party('agent');
      const decryption = Object.getPrototypeOf(sdk.decryption) as typeof sdk.decryption;
      sdk.terminate();
      mock.method(ZamaSDK.prototype, 'encrypt', agent.sdk.encrypt.bind(agent.sdk));
      mock.method(decryption, 'decryptValues', agent.sdk.decryption.decryptValues.bind(agent.sdk.decryption));
      closed = mock.method(ZamaSDK.prototype, 'terminate');
    });
    beforeEach(function () {
      closed.mock.resetCalls();
      const lists = [VENDOR, AGENT, VENDOR].map((vendor, i) => ({ vendor, item: `item ${String(i)}`, amount: '7' }));
      const purchases = lists.map(({ amount, ...p }, i) => ({
        ...p,
        id: `po-${String(i)}`,
        agreedAmount: amount,
        ordered: '2026-12-01',
      }));
      const inbox = lists.map((b, i) => ({ ...b, memo: `ref-${String(i)}`, invoice: '1', issued: 'today', note: '' }));
      put('private/purchases.json', { contract: BUDGET, accountId: '1', purchases });
      put('private/inbox.json', inbox);
    });
    after(function () {
      delete process.env.AGENT_PRIVATE_KEY;
    });

    void it('a vendor who is no longer allowed makes only that bill NOT PAID', async function () {
      const { exitCode } = await start('1');
      assert.equal(exitCode, 1);
      assert.deepEqual(
        payments.map((p) => p.memo),
        ['po-0', 'po-2'].map((memo) => stringToHex(memo, { size: 32 })),
      );
      assert.match(printed(), /NOT PAID.*po-1: .*is not an allowed vendor/);
      assert.equal(patience, '120');
      assert.equal(closed.mock.callCount(), 1);
    });

    void it('a purchase that was signed before but is not on chain is not paid, the others are', async function () {
      put(`evidence/ai-sent/${BUDGET}-1/po-2.json`, {});
      const { exitCode } = await start('1');
      rmSync(join(home, `evidence/ai-sent/${BUDGET}-1/po-2.json`));
      assert.equal(exitCode, 1);
      assert.match(printed(), /po-2 was signed before but is not on chain/);
      assert.ok(!payments.some((p) => p.memo === stringToHex('po-2', { size: 32 })));
    });

    void it('the SDK is closed when a payment fails', async function () {
      rmSync(join(home, `evidence/ai-sent/${BUDGET}-1`), { recursive: true });
      onGas = () => {
        throw new Error('busy');
      };
      await assert.rejects(start('1'), /busy/);
      assert.equal(closed.mock.callCount(), 1);
    });

    void it('without private/ nothing is paid, unless the sample lists are asked for', async function () {
      rmSync(join(home, 'private'), { recursive: true });
      await assert.rejects(start('1'), /no private folder.*--sample/s);
      await assert.rejects(start('1', '--sample'), /purchases.json is for the contract 0x4B6b/);
      assert.deepEqual(payments, []);
    });
  });

  void describe('For any AI agent (scripts/mcp.ts)', function () {
    const RECIPIENT = VENDOR;
    let billId: (invoice: string, recipient: string) => string;
    const idOf = (invoice: string) => billId(invoice, RECIPIENT);
    let call: (method: string, params: object) => Promise<Record<string, unknown>>;
    let close: () => Promise<void>;
    const use = async (name: string, args: object) => {
      const { content, isError } = (await call('tools/call', { name, arguments: args })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: content.map((c) => c.text).join('\n'), isError };
    };
    const dir = () => join(home, `evidence/ai-sent/${BUDGET}-1`);
    beforeEach(async function () {
      rmSync(dir(), { recursive: true, force: true });
      const { paymentServer, billId: made } = await import('../scripts/mcp.ts');
      billId = made;
      const server = paymentServer(agent, 1n);
      const [here, there] = InMemoryTransport.createLinkedPair();
      const waiting = new Map<unknown, (result: Record<string, unknown>) => void>();
      here.onmessage = (message) => {
        const { id, result, error } = message as { id: unknown; result?: Record<string, unknown>; error?: object };
        waiting.get(id)?.(result ?? { error });
      };
      await Promise.all([server.connect(there), here.start()]);
      let last = 0;
      call = (method, params) =>
        new Promise((resolve) => {
          waiting.set(++last, resolve);
          void here.send({ jsonrpc: '2.0', id: last, method, params } as never);
        });
      await call('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      });
      close = () => server.close();
    });
    afterEach(() => close());

    void it('offers paying, looking and releasing, and nothing that belongs to the owner', async function () {
      const { tools } = (await call('tools/list', {})) as { tools: { name: string }[] };
      assert.deepEqual(tools.map((t) => t.name).sort(), ['pay_bill', 'payment_status', 'release_due']);
    });

    void it('pays the amount in whole USDC, encrypted, with an id of its own as the memo', async function () {
      const { text, isError } = await use('pay_bill', {
        invoice_number: 'inv-7',
        recipient: RECIPIENT,
        amount: '12.5',
      });
      assert.ok(!isError, text);
      assert.deepEqual(
        payments.map((p) => [p.amount, p.memo]),
        [[12_500_000n, stringToHex(idOf('inv-7'), { size: 32 })]],
      );
      assert.match(text, /0x[0-9a-f]{64}/);
      assert.match(text, /veto/);
    });

    for (const amount of ['0', '-1', '1e3', '1.0000001', '99999999999999999999', 5])
      void it(`the amount ${JSON.stringify(amount)} is not paid`, async function () {
        const { isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount });
        assert.equal(isError, true);
        assert.deepEqual(payments, []);
      });

    void it('the same invoice is not paid twice, however its number is written', async function () {
      const args = { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' };
      await use('pay_bill', args);
      for (const invoice_number of ['inv-7', 'INV-7', ' Inv 7', 'inv_7', '#INV-7'])
        for (const recipient of [RECIPIENT, RECIPIENT.toLowerCase()]) {
          const { text, isError } = await use('pay_bill', { ...args, invoice_number, recipient });
          assert.equal(isError, true);
          assert.match(text, /already on chain.*compare the amount/);
        }
      assert.equal(payments.length, 1);
    });

    void it('the id of a bill fits on chain, shows the invoice number, and differs by vendor and number', function () {
      const long = 'Helio Compute GmbH / HC-2026-1187 / December';
      for (const invoice of ['7', long, '發票 12', 'é7'])
        assert.match(billId(invoice, RECIPIENT), /^[a-z0-9_-]{1,32}$/);
      assert.match(idOf('HC-2026-1187'), /^hc20261187-/);
      const ids = [
        idOf('7'),
        billId('7', AGENT),
        idOf('8'),
        idOf(long),
        idOf(long + ' 2'),
        idOf('發票 12'),
        idOf('收據 12'),
      ];
      assert.equal(new Set(ids).size, ids.length);
    });

    void it('an invoice number without letters or digits is not paid', async function () {
      assert.equal((await use('pay_bill', { invoice_number: ' - ', recipient: RECIPIENT, amount: '1' })).isError, true);
      assert.deepEqual(payments, []);
    });

    void it('a payment that was signed but is not on chain is not sent again', async function () {
      put(`evidence/ai-sent/${BUDGET}-1/${idOf('inv-7')}.json`, {});
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.equal(isError, true);
      assert.match(text, /may still arrive/);
      assert.deepEqual(payments, []);
    });

    void it('a recipient outside the allowlist is not paid', async function () {
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: AGENT, amount: '1' });
      assert.equal(isError, true);
      assert.match(text, /not an allowed vendor/);
      assert.deepEqual(payments, []);
    });

    void it('a bill sent twice at once is paid once, and the second answer says that it may still arrive', async function () {
      // The other call signs while this one asks for the gas.
      onGas = () => {
        put(`evidence/ai-sent/${BUDGET}-1/${idOf('inv-7')}.json`, {});
      };
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.equal(isError, true);
      assert.match(text, /was signed .*may still arrive: do not pay it under a new/);
      assert.deepEqual(payments, []);
    });

    void it('a signed payment that is not on chain is not reported as unknown', async function () {
      put(`evidence/ai-sent/${BUDGET}-1/${idOf('inv-8')}.json`, {});
      const { text, isError } = await use('payment_status', { invoice_number: 'inv-8', recipient: RECIPIENT });
      assert.equal(isError, true);
      assert.match(text, /may still arrive.*other invoice number/);
    });

    for (const [name, status, says] of [
      ['paid without a hold policy', 0, /paid at once/],
      ['waiting', PENDING, /[Ee]ither.*reached the vendor.*or it waits.*20.*cannot tell which.*not from the amount/s],
      ['released', RELEASED, /Only the vendor can tell/],
      ['vetoed', VETOED, /may have the money already.*do not pay it again/s],
    ] as const)
      void it(`says what a payment is that is ${name}`, async function () {
        payments = [{ memo: stringToHex(idOf('inv-7'), { size: 32 }), amount: 5_000_000n, status, tx: word(0xe000) }];
        const { text } = await use('payment_status', { invoice_number: 'inv-7', recipient: RECIPIENT });
        assert.match(text, says);
        assert.match(text, /5 USDC/);
        assert.doesNotMatch(text, /small amount/); // the threshold can count a whole day: 3 USDC can be what waits
        if (status !== PENDING) assert.doesNotMatch(text, /until/);
      });

    void it('a payment that moved nothing: do not try smaller amounts, tell the owner', async function () {
      payments = [{ memo: stringToHex(idOf('inv-7'), { size: 32 }), amount: 0n, status: PENDING, tx: word(0xe000) }];
      const { text } = await use('payment_status', { invoice_number: 'inv-7', recipient: RECIPIENT });
      assert.match(text, /Nothing was paid.*cannot tell which.*smaller.*[Tt]ell the owner/s);
    });

    void it('an amount that cannot be read yet: nothing is said that may be false', async function () {
      const decryption = agent.sdk.decryption as unknown as { decryptValues: () => Promise<never> };
      payments = [{ memo: stringToHex(idOf('inv-7'), { size: 32 }), amount: 0n, status: 0, tx: word(0xe000) }];
      const down = mock.method(decryption, 'decryptValues', () => Promise.reject(new Error('busy')));
      const later = await use('payment_status', { invoice_number: 'inv-7', recipient: RECIPIENT });
      down.mock.mockImplementation(() =>
        Promise.reject(new NotEntitledError({ encryptedValue: word(5), contractAddress: BUDGET, account: AGENT })),
      );
      const never = await use('payment_status', { invoice_number: 'inv-7', recipient: RECIPIENT });
      down.mock.restore();
      assert.match(later.text, /cannot be read yet.*If it was accepted, it was paid at once/s);
      assert.match(never.text, /ask the owner/);
      for (const { text } of [later, never]) assert.doesNotMatch(text, /It was paid at once/);
    });

    void it('a transaction that failed on chain: another node has to confirm it, and nobody talks of a list', async function () {
      mined = '0x0';
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.equal(isError, true);
      assert.match(text, /do not pay it under a new id/);
      assert.doesNotMatch(text, /list/);
    });

    void it('the lock is held for the new payments only, not while the whole history is read', async function () {
      payments = waiting(50);
      await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.equal(reads.length, 50);
    });

    void it('a payment that was stopped before sending does not make the next one take a used number', async function () {
      await use('pay_bill', { invoice_number: 'inv-1', recipient: RECIPIENT, amount: '1' });
      onGas = () => {
        put(`evidence/ai-sent/${BUDGET}-1/${idOf('inv-2')}.json`, {});
      };
      await use('pay_bill', { invoice_number: 'inv-2', recipient: RECIPIENT, amount: '1' }); // stopped by the note
      onGas = () => undefined;
      behind = 1; // the node that answers has not seen the first one yet
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-3', recipient: RECIPIENT, amount: '1' });
      assert.ok(!isError, text);
      assert.equal(payments.length, 2);
    });

    void it('a payment that cannot be released is named, not hidden behind "nothing is due"', async function () {
      payments = waiting(2);
      blocked = [1n];
      const { text, isError } = await use('release_due', {});
      assert.equal(isError, true);
      assert.match(text, /Released: 0\..*Not released.*: 1\./s);
      assert.doesNotMatch(text, /nothing is due/);
    });

    void it('an error does not show the model the folders of this computer', async function () {
      onGas = () => {
        throw new Error(`cannot open ${join(root, 'evidence', 'x.lock')}`);
      };
      const { text } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.match(text, /cannot open/);
      assert.ok(!text.includes(root), text);
      onGas = () => {
        const url = `file:///${root.replaceAll('\\', '/')}/node_modules/x.js`;
        throw new Error(`cannot open ${url} ${root.toLowerCase()} ${join(homedir(), 'AppData')}`);
      };
      const other = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.doesNotMatch(other.text, new RegExp(basename(homedir()), 'i'));
      assert.doesNotMatch(other.text, /zama/i);
    });

    void it('the reason of a failure reaches the model, the signed transaction does not', async function () {
      onSend = () => {
        throw new Error('replacement transaction underpriced');
      };
      const { text } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.match(text, /underpriced/);
      assert.doesNotMatch(text, /0xf[0-9a-f]{60}/);
    });

    void it('a transaction the node dropped does not block the ones after it', async function () {
      onSend = (_call, hash) => {
        lost = hash;
        nonce--; // the node takes it and forgets it
      };
      const late = mock.method(program.publicClient, 'waitForTransactionReceipt', () =>
        Promise.reject(new WaitForTransactionReceiptTimeoutError({ hash: word(1) })),
      );
      const first = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      late.mock.restore();
      assert.match(first.text, /may still arrive/);
      [onSend, lost] = [() => undefined, undefined];
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-8', recipient: RECIPIENT, amount: '1' });
      assert.ok(!isError, text); // the fake node checks that no number is left out
    });

    void it('an error does not tell the model the address of the node, which can contain a key', async function () {
      onGas = () => {
        throw new Error(`busy ${String(process.env.BSC_TESTNET_RPC_URL)}`);
      };
      const { text, isError } = await use('pay_bill', { invoice_number: 'inv-7', recipient: RECIPIENT, amount: '1' });
      assert.equal(isError, true);
      assert.match(text, /busy/);
      assert.doesNotMatch(text, /real/);
    });

    void it('tells the agent that the owner vetoed', async function () {
      payments = [
        { memo: stringToHex(idOf('inv-7'), { size: 32 }), amount: 40_000_000n, status: VETOED, tx: word(0xe000) },
      ];
      const { text } = await use('payment_status', { invoice_number: 'inv-7', recipient: RECIPIENT });
      assert.match(text, /vetoed/);
      assert.match((await use('payment_status', { invoice_number: 'inv-8', recipient: RECIPIENT })).text, /no payment/);
    });

    void it('releases what is due', async function () {
      payments = waiting(2);
      const { isError } = await use('release_due', {});
      assert.ok(!isError);
      assert.deepEqual(released, [[0n, 1n]]);
    });
  });

  void describe('From the command line', function () {
    // Loaded before the program: a made-up deployment record, and a node that answers the chain id only.
    const started = (
      args: string[],
      record: 'there' | 'missing' = 'there',
      {
        script = 'agent-pay.ts',
        more = '',
        ...rest
      }: { script?: string; more?: string; env?: object; input?: string } = {},
    ) => {
      const artifact = join(root, 'artifacts/contracts/AgentBudget.sol/AgentBudget.json');
      const preload = `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const [exists, read] = [fs.existsSync, fs.readFileSync];
        fs.existsSync = (path) => String(path).includes('chain-97') ? ${String(record === 'there')} : exists(path);
        fs.readFileSync = (path, ...rest) =>
          String(path).endsWith('deployed_addresses.json')
            ? '{"AgentBudgetModule#AgentBudget":"${BUDGET}"}'
            : read(String(path).endsWith('AgentBudgetModule#AgentBudget.json') ? ${JSON.stringify(artifact)} : path, ...rest);
        syncBuiltinESMExports();
        globalThis.fetch = async (url, { body }) =>
          Response.json({ jsonrpc: '2.0', id: JSON.parse(body).id, result: '0x61' });
        ${more}`;
      return spawnSync(
        process.execPath,
        ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, join(root, 'scripts', script), ...args],
        {
          cwd: tmpdir(), // no .env here
          input: rest.input,
          env: { SystemRoot: process.env.SystemRoot, BSC_TESTNET_RPC_URL: 'http://127.0.0.1:9', ...rest.env },
          encoding: 'utf8',
          timeout: 60_000,
        },
      );
    };

    for (const args of [
      ['1', 'bills.json', '--decide-only'],
      ['0x1', 'bills.json'],
    ])
      void it(`${args.join(' ')} pays nothing and shows how to start it`, function () {
        const { status, stderr } = started(args);
        assert.equal(status, 1);
        assert.match(stderr, /Error: Usage: node scripts\/agent-pay\.ts/);
      });

    void it('the MCP server writes only the protocol to stdout and ends when the AI app closes it', function () {
      const hello = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      };
      const { status, stdout, stderr } = started(['1'], 'there', {
        script: 'mcp.ts',
        env: { AGENT_PRIVATE_KEY: word(1) }, // made up
        input: JSON.stringify(hello) + '\n',
        // The node tells the owner, and something in a library talks: once now, once when the server runs.
        more: `
          globalThis.fetch = async (url, { body }) => {
            const { id, method } = JSON.parse(body);
            const owner = '0x' + '${VENDOR.slice(2)}'.padStart(64, '0');
            return Response.json({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x61' : owner + owner.slice(2).repeat(3).replace(/./g, '0') });
          };
          process.stdin.once('data', () => { console.info('noise'); process.stdout.write('more noise\\n'); });`,
      });
      assert.equal(status, 0, stderr);
      const lines = stdout.trim().split('\n');
      assert.deepEqual(
        lines.map((line) => (JSON.parse(line) as { id: number }).id),
        [1],
      );
      assert.match(stderr, /noise/);
    });

    void it('all pipes of the MCP server close while it writes: it does not crash', function () {
      const env = { AGENT_PRIVATE_KEY: word(1) };
      // The AI app dies: writing to stdout and stderr fails from now on.
      const more = `
          globalThis.fetch = async (url, { body }) => {
            const { id, method } = JSON.parse(body);
            const owner = '0x' + '${VENDOR.slice(2)}'.padStart(64, '0');
            return Response.json({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x61' : owner + '0'.repeat(192) });
          };
          process.stdin.once('end', () => {
            console.log('x');
            for (const s of [process.stdout, process.stderr]) s.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
          });`;
      const { status, stderr } = started(['1'], 'there', { script: 'mcp.ts', env, input: '\n', more });
      assert.equal(status, 0, stderr);
    });

    void it('the MCP server does not start with the key of the owner', function () {
      const env = { AGENT_PRIVATE_KEY: word(1), OWNER_PRIVATE_KEY: word(2) };
      const { status, stdout, stderr } = started(['1'], 'there', { script: 'mcp.ts', env });
      assert.equal(status, 1);
      assert.match(stderr, /owner's key is in the settings/);
      assert.equal(stdout, '');
    });

    void it('a missing line in the settings: it names the file that it looked for', function () {
      const env = { DOTENV_CONFIG_PATH: 'agent.env' }; // not there, for example because Windows saved agent.env.txt
      assert.match(
        started(['1'], 'there', { script: 'mcp.ts', env }).stderr,
        /Missing AGENT_PRIVATE_KEY in agent\.env/,
      );
      const noRpc = { ...env, BSC_TESTNET_RPC_URL: '' };
      assert.match(started(['1'], 'there', { env: noRpc }).stderr, /Missing BSC_TESTNET_RPC_URL in agent\.env/);
    });

    void it("without the record of the deployment it says what to copy, and not to bring the owner's key", function () {
      const { status, stderr } = started(['1', 'bills.json'], 'missing');
      assert.equal(status, 1);
      assert.match(
        stderr,
        /ignition\/deployments\/chain-97 from the computer that deployed.*owner's key.*git restore ignition/s,
      );
    });
  });

  void it('a key that the provider quotes without the rest of the address is not printed', function () {
    const preload = `globalThis.fetch = async () => { throw new Error('Invalid API key: NOT-A-REAL-KEY \\u001b[2J'); };`;
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, join(root, 'scripts/agent-pay.ts'), '1'],
      {
        cwd: tmpdir(), // no .env here
        env: { SystemRoot: process.env.SystemRoot, BSC_TESTNET_RPC_URL: 'http://127.0.0.1:9/v2/NOT-A-REAL-KEY' },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    assert.equal(status, 1);
    assert.match(stderr, /Invalid API key/);
    assert.doesNotMatch(stdout + stderr, /NOT-A-REAL-KEY/);
    assert.ok(!(stdout + stderr).includes('\u001b'), 'a node cannot clear the screen');
  });

  void it('an RPC error does not print the RPC address, which can contain a key', function () {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'scripts/agent-pay.ts'), '1'], {
      cwd: tmpdir(), // no .env here
      env: { SystemRoot: process.env.SystemRoot, BSC_TESTNET_RPC_URL: 'http://127.0.0.1:9/v2/NOT-A-REAL-KEY' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(status, 1);
    assert.doesNotMatch(stdout + stderr, /NOT-A-REAL-KEY/);
    assert.match(stderr, /URL: \[RPC\]/);
  });

  void it('an RPC error of the testnet run does not print the RPC address either', function () {
    // Loaded before the program: made-up wallets pass, nothing is written, and the node answers the chain id only.
    const artifact = join(root, 'artifacts/contracts/AgentBudget.sol/AgentBudget.json');
    const preload = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      assert.equal = () => undefined;
      fs.writeFileSync = (_path, text) => console.log(String(text));
      const [exists, read] = [fs.existsSync, fs.readFileSync];
      fs.existsSync = (path) => String(path).includes('chain-97') || exists(path);
      fs.readFileSync = (path, ...rest) =>
        String(path).endsWith('deployed_addresses.json')
          ? '{"AgentBudgetModule#AgentBudget":"${BUDGET}"}'
          : read(String(path).endsWith('AgentBudgetModule#AgentBudget.json') ? ${JSON.stringify(artifact)} : path, ...rest);
      syncBuiltinESMExports();
      globalThis.fetch = async (url, { body }) => {
        const { id, method } = JSON.parse(body);
        const error = { code: -32000, message: 'execution reverted: plan limit for NOT-A-REAL-KEY' };
        return Response.json({ jsonrpc: '2.0', id, ...(method === 'eth_chainId' ? { result: '0x61' } : { error }) });
      };`;
    const wallets = ['OWNER', 'AGENT', 'AUDITOR', 'VENDOR', 'OUTSIDER'];
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, join(root, 'scripts/run-bsc-testnet.ts')],
      {
        cwd: tmpdir(), // no .env here
        env: {
          SystemRoot: process.env.SystemRoot,
          BSC_TESTNET_RPC_URL: 'http://127.0.0.1:9/v2/NOT-A-REAL-KEY',
          ...Object.fromEntries(wallets.map((name, i) => [`${name}_PRIVATE_KEY`, word(i + 1)])),
        },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    assert.equal(status, 1);
    assert.doesNotMatch(stdout + stderr, /NOT-A-REAL-KEY/);
    assert.match(stdout, /"error": ".*plan limit for \[RPC\]/, 'the public evidence file');
  });
});
