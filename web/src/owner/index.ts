// The owner's page: draws what flow.ts knows and passes on what the person does. Everything that comes from the chain or
// from a wallet is written by strangers and goes in as text, never as HTML.
import { locale, onLang, t } from '../i18n.ts';
import desk from '../desk.json' with { type: 'json' };
import record from '../record.json' with { type: 'json' };
import '../check/check.css';
import './owner.css';
import { createOwner, type Job, type Kept, type Problem } from './flow.ts';
import { judge, mcpConfig, memoText, money, triesUntilLock, type Payment } from './rules.ts';
import {
  DOTS,
  leaves,
  limitsLine,
  message,
  perDayLabel,
  screen,
  short,
  width,
  type Action,
  type FormName,
} from './view.ts';
import { findWallets, type Found, type Provider } from './wallet.ts';

const LOOK = 20_000; // ms between two looks at the chain while the page is on screen
const LOOK_HIDDEN = 60_000; // and behind another tab, only when the person wants to be told
const QUEUE = 3; // so many waiting payments fit above the big one
const FIELDS = ['perPay', 'perDay', 'free'] as const;

/** Private windows can refuse to store anything: the page works without. */
const store = {
  get(key: string) {
    try {
      return localStorage.getItem(`nopeek:${key}`) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(`nopeek:${key}`, value);
    } catch {
      // nothing to do: the chain knows what matters
    }
  },
};
const parse = (text?: string): Kept | undefined => {
  try {
    return text ? (JSON.parse(text) as Kept) : undefined;
  } catch {
    return undefined;
  }
};

