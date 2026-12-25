// The steps of "Rob our agent", without the page: pay with the stolen key, see what the contract made of it, change
// sides and say no. Every ending comes from what the chain accepted and held, never from the amount that was asked for.
import type { Hex } from 'viem';

export type Phase =
  | 'idle'
  | 'locking' // encrypting on this device
  | 'sending'
  | 'opening' // paid; decrypting what was accepted and held
  | 'held'
  | 'gone' // small: it went through
  | 'over' // over the limit: 0 moved
  | 'stopping'
  | 'stopped'
  | 'full' // no more payments today
  | 'failed' // the payment
  | 'unread' // the result: the no works all the same
  | 'unstopped'; // the no

/** One payment of one throwaway key. */
export interface Theft {
  /** Done when the amount is encrypted. Every call waits for the same attempt. */
  ready: () => Promise<void>;
  /** Throws an error with `full: true` when the desk takes no more payments today. */
  pay: () => Promise<{ index: bigint; tx: Hex }>;
  open: () => Promise<{ accepted: bigint; held: bigint }>;
  /** Done when the chain says vetoed. Safe to ask again. */
  veto: () => Promise<Hex | undefined>;
  end: () => void;
}
interface Options {
  /** Fetches the part of the program that talks to the chain. */
  load: () => Promise<{ startTheft: (amount: number) => Theft }>;
  online: () => boolean;
  changed: () => void;
  amounts: readonly number[];
  start: number;
}
interface Now {
  amount: number;
  phase: Phase;
  offline: boolean;
  /** The amounts of this payment were decrypted. Without that a veto is certain, but not what it brought back. */
  known: boolean;
  payTx?: Hex;
  vetoTx?: Hex;
  /** For the console only. */
  reason?: string;
}

const BUSY: Phase[] = ['locking', 'sending', 'opening', 'stopping'];
export const isBusy = (phase: Phase) => BUSY.includes(phase);

export function createSteal({ load, online, changed, amounts, start }: Options) {
  const now: Now = { amount: start, phase: 'idle', offline: false, known: false };
  let theft: Theft | undefined;
  let warming: Promise<void> | undefined;

  const set = (phase: Phase, more: Partial<Now> = {}) => {
    Object.assign(now, { offline: false, reason: undefined }, more, { phase });
    changed();
  };
  const drop = () => {
    theft?.end();
    theft = warming = undefined;
  };
  /** Runs one step. A step that throws ends in `failed`, a state with a way on. */
  async function step<T>(wait: Phase, failed: Phase, run: () => Promise<T>) {
    if (!online()) return void set(failed, { offline: true });
    set(wait);
    try {
      return { answer: await run() };
    } catch (e) {
      const full = (e as { full?: boolean }).full === true;
      set(full ? 'full' : failed, { offline: !online(), reason: String(e) });
    }
  }
  async function begin() {
    theft ??= (await load()).startTheft(now.amount);
    await theft.ready();
  }
  async function open() {
    const read = await step('opening', 'unread', () => theft!.open());
    if (!read) return;
    const { accepted, held } = read.answer;
    set(held > 0n ? 'held' : accepted > 0n ? 'gone' : 'over', { known: true });
    if (held === 0n) drop();
  }
  async function pay() {
    const locked = await step('locking', 'failed', async () => {
      await warming?.catch(() => undefined);
      await begin();
    });
    const paid = locked && (await step('sending', 'failed', () => theft!.pay()));
    // It may still arrive, so the next try is another payment with another key.
    if (!paid) return drop();
    now.payTx = paid.answer.tx;
    await open();
  }
  async function veto() {
    const vetoed = await step('stopping', 'unstopped', () => theft!.veto());
    if (!vetoed) return;
    set('stopped', { vetoTx: vetoed.answer });
    drop();
  }
  const reset = (amount: number) => {
    if (amount !== now.amount || now.phase !== 'idle') drop();
    set('idle', { amount, known: false, payTx: undefined, vetoTx: undefined });
  };

  return {
    now: now as Readonly<Now>,
    /** Encrypts while the visitor still reads: it takes longer than everything else. Says nothing, also when it fails. */
    warm() {
      if (warming || now.phase !== 'idle' || !online()) return;
      const mine = (warming = begin().catch(() => {
        if (warming === mine) drop();
      }));
    },
    pick(amount: number) {
      if (isBusy(now.phase) || ['held', 'unread', 'unstopped'].includes(now.phase) || !amounts.includes(amount)) return;
      reset(amount);
    },
    /** The one button. */
    async press() {
      switch (now.phase) {
        case 'idle':
        case 'failed':
        case 'full':
          return pay();
        case 'unread':
        case 'held':
        case 'unstopped':
          return veto();
        case 'gone':
        case 'over':
        case 'stopped':
          return reset(start);
      }
    },
  };
}
