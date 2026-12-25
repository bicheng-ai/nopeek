// The steps of "Check it yourself", without the page: read a payment, try to open it, and what each answer means.
// Only tryDecrypt's own "refused" leads to `refused`. Whatever else goes wrong is a failure to get an answer.
import type { DecryptAttempt, readPayment, tryDecrypt } from '../chain.ts';

export type Phase = 'idle' | 'reading' | 'readFailed' | 'read' | 'trying' | 'unavailable' | 'refused' | 'opened';
export type ChainPayment = Awaited<ReturnType<typeof readPayment>>;

interface Options {
  /** Fetches the part of the program that talks to the chain. Called on the first press, not before. */
  load: () => Promise<{ readPayment: typeof readPayment; tryDecrypt: typeof tryDecrypt }>;
  online: () => boolean;
  /** Loads the page again, for the one failure that asking again cannot mend. */
  reload: () => void;
  changed: () => void;
  count: number;
  start: number;
  readLimit?: number;
}
interface Now {
  index: number;
  phase: Phase;
  offline: boolean;
  needsReload: boolean;
  payment?: ChainPayment;
  value?: bigint;
  /** For the console only. */
  reason?: string;
}

export function createFlow({ load, online, reload, changed, count, start, readLimit = 30_000 }: Options) {
  const now: Now = { index: start, phase: 'idle', offline: false, needsReload: false };
  let turn = 0; // an answer to an earlier turn is dropped

  const set = (phase: Phase, more: Partial<Now> = {}) => {
    Object.assign(now, { offline: false, needsReload: false, reason: undefined }, more, { phase });
    changed();
  };
  let partMissing = false; // a file of the page did not download: gone after an update, so asking again cannot mend it
  async function ask<T>(wait: Phase, failed: Phase, question: () => Promise<T>, answered: (answer: T) => void) {
    const mine = ++turn;
    if (!online()) return set(failed, { offline: true });
    set(wait);
    try {
      const answer = await question();
      if (mine === turn) answered(answer);
    } catch (e) {
      if (mine === turn) set(failed, { offline: !online(), needsReload: partMissing, reason: String(e) });
    }
  }
  const read = () =>
    ask(
      'reading',
      'readFailed',
      () => {
        partMissing = false;
        let timer: ReturnType<typeof setTimeout>;
        const limit = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`No answer within ${readLimit / 1000} s`)), readLimit);
        });
        const part = load().catch((e) => {
          partMissing = true;
          throw e;
        });
        const answer = part.then((chain) => chain.readPayment(now.index));
        return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
      },
      (payment) => set('read', { payment }),
    );
  const attempt = () =>
    ask(
      'trying',
      'unavailable',
      async () => (await load()).tryDecrypt(now.payment!.amountHandle),
      (a: DecryptAttempt) => {
        if (a.result === 'refused') set('refused');
        else if (a.result === 'decrypted') set('opened', { value: a.value });
        else set('unavailable', { offline: !online(), needsReload: a.needsReload, reason: a.reason });
      },
    );
  function pick(index: number) {
    turn++;
    set('idle', { index, payment: undefined, value: undefined });
  }

  return {
    now: now as Readonly<Now>,
    pick,
    /** The one button. */
    async press() {
      switch (now.phase) {
        case 'reading':
        case 'trying':
          return;
        case 'idle':
          return read();
        case 'readFailed':
        case 'unavailable':
          if (!now.needsReload) return now.phase === 'readFailed' ? read() : attempt();
          return online() ? reload() : set(now.phase, { offline: true, needsReload: true });
        case 'read':
          return attempt();
        case 'refused':
        case 'opened':
          Object.assign(now, { index: (now.index + 1) % count, payment: undefined, value: undefined });
          return read();
      }
    },
  };
}
