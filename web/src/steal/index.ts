// "Rob our agent": the visitor pays with the agent's stolen key, then sits in the owner's chair and says no. Real
// testnet transactions, no wallet (see desk.ts).
import { locale, onLang, t } from '../i18n.ts';
import record from '../desk.json' with { type: 'json' };
import './steal.css';
import { createSteal, isBusy, type Phase } from './flow.ts';

const KEPT = `nopeek:${record.guestDesk}`; // a payment of another desk is of no use here
const TICKS = 90;
/** Seconds that a step may well take: the white ring is full then. It says the truth about the time, not about the work. */
const USUAL: Partial<Record<Phase, number>> = { locking: 40, sending: 20, opening: 20, stopping: 20 };

export function startSteal() {
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const section = $('#steal');
  const stage = $('#steal-stage');
  const select = $<HTMLSelectElement>('#loot');
  const go = $<HTMLButtonElement>('#steal-go');
  const flow = createSteal({
    load: () => import('../desk.ts'),
    online: () => navigator.onLine,
    reload() {
      location.hash = 'steal';
      location.reload();
    },
    record: () => $('#eyes').scrollIntoView(),
    // Of this tab, and gone with it. Never localStorage: there is a key in it.
    keep: {
      get: () => sessionStorage.getItem(KEPT),
      set: (text) => (text === null ? sessionStorage.removeItem(KEPT) : sessionStorage.setItem(KEPT, text)),
    },
    changed,
    amounts: [5, 40, 60],
    start: 40,
  });
  const { now } = flow;

  let since = 0;
  let timer = 0;
  const seconds = () => Math.floor((performance.now() - since) / 1000);
  function words() {
    const w = t().steal;
    const n = now.amount;
    const blind = now.phase === 'stopped' && !now.known;
    const { go: ask, n: about } = t().check;
    const said = now.offline ? w.s.offline : blind ? w.s.blind : w.s[now.phase](n);
    $('#steal-st').textContent = isBusy(now.phase) && seconds() >= 3 ? `${said} ${w.wait(seconds())}` : said;
    if ($('#steal-live').textContent !== said) $('#steal-live').textContent = said; // read out once, without the seconds
    go.textContent = flow.needsReload() && !now.offline ? ask.reload : w.go[now.phase](n);
    const plain = now.needsReload ? about.reload : w.n[now.phase];
    $('#steal-note').textContent = now.offline ? w.n.offline : blind ? w.n.unread : plain;
  }
  /** What everybody else sees of the same payment. */
  function facts() {
    const w = t().steal;
    if (!now.payTx) return $('#steal-facts').replaceChildren();
    const line = (textContent: string, className = '') =>
      Object.assign(document.createElement('li'), { textContent, className });
    const link = (text: string, tx: string) => {
      const li = document.createElement('li');
      const a = Object.assign(document.createElement('a'), {
        href: `${record.explorer}/tx/${tx}`,
        target: '_blank',
        rel: 'noopener',
        textContent: text,
        ariaLabel: `${text}. ${w.opens}`,
      });
      li.append(a);
      return li;
    };
    const day = new Intl.DateTimeFormat(locale(), { dateStyle: 'long', timeZone: 'UTC' }).format(now.paidAt);
    $('#steal-facts').replaceChildren(
      line(w.others, 'key'),
      line(w.hidden),
      line(day),
      link(w.payment, now.payTx),
      ...(now.vetoTx ? [link(w.veto, now.vetoTx)] : []),
    );
  }
  function clock() {
    const usual = USUAL[now.phase];
    const lit = usual ? Math.min(TICKS, Math.floor(((performance.now() - since) / 1000 / usual) * TICKS) + 1) : 0;
    stage.style.setProperty('--lit', String(lit / TICKS));
    if (usual) words();
  }
  function changed() {
    since = performance.now();
    clearInterval(timer);
    if (isBusy(now.phase)) timer = window.setInterval(clock, 250);
    if (now.reason) console.info(now.reason);
    // The N of the check screen comes with its class `refused`: here it is the visitor's own no.
    stage.className = `stage ${now.phase}${now.phase === 'stopped' ? ' refused' : ''}`;
    $('#took').textContent = now.phase === 'over' ? '0' : String(now.amount);
    go.ariaDisabled = String(isBusy(now.phase));
    go.classList.toggle('hot', ['held', 'unread', 'stopping', 'unstopped'].includes(now.phase));
    select.disabled = flow.locked();
    select.value = String(now.amount);
    clock();
    words();
    facts();
  }

  select.onchange = () => flow.pick(Number(select.value));
  go.onclick = () => void flow.press();
  onLang(() => {
    select.replaceChildren(...[5, 40, 60].map((n) => new Option(t().steal.option(n), String(n))));
    select.value = String(now.amount);
    words();
    facts();
  });
  changed();

  // Encrypting takes longer than all the rest: begin while the visitor reads. Not for a glance, and not on saved data.
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  let dwell = 0;
  new IntersectionObserver(
    ([entry]) => {
      clearTimeout(dwell);
      if (entry!.isIntersecting && !connection?.saveData) dwell = window.setTimeout(() => flow.warm(), 700);
    },
    { threshold: 0.5 },
  ).observe(section);
}
