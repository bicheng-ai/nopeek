// What the first screen says, as plain values: one headline, one line of news, one button. index.ts puts it on the page.
import type { Hex } from 'viem';
import type { t } from '../i18n.ts';
import type { createOwner, Job, Problem, Scene } from './flow.ts';
import { locked, memoText, money, period, same, timeLeft, type Account, type Clear, type unfinished } from './rules.ts';

type Words = ReturnType<typeof t>['owner'];
type Now = ReturnType<typeof createOwner>['now'];
export type Action = 'connect' | 'get' | 'retry' | 'no' | 'unseal' | 'resume' | 'unlock' | 'tell' | 'next' | 'reload';
export type FormName = 'wallets' | 'open' | 'vendor' | 'limits' | 'money';

export interface Screen {
  /** For the look: which picture, and what is large. */
  is: Scene['is'] | 'late' | 'plain';
  /** The number that is the headline, over `h`. */
  amount?: string;
  h: string;
  sub: string;
  /** The payment of the headline: written by the agent, shown in quotes. */
  memo?: string;
  st: string;
  note: string;
  go?: { text: string; do: Action; hot?: true };
  form?: FormName;
  /** The part of the ring that is lit: time left, or how much of the setup is behind. */
  left: number;
}
interface More {
  wallets: number;
  /** A phone or a tablet: an app that is installed there adds no wallet to this browser. */
  phone: boolean;
  /** Payments that need an answer. */
  open: number;
  /** Notifications: not asked, allowed, refused, or not possible here. */
  tells: 'off' | 'on' | 'denied' | 'none';
  /** Since the current step began. */
  seconds: number;
  /** When the account was last read, in words. */
  at: string;
  /** Seconds since then. */
  drift: number;
}

export const DOTS = '•••••';
export const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
/** Width of a number in the headline face, in em, a little generous. */
export const width = (text: string) => Math.max(2.4, [...text].reduce((sum, c) => sum + (/[.,]/.test(c) ? 0.34 : 0.7), 0)); // prettier-ignore

const wrong = ({ job, why, field }: Problem, w: Words) => {
  if (why !== 'field') return w.why[why];
  if (field === 'own') return job === 'vendor' ? w.field.ownVendor : w.field.ownAgent;
  if (field === 'auditor' && job === 'open') return w.field.address;
  return w.field[field!];
};
/** The last word about a job: where it is, what went wrong, or that it is done. '' when there is none. */
export function message(now: Pick<Now, 'busy' | 'problem' | 'done'>, job: Job, seconds: number, w: Words) {
  const { busy, problem, done } = now;
  if (busy?.job === job) {
    const said = busy.at === 'wallet' && busy.of > 1 ? w.st.question(busy.n, busy.of) : w.st[busy.at === 'start' ? 'wallet' : busy.at]; // prettier-ignore
    return busy.at !== 'wallet' && seconds >= 3 ? `${said} ${w.st.wait(seconds)}` : said;
  }
  if (problem?.job === job) return wrong(problem, w);
  return done === job ? w.st.done : '';
}
export const leaves = (releaseAt: number, time: number, words: Words['time'] | Words['short']) => {
  const left = timeLeft(releaseAt, time);
  return left ? words[left.unit](left.n) : words.over;
};

const every = (seconds: number, w: Words) => {
  const p = period(seconds);
  return p && w.short[p.unit](p.n);
};
/** The limits in one line, each with the time it really counts for. */
export function limitsLine(a: Account, say: (handle: Hex) => string, w: Words) {
  const long = (seconds: number) => every(seconds, w);
  const wait = a.holdSeconds % 3600 === 0 ? w.short.h(a.holdSeconds / 3600) : long(a.holdSeconds)!;
  const span = a.windowSeconds === 0 ? '' : long(a.windowSeconds);
  return w.set.limitsNow(say(a.perPay), say(a.perDay), say(a.free), wait, long(a.periodSeconds), span);
}

/** The number in the form keeps the time it counts for. A new number counts for a day (limitCalls). */
export function perDayLabel(a: Account, clear: Clear, typed: string, w: Words) {
  const other = same(a, clear, 'perDay', typed) && every(a.periodSeconds, w);
  return other ? w.set.perEvery(other) : w.set.perDay;
}

const STEPS = ['open', 'vendor', 'limits', 'money'] as const;

