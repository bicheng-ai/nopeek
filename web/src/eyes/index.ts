// "Same twelve payments, different eyes": one eye per payment, open only for those who could open the amount.
import { onLang, remember, t } from '../i18n.ts';
import record from '../record.json' with { type: 'json' };
import './eyes.css';
import { BUDGET, ROLES, digits, share, sight, type Role } from './roles.ts';

const LAST = 9; // the picture strip has ten steps, 0 closed to 9 open
const MS = 320 / LAST; // one step
const COIN = 160; // the coin moves out after the eye opens, and back in before it closes
const HIDDEN = '•••••';

export function startEyes() {
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-role]');
  const asked = new URLSearchParams(location.search).get('as') as Role;
  let role: Role = ROLES.includes(asked) ? asked : ROLES[0]; // the outsider: all shut, so the first press opens eyes

  /* ---------- one eye ---------- */
  const eyes = record.payments.map((p) => {
    const li = document.createElement('li');
    li.innerHTML = `<a target="_blank" rel="noopener" href="${p.payUrl}"><span class="eye"><i class="nr">${p.index + 1}</i><i class="hole"></i><i class="iris"></i><i class="money"></i></span><b></b><span></span></a>`;
    li.classList.toggle('veto', p.outcome === 'vetoed');
    const [iris, money] = li.querySelectorAll<HTMLElement>('.iris, .money') as unknown as [HTMLElement, HTMLElement];
    return {
      p,
      li,
      iris,
      money,
      link: li.querySelector('a')!,
      amount: li.querySelector('b')!,
      state: li.querySelector('a > span:last-child')!,
      step: 0,
      /** What lies behind the lids now, and what should: an amount, or null for nothing to see. */
      has: null as bigint | null,
      want: null as bigint | null,
      from: 0, // no movement before this time
    };
  });
  type Eye = (typeof eyes)[number];
  $('#board').append(...eyes.map((e) => e.li));

  const settled = (e: Eye) => e.has === e.want && e.step === (e.want === null ? 0 : LAST);
  function mount(e: Eye) {
    e.has = e.want;
    if (e.has === null) return;
    e.money.hidden = !e.has; // an open eye with nothing in it: 0 moved
    e.money.classList.toggle('hot', e.p.outcome === 'vetoed');
    e.money.style.setProperty('--size', String(Math.sqrt(Number(e.has) / 40e6))); // the area of the coin is the amount
  }
  function paint(e: Eye) {
    e.iris.style.backgroundPositionX = `${(e.step / LAST) * 100}%`;
    e.money.classList.toggle('out', settled(e) && e.want !== null);
  }
  let raf = 0;
  function tick(now: number) {
    raf = 0;
    let busy = false;
    for (const e of eyes) {
      if (settled(e)) continue;
      busy = true;
      if (now < e.from) continue;
      const closing = e.has !== e.want;
      if (closing && e.money.classList.contains('out')) {
        e.money.classList.remove('out');
        e.from = now + COIN;
        continue;
      }
      e.step += closing ? -1 : 1;
      e.from = Math.max(e.from + MS, now - MS);
      if (closing && e.step <= 0) {
        e.step = 0;
        mount(e);
      }
      paint(e);
    }
    if (busy) raf = requestAnimationFrame(tick);
  }

  /* ---------- the person looking ---------- */
  function words() {
    const w = t().eyes;
    for (const e of eyes) {
      const { amount, state } = sight(role, e.p);
      const gap = state === 'unrecorded'; // not shut to this role, only missing in our record
      e.li.classList.toggle('gap', gap);
      e.amount.textContent = gap ? '?' : amount === null ? HIDDEN : digits(amount);
      e.state.textContent = w.state[state];
      const said = gap ? [] : [amount === null ? w.hidden : digits(amount)];
      e.link.ariaLabel = `${[w.nr(e.p.index + 1), ...said, w.state[state]].join(', ')}. ${w.opens}`;
    }
    $('#told').textContent = w.told[role];
    const b = BUDGET[role];
    $('#left').textContent = b ? w.left(digits(b.left)) : HIDDEN;
    $('#spent').textContent = b ? w.spent(digits(b.spent)) : w.noBudget;
    $('#after').textContent = b ? w.after(b.after) : '';
  }
  function look(next: Role, still = calm.matches) {
    role = next;
    for (const b of buttons) b.ariaPressed = String(b.dataset.role === role);
    const now = performance.now();
    eyes.forEach((e, i) => {
      e.want = sight(role, e.p).amount;
      e.from = Math.max(e.from, now + i * 28); // in the order they were paid
      if (still) {
        mount(e);
        e.step = e.want === null ? 0 : LAST;
      }
      if (settled(e)) paint(e); // also when switched back before the lids moved: the coin was already on its way out
    });
    const b = BUDGET[role];
    $('#budget').classList.toggle('closed', !b);
    if (b) $('#budget').style.setProperty('--level', share(b.left).toFixed(4));
    words();
    if (!raf) raf = requestAnimationFrame(tick);
  }
  for (const b of buttons)
    b.onclick = () => {
      look(b.dataset.role as Role);
      remember('as', role);
    };
  look(role, true);
  onLang(words);
}
