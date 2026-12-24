// Every word on the page, one block per screen. In the HTML: data-t="screen.key" fills the text, data-label the
// aria-label. Text that changes while the page runs is read with t() inside an onLang() callback.
const en = {
  title: 'NoPeek: an encrypted wallet for AI agents',
  desc: 'An encrypted wallet for AI agents. Large payments are held first, so you can still say no. Built with Zama on BNB Smart Chain testnet.',
  skip: 'Skip to the twelve payments',
  hero: {
    h1: 'Let your AI agent\u00a0pay.\nYou can still say no.',
    what: 'An encrypted wallet for AI agents.',
    sub: 'Small payments go through. Big ones wait. Outsiders never see how much.',
    next: 'Take a peek',
    note: 'Testnet replay, sped up. No real money.',
    views: 'View',
    own: 'What you see',
    out: 'What outsiders see',
    pause: 'Pause',
    play: 'Play',
    replay: 'Replay',
    go: 'Say no to 30.33',
    soon: '30.33 is coming',
    re: 'Say no again',
    late: 'Replay and say no',
    ro: 'See a veto',
    bud: 'Left in the budget',
    hid: 'Encrypted',
    budo: 'Budget',
    // The sentence above the button, by story line (see Line in hero/story.ts).
    s0: 'The bills are in.',
    p0: '1.00 is small. Paid.',
    p1: '3.21 is small. Paid.',
    a2: '20.25 arrives.',
    h2: '20.25 is big. Held.',
    r2: 'Nobody said no. Paid.',
    a3: '30.33 arrives.',
    h3: (n: number) => `30.33 is held. ${n} s to say no.`,
    v: 'No. 30.33 is back.',
    r3: 'Time is up. 30.33 is gone.',
    p4: '60.00 is over the limit. 0 moves.',
    o: 'Every payment looks the same.',
    ov: 'They see the no. Not the amount.',
    recT: 'The five recorded testnet payments, in cUSDC',
    rec: [
      '1.00, paid at once',
      '3.21, paid at once',
      '20.25, over 10, held for at least 90 seconds, released after 147',
      '30.33, held, vetoed by the owner after 3 seconds, returned to the budget',
      '60.00, over the 50 limit per payment: 0 was transferred and the transaction still succeeded',
    ],
  },
  eyes: {
    h2: 'Twelve payments. Who\u00a0sees\u00a0what?',
    who: 'Who is looking',
    role: { owner: 'Owner', auditor: 'Auditor', vendor: 'Vendor', outsider: 'Outsider' },
    told: {
      owner: 'Sees everything.',
      auditor: 'Sees what the owner shared.',
      vendor: 'Sees what it was paid.',
      outsider: 'Sees a veto. Never an amount.',
    },
    state: {
      once: 'Paid at once',
      held: 'Held, then paid',
      over: 'Over a limit',
      vetoed: 'Vetoed',
      shared: 'Shared',
      unshared: 'Not shared',
      refused: 'Refused',
      came: 'Came at once',
      later: 'Came later',
      nothing: 'Nothing came',
      unrecorded: 'Not recorded',
      untried: 'Not tried',
    },
    nr: (n: number) => `Payment ${n}`,
    hidden: 'amount encrypted',
    opens: 'Opens its transaction on BscScan in a new tab',
    left: (n: string) => `${n} left`,
    spent: (n: string) => `${n} spent`,
    after: (n: number) => `after payment ${n}`,
    noBudget: 'Budget, refused',
    run: 'Real payments on BNB testnet, between our own wallets. Encrypted with Zama.',
    next: 'Try to open one',
  },
  check: {
    h2: 'Go on.\nTry to open it.',
    sub: 'Pick a real payment. See if you can read the amount.',
    pick: 'Payment to check',
    option: (n: number, end: 'released' | 'vetoed') => `Payment ${n}, ${end}`,
    s: {
      idle: 'Pick one.',
      reading: (nr: number) => `Payment ${nr}…`,
      readSlow: (n: number) => `Slow today. ${n} s.`,
      read: 'No amount. Only a code.',
      readZero: 'The chain says released. Only our record says 0.',
      trying: 'Knocking…',
      trySlow: (n: number) => `No answer yet. ${n} s.`,
      refused: 'Refused.',
      unavailable: 'No answer. Not a no, not a yes.',
      readFailed: 'Nothing came back.',
      offline: 'You are offline.',
      opened: (value: string) => `It opened: ${value}. It should not have.`,
    },
    go: {
      read: (nr: number) => `Read payment ${nr}`,
      reading: 'Reading…',
      attempt: 'Open the amount',
      trying: 'Trying…',
      next: 'Try another',
      again: 'Try again',
      reload: 'Reload',
    },
    n: {
      safe: 'Read only.',
      key: 'As a stranger, with a throwaway key.',

      refused: 'Stopped by Zama’s official SDK.',
      unavailable: 'Wait a minute, then try again.',
      reload: 'Part of this page is missing.',
      connection: 'Check your connection.',
      opened: 'This is a fault.',
    },
    status: { paid: 'paid', pending: 'waiting', released: 'released', vetoed: 'vetoed' },
    result: (memo: string, status: string) => `${memo}, ${status}`,
    vendor: (address: string) => `Vendor ${address}`,
    none: 'Amount',
    code: (handle: string) => `Code name in place of the amount: ${handle}`,
  },
  rest: {
    h2: 'Only amounts\nare hidden.',
    sub: 'What is on the coin is public.',
    pub: ['Who pays whom', 'When, how often', 'Money converted in or out', 'Every veto', 'Invoice names'],
    hid: 'Amount',
    not: 'What it cannot do today',
    lim: ['No real money yet.', 'No audit yet.', 'No AI deciding yet.'],
    source: 'GitHub',
    go: 'See the contract on BscScan',
    goLabel: (address: string) => `See the contract on BscScan, ${address}. Opens in a new tab`,
  },
};