export function screen(now: Now, scene: Scene, step: ReturnType<typeof unfinished>, more: More, w: Words): Screen {
  const { account, clear, view } = now;
  const said = (job: Job) => message(now, job, more.seconds, w);
  const plain = { is: 'plain' as const, left: 0, st: '', note: '' };

  if (view === 'start') {
    const words = { ...plain, h: w.h.start, sub: w.sub.start, note: w.n.start, st: said('connect') };
    if (now.problem?.why === 'part') return { ...words, go: { text: w.go.reload, do: 'reload' } };
    if (more.wallets === 0)
      return { ...words, st: w.st.none, note: more.phone ? w.n.getPhone : w.n.get, go: { text: w.go.get, do: 'get' } };
    if (more.wallets > 1) return { ...words, st: words.st || w.st.which, form: 'wallets' };
    return { ...words, go: { text: w.go.connect, do: 'connect' } };
  }
  if (view === 'wait') return { ...plain, h: w.h.wait, sub: now.owner ? w.sub.wait : w.st.wallet };
  if (view === 'wrong' || view === 'lost') {
    const go = { text: view === 'wrong' ? w.go.switch : w.go.retry, do: 'retry' as const };
    return { ...plain, h: w.h[view], sub: w.sub[view], st: now.problem ? wrong(now.problem, w) : '', go };
  }
  if (view === 'open' || view === 'setup') {
    const form = view === 'open' ? 'open' : step!;
    return { ...plain, h: w.h[form], sub: w.sub[form], form, left: STEPS.indexOf(form) / STEPS.length };
  }

  const { payment } = scene;
  const time = account!.time + more.drift;
  const about = payment && { sub: w.to(short(payment.vendor)), memo: memoText(payment.memo) };
  const busy = now.busy?.job;

  if (scene.is === 'held' || scene.is === 'blind') {
    const { at, releaseAt } = payment!;
    const again = now.problem?.job === 'no';
    const readable = scene.is === 'held';
    const shut = now.opening ? w.n.opening : now.partLost ? w.why.part : w.n.blind;
    const why = readable ? (account!.paused ? w.n.heldPaused : w.n.held) : shut;
    return {
      is: scene.is,
      amount: readable ? money(clear.get(payment!.held)!) : DOTS,
      h: readable ? w.h.held : now.opening ? w.h.opening : w.h.blind,
      ...about!,
      st: said('no') || leaves(releaseAt, time, w.time),
      note: now.stale ? w.st.stale(more.at) : why,
      go: { text: busy === 'no' ? w.go.saying : again ? w.go.noAgain : w.go.no, do: 'no', hot: true },
      left: Math.min(1, Math.max(0, (releaseAt - time) / Math.max(1, releaseAt - at))),
    };
  }
  if (scene.is === 'stopped') {
    const { back } = scene;
    const go = { text: more.open > 0 ? w.go.next : w.go.good, do: 'next' as const };
    const end = { ...plain, is: 'stopped' as const, go };
    if (back === undefined) return { ...end, h: w.h.stoppedBlind, sub: w.sub.stoppedBlind };
    if (back === 0n) return { ...end, is: 'late', h: w.h.tooLate, sub: w.sub.tooLate };
    return { ...end, h: w.h.stopped(money(back)), sub: w.sub.stopped(short(payment!.vendor)) };
  }
  const pending = account!.payments.filter((p) => p.status === 1).length;
  const calm = {
    ...plain,
    is: scene.is,
    h: scene.is === 'sealed' ? w.h.sealed : w.h.calm,
    sub: scene.is === 'sealed' ? w.sub.sealed(pending) : account!.payments.length === 0 ? w.sub.first : w.sub.calm,
  };
  const news = now.stale ? w.st.stale(more.at) : w.st.checked(more.at);
  const label = (job: Job, text: string) => (busy === job ? w.go.working : text);
  const read = { st: said('unseal') || w.st.sealed, note: w.n.sealed, go: { text: label('unseal', w.go.unseal), do: 'unseal' as const } }; // prettier-ignore
  if (scene.is === 'sealed') return { ...calm, ...read };
  if (account!.paused)
    return {
      ...calm,
      st: (now.done !== 'pause' && said('pause')) || w.st.paused,
      go: { text: label('pause', w.go.resume), do: 'resume' },
    };
  const tries = locked(account!, clear);
  if (tries !== undefined)
    return { ...calm, st: said('unlock') || w.st.locked(tries), go: { text: label('unlock', w.go.unlock), do: 'unlock' } }; // prettier-ignore
  if (now.sealed) return { ...calm, ...read };
  const note = more.tells === 'on' ? w.n.told : more.tells === 'denied' ? w.n.denied : '';
  return { ...calm, st: news, note, ...(more.tells === 'off' && { go: { text: w.go.tell, do: 'tell' as const } }) };
}