export function startOwner() {
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const input = (id: string) => $<HTMLInputElement>(`#${id}`);
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    more: Partial<HTMLElementTagNameMap[K]> = {},
  ): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), more);
  /** Only when it changes: a screen reader and a selection notice every write. */
  const text = (e: Element, said: string) => void (e.textContent === said || (e.textContent = said));
  const bdi = (said: string) => make('bdi', { textContent: said });

  const own = $('#own');
  const go = $<HTMLButtonElement>('#own-go');
  const title = $('#own-title');
  const forms = [...document.querySelectorAll<HTMLFormElement>('form')];
  const form = (name: string) => $<HTMLFormElement>(`#f-${name}`);
  const home = new Map(forms.map((f) => [f, { parent: f.parentElement!, before: f.nextElementSibling }]));

  let wallets: Found[] = [];
  let since = 0; // when the current step began
  let readAt = Date.now(); // when the account on screen was read
  let touched = new Set<string>(); // fields the person has typed in: never overwritten
  let telling = store.get('tell') === 'yes';

  const flow = createOwner<Provider>({
    load: async () => {
      const { chain, connect } = await import('./chain.ts'); // viem and the Zama SDK: not fetched before the first press
      return { chain, connect };
    },
    online: () => navigator.onLine,
    keep: {
      get: (owner) => parse(store.get(`${desk.agentBudget}:${owner}`)),
      set: (owner, value) => store.set(`${desk.agentBudget}:${owner}`, JSON.stringify(value)),
    },
    changed,
    arrived,
  });
  const { now } = flow;

  /* ---------- telling the person ---------- */
  const tells = () => {
    if (!('Notification' in window)) return 'none';
    if (Notification.permission === 'denied') return 'denied';
    return telling && Notification.permission === 'granted' ? 'on' : 'off';
  };
  async function tell() {
    telling = (await Notification.requestPermission()) === 'granted';
    store.set('tell', telling ? 'yes' : 'no');
    draw();
    if (go.hidden) title.focus({ preventScroll: true }); // the button that had it is gone
  }
  function arrived(payments: Payment[]) {
    if (tells() !== 'on') return;
    const w = t().owner;
    for (const p of payments.slice(0, 3)) {
      const held = now.clear.get(p.held);
      try {
        const note = new Notification(held === undefined ? w.noticeBlind : w.notice(money(held)), {
          body: w.noticeBody,
          tag: `nopeek-${now.account!.id}-${p.index}`,
          icon: './icon.svg',
        });
        note.onclick = () => {
          window.focus();
          flow.choose(p.index);
        };
      } catch {
        return; // phones have the word but want a service worker for it
      }
    }
  }

  /* ---------- the first screen ---------- */
  const seconds = () => Math.floor((performance.now() - since) / 1000);
  const clock = () => new Intl.DateTimeFormat(locale(), { timeStyle: 'short' }).format(readAt);
  const drift = () => (Date.now() - readAt) / 1000;
  const phone = matchMedia('(pointer: coarse)').matches;
  const see = (s: number) =>
    screen(
      now,
      flow.scene(),
      flow.step(),
      {
        wallets: wallets.length,
        phone,
        open: flow.open().length,
        tells: tells(),
        seconds: s,
        at: clock(),
        drift: drift(),
      },
      t().owner,
    );

  function draw() {
    const w = t().owner;
    const s = see(seconds());
    own.className = `check own ${s.is}${s.is === 'stopped' ? ' refused' : ''}${s.form && s.form !== 'wallets' ? ' asks' : ''}`;
    own.style.setProperty('--lit', String(s.left));
    own.style.setProperty('--len', String(width(s.amount ?? '')));

    const amount = $('#amount');
    amount.hidden = !s.amount;
    text(amount, s.amount ?? '');
    text($('#own-h'), s.h);
    const first = now.view === 'main' && s.is === 'calm' && now.account!.payments.length === 0;
    $('#own-first').hidden = !first;
    text($('#own-sub'), first ? '' : s.sub);
    const memo = $('#own-memo');
    memo.hidden = s.memo === undefined;
    text(memo.querySelector('span')!, s.memo ? w.calls : w.noMemo);
    text(memo.querySelector('bdi')!, s.memo ? `“${s.memo}”` : '');

    text($('#own-st'), s.st);
    text($('#own-note'), s.note);
    const poor = now.problem?.why === 'poor';
    $('#faucet').hidden = !poor;
    const get = $('#own-get');
    get.hidden = s.go?.do !== 'get';
    go.hidden = !s.go || s.go.do === 'get';
    text(go, s.go?.text ?? '');
    go.dataset.do = s.go?.do ?? '';
    go.classList.toggle('hot', s.go?.hot === true);
    go.classList.toggle('on', s.go?.hot !== true && s.go?.do !== 'tell');
    go.ariaDisabled = String(now.busy !== undefined);
    // Read out once, without the seconds.
    const still = see(0);
    text($('#own-live'), [s.amount, s.h, now.busy ? message(now, now.busy.job, 0, w) : still.st].filter(Boolean).join(' ')); // prettier-ignore

    $('#bud').hidden = now.view !== 'main';
    const left = now.account && now.clear.get(now.account.balance);
    const rest = left === undefined ? DOTS : money(left);
    text($('#left'), rest);
    own.style.setProperty('--left', String(width(rest)));

    drawQueue();
    drawForms(s.form);
    const count = now.sealed ? 0 : flow.open().length;
    document.title = count > 0 ? `(${count}) ${w.title}` : w.title;
  }
  /** The payments that wait, when there are more than the big one. */
  function drawQueue() {
    const w = t().owner;
    const list = now.view === 'main' ? flow.open() : [];
    const group = $('#queue');
    group.hidden = list.length < 2 || now.sealed;
    if (group.hidden) return group.replaceChildren();
    const showing = flow.scene();
    // The one on screen is always among them.
    const front = list.slice(0, QUEUE);
    const { payment } = showing;
    if (payment && showing.is !== 'stopped' && !front.includes(payment)) front[QUEUE - 1] = payment;
    const names = front.map((p) => p.index).join();
    if (group.dataset.names !== names || !group.firstChild) {
      group.dataset.names = names;
      group.replaceChildren(
        ...front.map((p) => {
          const button = make('button', { onclick: () => flow.choose(p.index) });
          button.append(make('b'), make('span'));
          return button;
        }),
        ...(list.length > QUEUE ? [make('a', { href: '#past', textContent: `+${list.length - QUEUE}` })] : []),
      );
    }
    const time = now.account!.time + drift();
    front.forEach((p, i) => {
      const button = group.children[i]!;
      const held = now.clear.get(p.held);
      button.ariaPressed = String(showing.is !== 'stopped' && p === payment);
      text(button.children[0]!, held === undefined ? DOTS : money(held));
      text(button.children[1]!, leaves(p.releaseAt, time, w.short));
    });
  }

  /* ---------- the forms: at home in the settings, during the setup next to the question ---------- */
  function drawForms(asked?: FormName) {
    const w = t().owner;
    $('#wallets').hidden = asked !== 'wallets';
    for (const f of forms) {
      const here = f.id === `f-${asked}`;
      const { parent, before } = here ? { parent: $('#slot'), before: null } : home.get(f)!;
      if (f.parentElement !== parent) parent.insertBefore(f, before);
      const job = f.id.slice(2) as Job;
      if (job === 'open') f.hidden = !here;
      const button = f.querySelector<HTMLButtonElement>('.go')!;
      button.classList.toggle('on', here);
      button.ariaDisabled = String(now.busy !== undefined);
      const label = button.dataset.t!.split('.').at(-1) as 'openGo';
      text(button, now.busy?.job === job ? w.go.working : w.set[label]);
    }
    for (const p of document.querySelectorAll<HTMLElement>('[data-tell]')) {
      const job = p.dataset.tell as Job;
      text(p, message(now, job, seconds(), w));
      p.classList.toggle('wrong', now.problem?.job === job);
    }
  }
  /** What the limits are now, in the fields, unless the person is typing there. */
  function fill() {
    const a = now.account;
    if (!a) return;
    const put = (id: string, value: string) => void (touched.has(id) || (input(id).value = value));
    const isSet = (handle: string) => BigInt(handle) !== 0n;
    for (const id of FIELDS) {
      const value = now.clear.get(a[id]);
      const unread = isSet(a[id]) && value === undefined;
      if (isSet(a[id])) put(id, value === undefined ? '' : money(value));
      input(id).closest('label')!.hidden = now.view === 'setup' && unread; // set before, and shut: not a question now
    }
    nameDay();
    if (a.holdSeconds > 0) put('hours', String(Math.ceil(a.holdSeconds / 3600))); // the form takes whole hours
    const tries = triesUntilLock(a, now.clear);
    const known = now.clear.has(a.refusalLimit);
    if (!touched.has('lock')) input('lock').checked = isSet(a.refusalLimit) ? !known || tries !== undefined : now.view === 'setup'; // prettier-ignore
    if (isSet(a.refusalLimit)) put('tries', tries === undefined ? '' : String(tries));
    input('tries').closest('label')!.hidden = !input('lock').checked;
  }

  function nameDay() {
    const label = input('perDay').previousElementSibling!;
    text(label, perDayLabel(now.account!, now.clear, input('perDay').value, t().owner));
  }

  /* ---------- everything below the first screen: only after a change, not every second ---------- */
  function lists() {
    const w = t().owner;
    const a = now.account;
    const main = now.view === 'main' && !!a;
    for (const id of ['#past', '#rules', '#skip']) $(id).hidden = !main;

    const accounts = $<HTMLSelectElement>('#accounts');
    accounts.hidden = now.ids.length === 0 || !['main', 'setup', 'open'].includes(now.view);
    const options = [...now.ids.map(String), 'new'];
    accounts.replaceChildren(...options.map((id) => new Option(id === 'new' ? w.another : w.accountNr(id), id)));
    accounts.value = now.view === 'open' ? 'new' : String(a?.id);
    accounts.disabled = now.busy !== undefined;

    $('#wallets').replaceChildren(
      ...wallets.map((x) => {
        const button = make('button', { className: 'go', onclick: () => void enter(x) });
        button.append(bdi(x.name || w.someWallet));
        return button;
      }),
    );
    fill();
    if (!main) return;

    const day = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' });
    const shown = a.payments.slice(-now.shown).reverse();
    const waiting = flow.open();
    const list = [...waiting, ...shown.filter((p) => !waiting.includes(p))];
    const sum = (p: Payment) => {
      const value = now.clear.get(p.amount);
      return value === undefined ? DOTS : money(value);
    };
    $('#payments').replaceChildren(
      ...list.map((p) => {
        const verdict = judge(p, now.clear);
        const open = verdict === 'waiting' || verdict === 'unread';
        const row = make('li', { className: verdict });
        const name = make('p');
        name.append(bdi(memoText(p.memo) || short(p.vendor)));
        const more = make('p', { className: 'note' });
        more.append(make('time', { textContent: day.format(p.at * 1000), dateTime: new Date(p.at * 1000).toISOString() }), make('span', { textContent: w.to(short(p.vendor)) })); // prettier-ignore
        const end = open
          ? make('button', { className: 'next', textContent: w.past.say[verdict], onclick: () => look(p.index) })
          : make('p', { textContent: w.past.say[verdict] });
        const value = make('b', { textContent: sum(p) });
        if (value.textContent === DOTS) value.ariaLabel = w.hidden;
        row.append(name, more, end, value);
        return row;
      }),
    );
    $('#no-payments').hidden = list.length > 0;
    $('#older').hidden = a.payments.length <= now.shown;

    text($('#me'), w.set.owner(short(a.owner)));
    text($('#now-pause'), a.paused ? w.set.pauseOn : w.set.pauseOff);
    const known = (handle: `0x${string}`) => now.clear.get(handle);
    const say = (handle: `0x${string}`) => (known(handle) === undefined ? DOTS : money(known(handle)!));
    text($('#now-spent'), say(a.spent));
    const [refused, tries] = [known(a.refused), triesUntilLock(a, now.clear)];
    const counted =
      refused === undefined ? DOTS : tries === undefined ? String(refused) : w.set.of(String(refused), tries);
    text($('#now-refused'), BigInt(a.refusalLimit) === 0n ? w.set.noLimit : counted);
    text($('#now-limits'), limitsLine(a, say, w));
    text($('#now-vendors'), w.set.vendorsNow(a.vendors.length));
    text($('#now-agent'), short(a.agent));
    text($('#now-auditor'), a.auditor === a.owner ? w.set.nobody : short(a.auditor));
    text($('#config'), mcpConfig(a.id));
    text($('#copy'), w.set.copy);

    $('#vendors').replaceChildren(
      ...a.vendors.map((vendor) => {
        const row = make('li');
        const button = make('button', { className: 'next', textContent: w.set.remove, onclick: () => void flow.remove(vendor) }); // prettier-ignore
        button.ariaLabel = w.set.removeLabel(vendor);
        row.append(make('span', { textContent: vendor, translate: false }), button);
        return row;
      }),
    );
    const ticked = new Set(ticks());
    $('#ticks').replaceChildren(
      ...shown.map((p) => {
        const row = make('label', { className: 'tick' });
        const box = make('input', { type: 'checkbox', value: String(p.index), checked: ticked.has(p.index) });
        const name = make('span');
        name.append(bdi(memoText(p.memo) || short(p.vendor)), ` ${sum(p)}`);
        row.append(box, name);
        const item = make('li');
        item.append(row);
        return item;
      }),
    );
  }
  const ticks = () =>
    [...document.querySelectorAll<HTMLInputElement>('#ticks input:checked')].map((box) => Number(box.value));
  function drawPause() {
    const w = t().owner;
    const button = $<HTMLButtonElement>('#pause');
    text(button, now.busy?.job === 'pause' ? w.go.working : now.account?.paused ? w.go.resume : w.set.pauseGo);
    button.ariaDisabled = String(now.busy !== undefined);
  }

  /* ---------- after every change ---------- */
  let last: { step?: string; account?: unknown; clear?: unknown; view?: string; ids?: unknown; id?: bigint; shown?: number; problem?: Problem; scene?: string } = {}; // prettier-ignore
  function changed() {
    if (now.reason) console.info(now.reason);
    const step = `${now.busy?.job} ${now.busy?.at} ${now.busy?.n}`;
    if (step !== last.step) since = performance.now();
    if (now.account !== last.account && now.account) readAt = Date.now();
    if (now.account?.id !== last.id || now.done === 'limits') touched = new Set();
    const focused = document.activeElement;
    const inside = focused === document.body || own.contains(focused);
    draw();
    drawPause();
    const { account, clear, view, ids, shown, problem } = now;
    if (
      account !== last.account ||
      clear !== last.clear ||
      view !== last.view ||
      ids !== last.ids ||
      shown !== last.shown
    )
      // prettier-ignore
      lists();
    $<HTMLSelectElement>('#accounts').disabled = now.busy !== undefined;
    // The question on screen is another one: start reading there, not wherever the old button was.
    const scene = `${view} ${flow.step()} ${flow.scene().is}`;
    if (scene !== last.scene && last.scene && inside && view !== 'wait') title.focus({ preventScroll: true });
    if (problem !== last.problem) mark(problem);
    last = { step, account, clear, view, ids, id: account?.id, shown, problem, scene };
  }
  /** Puts the cursor where the mistake is. */
  function mark(problem?: Problem) {
    for (const e of document.querySelectorAll('[aria-invalid]')) e.removeAttribute('aria-invalid');
    if (problem?.why !== 'field') return;
    const id = { more: 'amount-out', unread: 'amount-out', auditor: 'open-auditor', none: '', own: '', address: '', amount: '' }; // prettier-ignore
    const name = problem.field!;
    const field = name in id ? $<HTMLInputElement>(`#${id[name as 'more'] || 'none'}`) : input(name);
    const target = field?.closest('form')?.id === `f-${problem.job}` ? field : form(problem.job).querySelector('input');
    if (!target) return;
    target.ariaInvalid = 'true';
    target.focus();
  }

  /* ---------- what the person does ---------- */
  let watched: Provider | undefined;
  async function enter({ provider, rdns }: Found, ask = true) {
    if (watched !== provider) {
      watched = provider;
      const here = () => watched === provider;
      provider.on?.('accountsChanged', (accounts) => {
        if (!here()) return;
        if (accounts.length === 0) void flow.leave();
        else if (accounts[0]!.toLowerCase() !== now.owner?.toLowerCase()) void flow.connect(provider, false);
      });
      provider.on?.('chainChanged', () => here() && void flow.moved());
    }
    await flow.connect(provider, ask);
    if (now.owner) store.set('wallet', rdns || '-');
  }
  function look(index: number) {
    flow.choose(index);
    own.scrollIntoView();
    title.focus({ preventScroll: true });
  }
  const does: Record<Action, () => unknown> = {
    connect: () => wallets[0] && enter(wallets[0]),
    get: () => undefined, // a link of its own
    retry: () => flow.retry(),
    no: () => flow.no(),
    unseal: () => flow.unseal(),
    resume: () => flow.pause(false),
    unlock: () => flow.unlock(),
    tell,
    next: () => flow.dismiss(),
    reload: () => location.reload(),
  };
  go.onclick = () => void does[go.dataset.do as Action]?.();
  const value = (id: string) => input(id).value;
  const sends: Record<string, () => unknown> = {
    open: () => flow.openAccount(value('open-agent'), value('open-auditor')),
    vendor: () => flow.allow(value('vendor')),
    limits: () =>
      flow.setLimits({
        ...{ perPay: value('perPay'), perDay: value('perDay'), free: value('free') },
        ...{ hours: value('hours'), lock: input('lock').checked, tries: value('tries') },
      }),
    money: () => flow.addMoney(value('amount-in')),
    back: () => flow.takeBack(value('amount-out')),
    agent: () => flow.replaceAgent(value('agent')),
    auditor: () => flow.setAuditor(value('auditor')),
    share: () => flow.share(ticks()),
  };
  for (const f of forms)
    f.onsubmit = async (event) => {
      event.preventDefault();
      const job = f.id.slice(2);
      await sends[job]!();
      if (now.done !== job || job === 'limits' || job === 'share') return;
      f.reset();
    };
  $('#f-limits').oninput = (event) => {
    touched.add((event.target as HTMLInputElement).id);
    input('tries').closest('label')!.hidden = !input('lock').checked;
    nameDay();
  };
  $('#all').onclick = () => void flow.takeBack('all');
  $('#totals').onclick = () => void flow.share('totals');
  $('#shop').onclick = () => {
    input('vendor').value = record.vendor;
    input('vendor').focus();
  };
  $('#pause').onclick = () => void flow.pause(!now.account!.paused);
  $('#older').onclick = () => void flow.older();
  $('#leave').onclick = () => {
    store.set('wallet', '');
    watched = undefined;
    void flow.leave();
  };
  $<HTMLSelectElement>('#accounts').onchange = (event) => {
    const { value } = event.target as HTMLSelectElement;
    if (value === 'new') flow.another();
    else void flow.pick(BigInt(value));
  };
  $('#copy').onclick = async () => {
    const config = $('#config');
    try {
      await navigator.clipboard.writeText(config.textContent!);
      text($('#copy'), t().owner.set.copied);
    } catch {
      getSelection()!.selectAllChildren(config); // marked, so that the keyboard can copy it
    }
  };
  // The link on the first screen leads to a closed drawer.
  $('#own-first').onclick = () => void ($<HTMLDetailsElement>('#ai').open = true);

  /* ---------- time ---------- */
  let looked = Date.now();
  const again = () => {
    looked = Date.now();
    void flow.look();
  };
  setInterval(() => {
    const waited = Date.now() - looked;
    if (document.hidden) {
      if (tells() === 'on' && waited >= LOOK_HIDDEN) again();
      return;
    }
    if (waited >= LOOK) again();
    draw();
  }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - looked >= LOOK) again();
  });

  onLang(() => {
    $<HTMLAnchorElement>('#how').href = t().owner.set.aiHowUrl;
    if (!flow) return;
    draw();
    drawPause();
    lists();
  });
  let back = store.get('wallet');
  findWallets(window, (found) => {
    wallets = found;
    changed();
    lists();
    // Let in before: goes on without a question, if the wallet still agrees.
    const known = back && found.find((x) => (x.rdns || '-') === back);
    if (!known || now.view !== 'start') return;
    back = undefined;
    void enter(known, false);
  });
}