const zh: typeof en = {
  title: 'NoPeek：给 AI 代理用的加密钱包',
  desc: '给 AI 代理用的加密钱包。大额付款先扣住，你来得及说不。用 Zama 加密，跑在 BNB 智能链测试网上。',
  skip: '跳到十二笔付款',
  hero: {
    h1: '让 AI 替你付钱，\n你还能说不',
    what: '给 AI 代理用的加密钱包',
    sub: '小额自动付，大额先停一停。付了多少，外人看不到。',
    next: '偷看一眼',
    note: '测试网加速重播，没有真钱。',
    views: '视角',
    own: '你看到的',
    out: '外人看到的',
    pause: '暂停',
    play: '播放',
    replay: '重来',
    go: '对 30.33 说不',
    soon: '30.33 马上就到',
    re: '再拦一次',
    late: '重来，这次说不',
    ro: '看一次否决',
    bud: '预算还剩',
    hid: '已加密',
    budo: '预算',
    s0: '账单来了。',
    p0: '1.00 是小额，付了。',
    p1: '3.21 是小额，付了。',
    a2: '20.25 来了。',
    h2: '20.25 是大额，先扣住。',
    r2: '没人说不，付出去了。',
    a3: '30.33 来了。',
    h3: (n) => `30.33 扣住了，还剩 ${n} 秒。`,
    v: '不。30.33 回来了。',
    r3: '时间到，30.33 走了。',
    p4: '60.00 超过上限，转出 0。',
    o: '每一笔，都长得一样。',
    ov: '看得到“不”，看不到金额。',
    recT: '测试网真实记录的五笔付款，单位 cUSDC',
    rec: [
      '1.00，立刻到账',
      '3.21，立刻到账',
      '20.25，超过 10，至少扣住 90 秒，147 秒后放行',
      '30.33，扣住，3 秒后被主人否决，回到预算',
      '60.00，超过单笔上限 50：实际转出 0，交易照样成功',
    ],
  },
  eyes: {
    h2: '十二笔付款，谁看得到？',
    who: '谁在看',
    role: { owner: '主人', auditor: '审计方', vendor: '收款方', outsider: '外人' },
    told: {
      owner: '全都看得到。',
      auditor: '只看得到主人分享的。',
      vendor: '只看得到自己收的。',
      outsider: '看得到否决，看不到金额。',
    },
    state: {
      once: '立刻付',
      held: '扣住后付',
      over: '超过限额',
      vetoed: '被否决',
      shared: '主人分享',
      unshared: '没有分享',
      refused: '被拒绝',
      came: '立刻到账',
      later: '稍后到账',
      nothing: '没有到账',
      unrecorded: '没有记录',
      untried: '没有试',
    },
    nr: (n) => `第 ${n} 笔`,
    hidden: '金额已加密',
    opens: '在新标签页打开 BscScan 上的交易',
    left: (n) => `剩 ${n}`,
    spent: (n) => `已花 ${n}`,
    after: (n) => `第 ${n} 笔之后`,
    noBudget: '预算，被拒',
    run: 'BNB 测试网上的真实付款，钱包都是我们的，用 Zama 加密。',
    next: '打开一笔试试',
  },
  check: {
    h2: '不信？\n打开看看',
    sub: '挑一笔真的付款，看你能不能看到金额。',
    pick: '要查的付款',
    option: (n, end) => `第 ${n} 笔，${end === 'vetoed' ? '被否决' : '已放行'}`,
    s: {
      idle: '挑一笔。',
      reading: (nr) => `第 ${nr} 笔……`,
      readSlow: (n) => `有点慢，${n} 秒了。`,
      read: '没有金额，只有一串代号。',
      readZero: '链上只写已放行。转出 0，是我们的记录。',
      trying: '敲门中……',
      trySlow: (n) => `还没回音，${n} 秒了。`,
      refused: '被拒绝。',
      unavailable: '没有回音。不是不行，也不是可以。',
      readFailed: '什么都没传回来。',
      offline: '你没有网络。',
      opened: (value) => `打开了：${value}。这不应该。`,
    },
    go: {
      read: (nr) => `读取第 ${nr} 笔`,
      reading: '读取中……',
      attempt: '打开金额',
      trying: '正在试……',
      next: '换一笔',
      again: '再试一次',
      reload: '重新载入',
    },
    n: {
      safe: '只读取，不动钱。',
      key: '以陌生人的身份，用一把临时钥匙。',

      refused: '被 Zama 官方工具拦下。',
      unavailable: '等一分钟再试。',
      reload: '网页少了一块。',
      connection: '检查网络。',
      opened: '这是故障。',
    },
    status: { paid: '已付', pending: '等待放行', released: '已放行', vetoed: '被否决' },
    result: (memo, status) => `${memo}，${status}`,
    vendor: (address) => `收款方 ${address}`,
    none: '金额',
    code: (handle) => `代替金额的代号：${handle}`,
  },
  rest: {
    h2: '藏起来的，\n只有金额',
    sub: '硬币上的，都公开。',
    pub: ['谁付给谁', '何时付、付几次', '换入换出的金额', '每一次否决', '账单编号'],
    hid: '金额',
    not: '它现在做不到的事',
    lim: ['还没碰真钱。', '还没人审计。', '还不是 AI 在决定。'],
    source: 'GitHub',
    go: '在 BscScan 上看合约',
    goLabel: (address) => `在 BscScan 上看合约 ${address}，在新标签页打开`,
  },
};

