// The first screen: words, buttons, layout and the drawing loop around the story and the picture.
import { onLang, t } from '../i18n.ts';
import { flatSvg } from './flat.ts';
import './hero.css';
import { createRenderer } from './render.ts';
import { POSES, S, calmGate, onWords, outGate, pose, queued, show, slam, step, type Pose } from './story.ts';
import { D, NH, NW, PITCH, RH, RO, ROUT, V, isIOS } from './view.ts';

export function startHero() {
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const query = new URLSearchParams(location.search);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const upright = matchMedia('(max-aspect-ratio: 17/20), (max-width: 567px)'); // the same words as in the CSS
  const hero = $('#hero');
  const foot = $('.hero .foot');
  const st = $('#st');
  const go = $('#go');
  const canvas = $<HTMLCanvasElement>('#gl');
  const viewButtons = document.querySelectorAll<HTMLElement>('[data-view]');
  const gl =
    query.has('nogl') || isIOS(navigator.userAgent, navigator.maxTouchPoints)
      ? null
      : canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  let noGL = !gl;
  let draw: Awaited<ReturnType<typeof createRenderer>> | undefined; // set once the graphics card is ready
  const still = () => calm || noGL;

  /* ---------- actions ---------- */
  function setView(v: 'own' | 'out') {
    if (v === S.view) return;
    S.view = v;
    S.outV = 0;
    if (v === 'out') {
      S.train = 0.95;
      outGate();
      if (!S.gen && !still()) S.play = true;
    } else {
      const [ap, bul, ell] = S.back;
      S.ap.set(ap);
      S.bul.set(bul);
      S.ell.set(ell);
      S.shut = S.key === 'v';
      if (!S.gen) S.play = false;
    }
    words();
    layout();
    kick();
  }
  function run(from: number) {
    S.want = false;
    S.gen = show(from);
    S.play = true;
    words();
    kick();
  }
  function sayNo() {
    if (!noGL && !draw) {
      S.want = true;
      words();
      return;
    }
    if (S.view === 'out') {
      // outside, a veto is the one visible event
      if (still()) {
        if (S.outV) outGate();
        else {
          slam();
          S.ap.set(0);
        }
        S.train = S.outV ? 0.95 : 0.62;
        S.outV = S.outV ? 0 : 1;
      } else {
        S.outV = 2.2;
        S.trainV = 6;
        S.trainTo = S.train < 0.45 ? 0.62 : 1.62;
        slam();
        S.play = true;
      }
      words();
      kick();
      return;
    }
    if (still()) {
      pose(S.no ? 'held' : 'vetoed');
      kick();
      return;
    }
    if (!S.gen || S.no !== null) S.gen = show(1); // before 30.33 is here the press is kept, and the story hurries to it
    S.want = S.play = true;
    words();
    kick();
  }

  /* ---------- words ---------- */
  let lastLive = '';
  function words() {
    const w = t().hero;
    const out = S.view === 'out';
    const label = (s: string, x: string) => {
      const e = $(s);
      if (e.textContent !== x) e.textContent = x;
    };
    const line = w[S.key];
    const sentence = typeof line === 'function' ? line(S.frozen || Math.ceil(S.count) || 90) : line;
    label('#st', out ? (S.outV > 0 ? w.ov : w.o) : sentence);
    label('#budl', out ? w.budo : w.bud);
    label('#bud', out ? w.hid : S.shown.toFixed(2));
    $('.hero .unit').hidden = out;
    label('#go', out ? w.ro : queued() ? w.soon : S.no ? w.re : S.no === false ? w.late : w.go);
    go.classList.toggle('hot', S.hot && !out);
    go.classList.toggle('on', out || queued() || S.no !== null);
    label('#pause', S.play ? w.pause : w.play);
    for (const b of viewButtons) b.ariaPressed = String((b.dataset.view === 'out') === out);
    const live = S.view + S.key + (S.outV > 0);
    if (live !== lastLive) {
      lastLive = live;
      $('#live').textContent = st.textContent;
    }
  }

  /* ---------- layout ---------- */
  let quality = 1;
  function layout() {
    const W = hero.clientWidth;
    const H = hero.clientHeight;
    const footH = foot.offsetHeight;
    V.still = !S.play && !S.gen; // a frame that will not move can afford more pixels
    const dpr =
      Math.min(2, Math.max(devicePixelRatio || 1, V.still ? 2 : 1.4), Math.sqrt((V.still ? 4.4e6 : 2.5e6) / (W * H))) *
      quality;
    V.W = W;
    V.H = H;
    V.phone = upright.matches;
    if (V.phone) {
      // N top left, O bottom right, as large as they fit
      V.a = -0.42;
      V.b = 0.09;
      const top = W > 360 && H > 740 ? 62 : 84; // below that the budget has a line of its own
      const room = H - footH - 20 - top;
      let s = W / 2.72;
      let x = 0;
      let y = 0;
      for (; s > 50; s -= 0.5) {
        x = W - s * 1.23;
        y = top + room - s;
        const dx = x - (18 + NW * s);
        const dy = y - (top + NH * s);
        if (y - top > s && (dy > s * 1.05 || (dx > 0 && Math.hypot(dx, dy) > s * 1.05))) break;
      }
      V.s = s;
      V.ox = x;
      V.oy = y;
      V.nx = (18 + (s * NW) / 2 - x) / s;
      V.ny = (y - top) / s - NH / 2;
    } else {
      V.a = 0.58;
      const top = 70;
      const room = H - footH - Math.max(32, H * 0.07 - 20) - top;
      V.s = Math.min(W / (W > 760 ? 4.95 : 5.6), room / 2.06); // in a small window the budget needs the corner
      V.b = Math.max(0.13, 0.21 - Math.max(0, W / V.s - 4.5) * 0.07); // the wider the screen for its height, the flatter the money comes in, clear of the words
      V.ox = parseFloat(getComputedStyle(foot).paddingLeft) + (V.s * (NW + RO + 0.07 + D * V.a)) / 1.046;
      V.oy = top + room - V.s;
      V.nx = -(RO + 0.07 + NW / 2);
      V.ny = 0;
    }
    canvas.width = W * dpr;
    canvas.height = H * dpr;
  }

  /* ---------- drawing loop ---------- */
  let raf = 0;
  let last = 0;
  let born = 0;
  let slow = 0;
  let fast = 0;
  let ups = 0;
  let shownState = '';
  let onScreen = true;
  let looked = -Infinity;
  const eye = { x: 0, y: 0, tx: 0, ty: 0 };

  function kick() {
    if (noGL || !draw) {
      $('#flat').innerHTML = flatSvg();
      return;
    }
    if (!raf && onScreen && !document.hidden) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  }
  function advance(d: number) {
    if (queued() && S.view === 'own') d *= 2;
    for (; d > 1e-6; d -= 1 / 120) {
      const h = Math.min(d, 1 / 120);
      step(h);
      if (S.view === 'out') {
        S.trainV += (S.shut ? (S.trainTo - S.train) * 70 - S.trainV * 9 : (-0.62 - S.trainV) * 5) * h; // refused: the queue is pushed clear of the blades
        S.train += S.trainV * h;
        if (!S.shut) S.train = (S.train + PITCH * 4) % PITCH;
        if (S.outV > 0) {
          S.outV -= h;
          if (S.outV <= 0) {
            calmGate();
            S.ap.to = ROUT * 1.2;
            words();
          }
        } else S.ap.to = ROUT * 1.2;
      } else if (S.gen?.next().done) S.gen = null;
    }
    const state = S.shown.toFixed(2) + Math.ceil(S.count) + queued();
    if (state !== shownState) {
      shownState = state;
      words();
    }
  }
  /** Nothing in the scene is pure black: a black corner means that the graphics card drew nothing. */
  function black() {
    const p = new Uint8Array(4);
    gl!.readPixels(0, 0, 1, 1, gl!.RGBA, gl!.UNSIGNED_BYTE, p);
    return !(p[0] || p[1] || p[2]);
  }
  /** From here on the drawn version, as where there is no WebGL. */
  function drawnVersion() {
    noGL = true;
    cancelAnimationFrame(raf);
    raf = 0;
    document.body.classList.add('nogl');
    $('#pause').hidden = true;
    pose(S.view === 'out' ? 'outside' : S.no ? 'vetoed' : 'held');
    layout();
    kick();
  }
  function tick(now: number) {
    raf = 0;
    const d = Math.min(0.1, (now - last) / 1000);
    last = now;
    born ||= now;
    if (now - born > 1000 && S.play) {
      slow = d > 0.03 ? slow + 1 : Math.max(0, slow - 1);
      fast = d < 0.021 ? fast + 1 : 0;
      if (slow > 24 && quality > 0.5) {
        // weak GPUs trade sharpness for motion
        quality *= 0.8;
        slow = 0;
        layout();
      } else if (fast > 180 && quality < 1 && ups < 2) {
        quality = Math.min(1, quality / 0.8);
        fast = 0;
        ups++;
        layout();
      }
    }
    if (S.play) advance(d);
    if (V.still !== (!S.play && !S.gen)) layout();
    eye.x += (eye.tx - eye.x) * Math.min(1, d * 6);
    eye.y += (eye.ty - eye.y) * Math.min(1, d * 6);
    draw!(eye, V.still ? 72 : quality < 0.99 ? 24 : 36);
    if (now - looked > 1000) {
      looked = now;
      if (black()) return drawnVersion();
    }
    if (S.play || Math.abs(eye.tx - eye.x) + Math.abs(eye.ty - eye.y) > 0.004) kick();
  }

  /* ---------- events ---------- */
  const onGate = (e: MouseEvent) => {
    const x = (e.offsetX - V.ox) / V.s;
    const y = (e.offsetY - V.oy) / V.s;
    return Math.hypot(x, y) < 1.05 || Math.hypot(x - V.a * 1.4, y - V.b * 1.4) < 0.5;
  };
  for (const b of viewButtons) b.onclick = () => setView(b.dataset.view as 'own' | 'out');
  go.onclick = sayNo;
  go.onpointerenter = (e) => (S.near = e.pointerType === 'mouse');
  go.onpointerleave = () => (S.near = false);
  $('#again').onclick = () => {
    S.view = 'own';
    S.outV = 0;
    if (still()) {
      pose('held');
      kick();
    } else run(0);
  };
  $('#pause').onclick = () => {
    if (S.play) S.play = false;
    else {
      if (!S.gen && S.view === 'own') return run(S.hot ? 1 : 0);
      S.play = true;
    }
    words();
    kick();
  };
  canvas.addEventListener('click', (e) => onGate(e) && sayNo());
  hero.addEventListener('pointermove', (e) => {
    if (e.target === canvas) {
      const on = onGate(e);
      canvas.style.cursor = on ? 'pointer' : '';
      S.near = on && e.pointerType === 'mouse';
    }
    if (calm || e.pointerType !== 'mouse') return;
    eye.tx = (e.clientX / V.W - 0.5) * -0.16; // depth follows the hand
    eye.ty = (e.clientY / V.H - 0.5) * 0.12;
    kick();
  });
  canvas.addEventListener('webglcontextlost', drawnVersion); // the browser took the graphics card away
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.play) kick();
  });
  // Scrolled away: no frame is drawn and the story waits. The link to the next screen stops exactly at the lower edge,
  // and touching edges count as "seen": so one pixel of the picture has to be in the window.
  new IntersectionObserver(
    (entries) => {
      onScreen = entries.at(-1)!.isIntersecting;
      if (onScreen) kick();
    },
    { rootMargin: '-1px 0px' },
  ).observe(hero);
  let pixelRatio = devicePixelRatio;
  addEventListener('resize', () => {
    // a phone's address bar sliding away while scrolling changes neither
    if (hero.clientWidth === V.W && hero.clientHeight === V.H && devicePixelRatio === pixelRatio) return;
    pixelRatio = devicePixelRatio;
    layout();
    kick();
  });

  /* ---------- start ---------- */
  void (async () => {
    const asked = query.get('state');
    const posed = !!asked || still();
    const strike = () => pose(POSES.includes(asked as Pose) ? (asked as Pose) : 'held');
    S.play = !posed;
    onWords(words);
    layout();
    if (posed) strike();
    else S.ap.set(RH);
    document.body.classList.add('nogl'); // the drawn version stands in until the graphics card is ready
    onLang(() => {
      $('#rec').replaceChildren(
        ...t().hero.rec.map((x) => Object.assign(document.createElement('li'), { textContent: x })),
      );
      words();
      layout();
      kick();
    });
    if (gl) {
      try {
        await Promise.race([
          document.fonts.load('850 100px "Archivo Variable"', '30.33'),
          new Promise((r) => setTimeout(r, 2500)),
        ]);
        draw = await createRenderer(gl);
      } catch (e) {
        console.error(e);
        noGL = true;
      }
    }
    document.body.classList.toggle('nogl', noGL);
    $('#pause').hidden = noGL;
    layout();
    void document.fonts.ready.then(() => {
      layout();
      kick();
    });
    if (posed || still()) {
      strike();
      layout();
      kick();
    } else {
      const early = S.want;
      run(0);
      S.want = early;
      words();
    }
  })();
}
