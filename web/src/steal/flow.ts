// The steps of "Rob our agent", without the page: pay with the stolen key, see what the contract made of it, change
// sides and say no. Every ending comes from what the chain accepted and held, never from the amount that was asked for.
import type { Hex } from 'viem';
import { filePartLost } from '../lost.ts';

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
  | 'missed' // released before the no
  | 'full' // no more payments today
  | 'dry' // the desk has no test gas left, for the payment or for the no
  | 'failed' // the payment
  | 'unsure' // the payment was sent, and nobody answers
  | 'unread' // the result: the no works all the same
  | 'unstopped'; // the no

/** What a payment needs after a reload: its key, and the signed payment until the number of the payment is known. */
export interface Saved {
  key: Hex;
  paying?: unknown;
  index?: number;
}
/** What this tab keeps until nothing is held any more. The key guards test money of this one payment. */
interface Kept {
  phase: 'unsure' | 'unread' | 'held';
  amount: number;
  payTx?: Hex;
  paidAt?: number;
  theft: Saved;
}
/** One payment of one throwaway key. */
export interface Theft {
  /** Done when the amount is encrypted. Every call waits for the same attempt, also after an error with `late: true`. */
  ready: () => Promise<void>;
  /** Throws an error with `full: true` when the desk takes no more payments today. With `dry: true`, as `veto`: no gas.
   *  With `unsure: true`: it may have arrived. Asked again, it pays no second time. `signed`: called before it is sent. */
  pay: (signed: () => void) => Promise<{ index: bigint; tx: Hex }>;
  save: () => Saved;
  open: () => Promise<{ accepted: bigint; held: bigint }>;
  /** Done when the chain says vetoed. Safe to ask again. Throws an error with `missed: true` when it was released, and
   *  with `spent: true` when no no can work any more. */
  veto: () => Promise<Hex | undefined>;
  end: () => void;
}
interface Options {
  /** Fetches the part of the program that talks to the chain. */
  load: () => Promise<{ startTheft: (amount: number, saved?: Saved) => Theft }>;
  online: () => boolean;
  /** Loads the page again, for the one failure that asking again cannot mend. */
  reload: () => void;
  /** Leads to the recorded payments. */
  record: () => void;
  /** Lasts through a reload of this tab. May throw, or hold anything. */
  keep: { get: () => string | null; set: (text: string | null) => void };
  changed: () => void;
  amounts: readonly number[];
  start: number;
}
interface Now {
  amount: number;
  phase: Phase;
  offline: boolean;
  /** A part of the page or of the SDK did not download. */
  needsReload: boolean;
  /** The amounts of this payment were decrypted. Without that a veto is certain, but not what it brought back. */
  known: boolean;
  payTx?: Hex;
  paidAt?: number;
  vetoTx?: Hex;
  /** For the console only. */
  reason?: string;
}

const BUSY: Phase[] = ['locking', 'sending', 'opening', 'stopping'];
export const isBusy = (phase: Phase) => BUSY.includes(phase);
const isLate = (e: unknown) => (e as { late?: boolean }).late === true;

/** Undefined for everything that is not a payment this page has kept. */
function readKept(text: string | null, amounts: readonly number[]): Kept | undefined {
  const kept = JSON.parse(text ?? 'null') as Kept | null;
  if (!kept || !amounts.includes(kept.amount) || !/^0x[0-9a-f]{64}$/.test(kept.theft.key)) return undefined;
  if (kept.phase === 'unsure') return kept.theft.paying ? kept : undefined;
  const paid = /^0x[0-9a-f]{64}$/.test(kept.payTx!) && Number.isSafeInteger(kept.theft.index) && kept.theft.index! >= 0;
  const dated = !isNaN(+new Date(kept.paidAt!));
  return paid && dated && (kept.phase === 'held' || kept.phase === 'unread') ? kept : undefined;
}