const STRINGS = { en, zh };
export type Lang = keyof typeof STRINGS;
let lang: Lang = 'en';
const listeners: (() => void)[] = [];

export const t = () => STRINGS[lang];
export const locale = () => (lang === 'zh' ? 'zh-CN' : 'en-GB');

/** Keeps ?key=value in the address, so what is on screen can be linked to. */
export function remember(key: string, value: string) {
  const url = new URL(location.href);
  url.searchParams.set(key, value);
  history.replaceState(null, '', url);
}

/** Runs `f` now and again after every change of language. */
export function onLang(f: () => void) {
  listeners.push(f);
  f();
}

/** The text at "screen.key". Also used by vite.config.ts, which writes the English text into the HTML. */
export const lookup = (path: string) =>
  path.split('.').reduce<unknown>((o, key) => (o as Record<string, unknown>)[key], t()) as string;

function setLang(next: Lang) {
  lang = next;
  document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
  document.title = t().title;
  document.querySelector<HTMLMetaElement>('meta[name=description]')!.content = t().desc;
  for (const e of document.querySelectorAll<HTMLElement>('[data-t]')) e.textContent = lookup(e.dataset.t!);
  for (const e of document.querySelectorAll<HTMLElement>('[data-label]')) e.ariaLabel = lookup(e.dataset.label!);
  for (const f of listeners) f();
}

/** Takes the language from ?lang= and connects the dropdown. */
export function startLang() {
  const select = document.querySelector<HTMLSelectElement>('#lang')!;
  setLang(new URLSearchParams(location.search).get('lang') === 'zh' ? 'zh' : 'en');
  select.value = lang;
  select.onchange = () => {
    setLang(select.value as Lang);
    remember('lang', lang);
  };
}
