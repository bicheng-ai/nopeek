// A small AgentBudget in memory for owner-flow.test.ts: handles are names of numbers, as on the real chain. What the
// owner's program sends is carried out by the rules of contracts/AgentBudget.sol, as far as this page can see them.
import { stringToHex, type Address, type Hex } from 'viem';
import type { Chain, Wallet } from '../src/owner/flow.ts';
import type { Account, Payment } from '../src/owner/rules.ts';

export const ME: Address = '0x1111111111111111111111111111111111111111';
export const AGENT: Address = '0x2222222222222222222222222222222222222222';
export const SHOP: Address = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2';
const NONE = `0x${'0'.repeat(64)}` as Hex;

export function fakeChain() {
  const numbers = new Map<Hex, bigint>();
  let names = 0;
  const lock = (value: bigint) => {
    const handle = `0x${(++names).toString(16).padStart(64, '0')}` as Hex;
    numbers.set(handle, value);
    return handle;
  };
  const value = (handle: Hex) => numbers.get(handle) ?? 0n;
  const accounts: (Account & { list: Set<Address> })[] = [];
  const own = { usdc: 0n, allowance: 0n, sealed: NONE };

  const world = {
    accounts,
    calls: [] as string[],
    /** Name of a call or step -> the error it ends with. */
    fail: {} as Record<string, unknown>,
    time: 1_000_000,
    gas: 10n ** 18n,
    onChain: true,
    permitted: false,
    /** Handles that Zama cannot decrypt yet. */
    late: new Set<Hex>(),
    /** Runs after a transaction was carried out. */
    after: undefined as ((name: string) => void) | undefined,
    pay(id: bigint, amount: bigint, held: bigint, more: Partial<Payment> = {}) {
      const a = accounts[Number(id) - 1]!;
      a.payments.push({
        index: a.payments.length,
        vendor: SHOP,
        at: world.time,
        memo: stringToHex(`INV-${a.payments.length + 1}`, { size: 32 }),
        amount: lock(amount),
        held: lock(held),
        releaseAt: world.time + a.holdSeconds,
        status: 1,
        ...more,
      });
      a.balance = lock(value(a.balance) - amount);
      a.spent = lock(value(a.spent) + amount);
      return a.payments.at(-1)!;
    },
    opened(owner: Address, agent: Address, auditor: Address) {
      const zero = lock(0n);
      accounts.push({
        id: BigInt(accounts.length + 1),
        owner,
        agent,
        auditor,
        paused: false,
        balance: zero,
        spent: zero,
        perPay: NONE,
        perDay: NONE,
        free: NONE,
        periodSeconds: 0,
        holdSeconds: 0,
        windowSeconds: 0,
        refused: NONE,
        refusalLimit: NONE,
        payments: [],
        vendors: [],
        cash: own,
        time: world.time,
        list: new Set(),
      });
      return accounts.at(-1)!;
    },
    ready() {
      const a = world.opened(ME, AGENT, ME);
      a.list.add(SHOP);
      Object.assign(a, { perPay: lock(50_000_000n), perDay: lock(100_000_000n), free: lock(10_000_000n) });
      Object.assign(a, { periodSeconds: 86400, holdSeconds: 86400, windowSeconds: 86400 });
      Object.assign(a, { refused: lock(0n), refusalLimit: lock(5n), balance: lock(300_000_000n) });
      return a;
    },
  };
  const step = async (name: string) => {
    world.calls.push(name);
    await new Promise((r) => setTimeout(r, 0));
    if (name in world.fail) throw world.fail[name];
  };

  const chain: Chain = {
    async find(owner) {
      await step('find');
      return accounts.filter((a) => a.owner === owner).map((a) => a.id);
    },
    async read(id, _owner, vendors) {
      await step('read');
      const { list, ...a } = accounts[Number(id) - 1]!;
      const known = [...new Set([...vendors, ...a.payments.map((p) => p.vendor)])];
      return structuredClone({ ...a, vendors: known.filter((v) => list.has(v)), cash: own, time: world.time });
    },
    async gas() {
      await step('gas');
      return world.gas;
    },
  };

  const wallet: Wallet = {
    address: ME,
    async onChain() {
      return world.onChain;
    },
    async switchChain() {
      await step('switchChain');
      world.onChain = true;
    },
    async permitted() {
      return world.permitted;
    },
    async permit() {
      await step('permit');
      world.permitted = true;
    },
    async decrypt(handles) {
      await step('decrypt');
      if (handles.some((x) => world.late.has(x.handle))) throw new Error('not ready');
      return new Map(handles.map((x) => [x.handle, value(x.handle)]));
    },
    async encrypt(to, values) {
      await step(`encrypt ${to} ${values.join()}`);
      return { handles: values.map(lock), proof: '0xff' };
    },
    async send(name, args, sent) {
      await step(name);
      sent();
      const a = accounts[Number(args[0]) - 1]!;
      const p = a?.payments[Number(args[1])];
      let id: bigint | undefined;
      const money = (a: Account, add: bigint) => (a.balance = lock(value(a.balance) + add));
      switch (name) {
        case 'openAccount':
          id = world.opened(ME, args[0] as Address, args[1] as Address).id;
          break;
        case 'setVendor':
          a.list[args[2] ? 'add' : 'delete'](args[1] as Address);
          break;
        case 'setPerTxCap':
          a.perPay = args[1] as Hex;
          break;
        case 'setPeriodCap':
          Object.assign(a, { perDay: args[1], periodSeconds: args[3] });
          break;
        case 'setHoldPolicy':
          Object.assign(a, { free: args[1], holdSeconds: args[3], windowSeconds: args[4] });
          break;
        case 'setRefusalLimit':
          Object.assign(a, { refusalLimit: args[1], refused: lock(0n) });
          break;
        case 'setPaused':
          a.paused = args[1] as boolean;
          break;
        case 'setAgent':
          a.agent = args[1] as Address;
          break;
        case 'setAuditor':
          a.auditor = args[1] as Address;
          break;
        case 'mint':
          own.usdc += args[0] as bigint;
          break;
        case 'approve':
          own.allowance = args[0] as bigint;
          break;
        case 'wrap':
          own.usdc -= args[0] as bigint;
          own.allowance -= args[0] as bigint;
          own.sealed = lock(value(own.sealed) + (args[0] as bigint));
          break;
        case 'fund':
          money(a, value(args[1] as Hex));
          own.sealed = lock(value(own.sealed) - value(args[1] as Hex));
          break;
        case 'reclaim':
          if (value(args[1] as Hex) <= value(a.balance)) money(a, -value(args[1] as Hex));
          break;
        case 'veto':
          if (p!.status !== 1) throw Object.assign(new Error('execution reverted'), { name: 'RevertError' });
          p!.status = 3;
          money(a, value(p!.held));
          break;
        case 'shareTotals':
        case 'shareWithAuditor':
          break;
        default:
          throw new Error(`unknown call ${name}`);
      }
      world.after?.(name);
      return { id };
    },
    async forget() {
      await step('forget');
      world.permitted = false;
    },
  };
  return { world, chain, wallet };
}