export function createSteal({ load, online, reload, record, keep, changed, amounts, start }: Options) {
  const now: Now = { amount: start, phase: 'idle', offline: false, needsReload: false, known: false };
  let saved: Saved | undefined;
  try {
    const kept = readKept(keep.get(), amounts);
    if (kept) {
      const { phase, amount, payTx, paidAt } = kept;
      Object.assign(now, { phase, amount, payTx, paidAt, known: phase === 'held' });
      saved = kept.theft;
    }
  } catch {
    // nothing kept, nothing to come back to
  }
  const write = (kept?: Kept) => {
    try {
      keep.set(kept ? JSON.stringify(kept) : null);
    } catch {
      // a private window: the payment lasts as long as the page
    }
  };
  const remember = (phase: Kept['phase']) => {
    const { amount, payTx, paidAt } = now;
    write({ phase, amount, payTx, paidAt, theft: theft!.save() });
  };
  let theft: Theft | undefined;
  let warming: Promise<void> | undefined;

  const set = (phase: Phase, more: Partial<Now> = {}) => {
    Object.assign(now, { offline: false, needsReload: false, reason: undefined }, more, { phase });
    changed();
  };
  const drop = () => {
    theft?.end();
    theft = warming = saved = undefined;
  };
  /** Nothing is held, or the visitor starts over: the key is of no more use. */
  const forget = () => {
    drop();
    write();
  };
  const locked = () =>
    isBusy(now.phase) || ['held', 'unread', 'unstopped'].includes(now.phase) || (now.phase === 'dry' && !!now.payTx);
  const get = async () => (theft ??= (await load()).startTheft(now.amount, saved));
  /** Runs one step. A step that throws ends in `failed`, a state with a way on. */
  async function step<T>(wait: Phase, failed: Phase, run: () => Promise<T>) {
    if (!online()) return void set(failed, { offline: true });
    set(wait);
    try {
      return { answer: await run() };
    } catch (e) {
      const said = e as Partial<Record<'full' | 'dry' | 'missed' | 'spent' | 'unsure', boolean>>;
      const refused = said.dry ? 'dry' : said.full ? 'full' : said.missed ? 'missed' : said.spent && 'failed';
      const end = refused || (said.unsure && wait === 'sending' ? 'unsure' : failed);
      set(end, { offline: !online(), needsReload: filePartLost(e), reason: String(e) });
    }
  }
  async function begin() {
    await (await get()).ready();
  }
  async function open() {
    const read = await step('opening', 'unread', () => theft!.open());
    if (!read) return;
    const { accepted, held } = read.answer;
    if (held > 0n) remember('held');
    else forget();
    set(held > 0n ? 'held' : accepted > 0n ? 'gone' : 'over', { known: true });
  }
  async function pay() {
    Object.assign(now, { payTx: undefined, paidAt: undefined });
    let late = false; // only the time ran out: the encrypting goes on, and the next press waits for it again
    const ready = await step('locking', 'failed', async () => {
      await warming?.catch(() => undefined);
      await begin().catch((e: unknown) => {
        late = isLate(e);
        throw e;
      });
    });
    if (late) return;
    return ready ? send() : forget();
  }
  async function send() {
    const paid = await step('sending', 'failed', async () => {
      const same = await get().catch((e: Error) => {
        throw Object.assign(e, { unsure: true }); // only after a reload: the payment is on its way, the page part is not
      });
      return same.pay(() => remember('unsure'));
    });
    // What was refused is over: the next try is another payment with another key.
    if (!paid) return now.phase === 'unsure' ? undefined : forget();
    now.payTx = paid.answer.tx;
    now.paidAt = Date.now();
    remember('unread');
    await open();
  }
  async function veto() {
    const vetoed = await step('stopping', 'unstopped', async () => (await get()).veto());
    if (!vetoed) return now.phase === 'dry' ? drop() : now.phase === 'unstopped' ? undefined : forget();
    set('stopped', { vetoTx: vetoed.answer });
    forget();
  }
  /** Not after 'unread': the no works without the missing part. */
  const needsReload = () => now.needsReload && ['failed', 'unsure', 'unstopped'].includes(now.phase);
  const reset = (amount: number) => {
    if (amount !== now.amount || now.phase !== 'idle') forget();
    set('idle', { amount, known: false, payTx: undefined, paidAt: undefined, vetoTx: undefined });
  };

  return {
    now: now as Readonly<Now>,
    /** The amount cannot change: a payment is on its way or held. */
    locked,
    /** Encrypts while the visitor still reads: it takes longer than everything else. Says nothing, also when it fails. */
    warm() {
      if (warming || now.phase !== 'idle' || !online()) return;
      const mine = (warming = begin().catch((e: unknown) => {
        if (warming === mine && !isLate(e)) drop();
      }));
    },
    pick(amount: number) {
      if (!locked() && amounts.includes(amount)) reset(amount);
    },
    needsReload,
    /** The one button. */
    async press() {
      if (needsReload()) return online() ? reload() : set(now.phase, { offline: true, needsReload: true });
      switch (now.phase) {
        case 'failed':
        case 'idle':
        case 'full':
          return pay();
        case 'unsure':
          return online() ? send() : set('unsure', { offline: true });
        case 'dry':
          return record();
        case 'unread':
        case 'held':
        case 'unstopped':
          return veto();
        case 'gone':
        case 'over':
        case 'stopped':
        case 'missed':
          return reset(start);
      }
    },
  };
}
