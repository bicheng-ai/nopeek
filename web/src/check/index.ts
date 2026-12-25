// "Check it yourself": the visitor reads a payment from the public chain, then tries to open its amount as a stranger.
import { digits } from '../eyes/roles.ts';
import { locale, onLang, remember, t } from '../i18n.ts';
import record from '../record.json' with { type: 'json' };
import './check.css';
import { createFlow } from './flow.ts';

const TICKS = 90;
/** Seconds until it gives up, and until it says that it is slow. */
const WAIT = { reading: { limit: 30, slow: 5 }, trying: { limit: 60, slow: 8 } };

export function startCheck() {
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const stage = $('#stage');
  const select = $<HTMLSelectElement>('#pick');
  const go = $<HTMLButtonElement>('#check-go');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const asked = Number(new URLSearchParams(location.search).get('pay')); // ?pay=3 is payment 3
  const flow = createFlow({
    load: () => import('../chain.ts'), // viem and the Zama SDK: not fetched before the first press
    online: () => navigator.onLine,
    changed,
    reload() {
      remember('pay', String(now.index + 1));
      location.hash = 'check';
      location.reload();
    },
    count: record.payments.length,
    start: record.payments[asked - 1] ? asked - 1 : 2, // a plain paid one: with the vetoed one, NO would mean two things
  });
  const { now } = flow;

  /* ---------- the 64 characters where a number would be ---------- */
  const cells = Array.from({ length: 64 }, () => document.createElement('i'));
  $('#cells').append(...cells);
  let codeRaf = 0;
  function showCode(slowly: boolean) {
    cancelAnimationFrame(codeRaf);
    const code = now.payment?.amountHandle.slice(2);
    $('#dots').hidden = !!code; // five dots stand for a hidden amount, until the chain shows what is really there
    const start = performance.now();
    const step = (time: number) => {
      const upTo = slowly ? ((time - start) / 400) * 64 : 64;
      cells.forEach((c, i) => (c.textContent = code && i < upTo ? code[i]! : ''));
      if (upTo < 64) codeRaf = requestAnimationFrame(step);
    };
    step(start);
  }

  /* ---------- words ---------- */
  let since = 0;
  const seconds = () => Math.floor((performance.now() - since) / 1000);
  function words() {
    const w = t().check;
    const { accepted } = record.payments[now.index]!;
    const nr = now.index + 1;
    const failed = now.phase === 'unavailable' || now.phase === 'readFailed';
    const plain = {
      idle: w.s.idle,
      reading: w.s.reading(nr),
      readFailed: w.s.readFailed,
      read: now.payment?.status === 'released' && accepted === '0' ? w.s.readZero : w.s.read,
      trying: w.s.trying,
      unavailable: w.s.unavailable,
      refused: w.s.refused,
      opened: w.s.opened(digits(now.value ?? 0n)),
    }[now.phase];
    const said = failed && now.offline ? w.s.offline : plain;
    const n = seconds();
    const slow =
      now.phase === 'reading' && n >= WAIT.reading.slow
        ? w.s.readSlow(n)
        : now.phase === 'trying' && n >= WAIT.trying.slow
          ? w.s.trySlow(n)
          : said;
    $('#check-st').textContent = slow;
    if ($('#check-live').textContent !== said) $('#check-live').textContent = said; // read out once, without the seconds
    go.textContent = {
      idle: w.go.read(nr),
      reading: w.go.reading,
      read: w.go.attempt,
      trying: w.go.trying,
      refused: w.go.next,
      opened: w.go.next,
      unavailable: now.needsReload && !now.offline ? w.go.reload : w.go.again,
      readFailed: now.needsReload && !now.offline ? w.go.reload : w.go.again,
    }[now.phase];
    $('#check-note').textContent =
      now.phase === 'refused'
        ? w.n.refused
        : now.phase === 'opened'
          ? w.n.opened
          : failed && now.offline
            ? w.n.connection
            : failed
              ? now.needsReload
                ? w.n.reload
                : w.n.unavailable
              : now.payment
                ? w.n.key
                : w.n.safe;
  }
  /** What the chain answered. Every word of it comes from the live reading, not from the record. */
  function facts() {
    const w = t().check;
    const p = now.payment;
    const line = (textContent: string, className = '') =>
      Object.assign(document.createElement('li'), { textContent, className });
    if (!p) return $('#facts').replaceChildren();
    const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
    const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'long', timeZone: 'UTC' }).format(p.paidAt);
    const time = new Intl.DateTimeFormat(locale(), { timeStyle: 'short', timeZone: 'UTC' }).format(p.paidAt);
    const code = line(short(p.amountHandle), 'code');
    code.ariaHidden = 'true'; // the whole of it is read out instead
    $('#facts').replaceChildren(
      line(w.none, 'key'),
      code,
      line(w.code(p.amountHandle), 'sr'),
      line(w.result(p.memo, w.status[p.status])),
      line(w.vendor(short(p.vendor))),
      line(date),
      line(`${time} UTC`),
    );
  }

  /* ---------- picture ---------- */
  let timer = 0;
  function clock() {
    const wait = WAIT[now.phase as 'reading' | 'trying'];
    // One tick is a real part of the waiting time, not a made-up progress.
    const lit = wait ? Math.min(TICKS, Math.floor(((performance.now() - since) / 1000 / wait.limit) * TICKS) + 1) : 0;
    stage.style.setProperty('--lit', String(lit / TICKS));
    if (wait) words();
  }
  function changed() {
    since = performance.now();
    clearInterval(timer);
    const waiting = now.phase === 'reading' || now.phase === 'trying';
    if (waiting) timer = window.setInterval(clock, 250);
    if (now.reason) console.info(now.reason);
    stage.className = `stage ${now.phase}`;
    go.ariaDisabled = String(waiting);
    select.value = String(now.index);
    showCode(now.phase === 'read' && !calm.matches);
    clock();
    words();
    facts();
  }

  /* ---------- events ---------- */
  select.onchange = () => flow.pick(Number(select.value));
  go.onclick = () => void flow.press();
  onLang(() => {
    const w = t().check;
    select.replaceChildren(
      ...record.payments.map(
        (p) => new Option(w.option(p.index + 1, p.outcome === 'vetoed' ? 'vetoed' : 'released'), String(p.index)),
      ),
    );
    select.value = String(now.index);
    words();
    facts();
  });
  changed();
}
