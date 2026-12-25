// What happens at the gate: five recorded testnet payments, sped up, some in another order. If nobody says no, 30.33
// leaves, which it did not in the record. No drawing and no page access here.
import { AMT, FAR, HOLD, LEFT, LEN, RH, ROUT, V, ZB, rad, rest, type Vec3 } from './view.ts';

/** The sentence on screen. p: passes, a: arrives, h: held, r: released, v: vetoed. The number is the payment. */
export type Line = 's0' | 'p0' | 'p1' | 'a2' | 'h2' | 'r2' | 'a3' | 'h3' | 'v' | 'r3' | 'p4';
/** Still frames for ?state=, reduced motion and browsers without WebGL. */
export const POSES = ['intro', 'held', 'vetoed', 'released', 'outside'] as const;
export type Pose = (typeof POSES)[number];

/** One payment as a roll of discs on the axis through the O. */
export interface Rod {
  i: number;
  r: number;
  z: number;
  vz: number;
  /** Spring target on the axis, with its stiffness (k) and damping (c). null: rolls freely. */
  to: number | null;
  k: number;
  c: number;
  rot: number;
  held: number;
  mess: number;
  /** How far the discs are apart, and how fast that changes. */
  sp: number;
  sv: number;
  /** The empty paper band of a payment that moved 0. */
  band: boolean;
}

let words = () => {};
/** Called whenever the sentence or a button may have to change. */
export const onWords = (f: () => void) => {
  words = f;
};

const SPRINGS = ['ap', 'bul', 'ell', 'dome', 'nx', 'nr', 'oz'] as const;
const spring = (x: number, k: number, c: number) => ({
  x,
  v: 0,
  to: x,
  k,
  c,
  step(d: number) {
    this.v += ((this.to - this.x) * this.k - this.v * this.c) * d;
    this.x += this.v * d;
  },
  set(x: number) {
    this.x = this.to = x;
    this.v = 0;
  },
});
export const S = {
  ap: spring(0, 260, 24),
  bul: spring(0, 420, 11),
  ell: spring(0, 300, 7),
  dome: spring(0, 500, 12),
  nx: spring(0, 340, 9),
  nr: spring(0, 260, 8),
  oz: spring(0, 340, 12),
  rods: [] as Rod[],
  train: 0,
  trainV: 0,
  left: 300.12,
  shown: 300.12,
  count: 0,
  frozen: 0,
  trainTo: 0,
  outV: 0,
  back: [RH, 0, 0] as Vec3,
  key: 's0' as Line,
  view: 'own' as 'own' | 'out',
  no: null as boolean | null,
  gen: null as Generator<undefined, unknown> | null,
  play: true,
  hot: false,
  want: false,
  near: false,
  lip: 0,
  shut: false,
  t: 0,
};
export const queued = () => S.want && !S.hot;
const mk = (i: number, z = FAR): Rod => ({
  i,
  r: rad(AMT[i]),
  z,
  vz: 0,
  to: null,
  k: 0,
  c: 0,
  rot: 0,
  held: 0,
  mess: 0,
  sp: 0,
  sv: 0,
  band: false,
});
export function step(d: number) {
  S.t += d;
  for (const n of SPRINGS) S[n].step(d);
  if (S.ap.x < 0) {
    // blades meet: the whole word takes the hit
    const hit = -S.ap.v;
    S.ap.x = 0;
    S.ap.v *= -0.12;
    if (hit > 2) {
      S.nx.v -= 4.6;
      S.nr.v += 2.2;
      S.oz.v -= 2.6;
      S.bul.v -= 1.6;
      S.ell.v += 2;
      S.dome.v += 2.6;
    }
  }
  for (const r of S.rods) {
    if (r.to !== null) r.vz += ((r.to - r.z) * r.k - r.vz * r.c) * d;
    r.z += r.vz * d;
    r.sv += (-r.sp * 210 - r.sv * 7) * d;
    r.sp += r.sv * d;
    // discs part, then clack together
    if (r.sp < 0) {
      r.sp = 0;
      r.sv *= -0.35;
    }
  }
  S.rods = S.rods.filter((r) => r.z > -4.6);
  S.shown += (S.left - S.shown) * Math.min(1, d * 7);
  S.lip *= Math.exp(-3 * d);
}
function* wait(s: number) {
  const e = S.t + s;
  while (S.t < e) yield;
}
const say = (k: Line) => {
  S.key = k;
  words();
};
function* pass(i: 0 | 1, s: number) {
  // small: the gate sizes itself and lets it through
  const r = mk(i);
  S.rods.push(r);
  r.vz = -s;
  r.rot = 1.2;
  S.ap.to = r.r * 1.25 + 0.05;
  say(`p${i}`);
  while (r.z > -4.5) {
    r.rot = Math.max(0, r.z) * 0.22;
    if (r.z < 0.3) S.left = LEFT[i];
    yield;
  }
  S.rods = S.rods.filter((x) => x !== r);
}
function* arrive(i: 2 | 3, r?: Rod) {
  S.frozen = 0;
  S.ap.to = rad(AMT[i]) * 1.3;
  say(`a${i}`);
  if (r) {
    // a refused roll backs up, then charges again
    r.to = rest() + 0.7;
    r.k = 60;
    r.c = 9;
    const e = S.t + 0.34;
    while (S.t < e) {
      r.mess *= 0.9;
      yield;
    }
    r.to = null;
  } else S.rods.push((r = mk(i)));
  r.vz = -7;
  while (r.z > HOLD + 0.35) {
    r.rot = (r.z - HOLD) * 0.25;
    yield;
  }
  r.to = HOLD;
  r.k = 240;
  r.c = 13;
  S.ap.to = r.r;
  S.ap.v = -2;
  S.bul.to = 0.03;
  S.bul.v = 0.9;
  S.ell.to = 0.12;
  S.left = LEFT[i];
  say(`h${i}`);
  const e = S.t + 0.7;
  while (S.t < e) {
    r.held = Math.min(1, r.held + 0.12);
    r.rot *= 0.9;
    yield;
  }
  r.rot = 0;
  return r;
}
function* release(r: Rod) {
  S.count = 0;
  S.ap.to = RH;
  S.bul.to = 0;
  S.ell.to = 0;
  yield* wait(0.16);
  r.to = null;
  r.vz = -1.5;
  while (r.z > -4.5) {
    r.vz -= 0.18;
    r.held = Math.max(0, r.held - 0.05);
    yield;
  }
  S.rods = S.rods.filter((x) => x !== r);
}
function* hold(r: Rod, sec: number, mine = false) {
  const e = S.t + (sec * (S.count || 90)) / 90;
  let p = S.t + 0.9;
  while (S.t < e) {
    S.count = (90 * (e - S.t)) / sec;
    // the agent keeps pushing
    if (S.t > p) {
      p = S.t + 1.5;
      r.vz -= 1.5;
      S.bul.v += 0.42;
      S.ell.v += 0.35;
      if (mine) S.lip = 1;
    }
    // a hand near the gate makes it tense up
    if (mine) {
      const n = S.near;
      S.ap.to = r.r * (n ? 0.94 : 1);
      r.to = HOLD + (n ? 0.1 : 0);
      S.bul.to = n ? 0.012 : 0.03;
      if (n) S.lip = Math.max(S.lip, 0.7);
      if (S.want) return true;
    }
    yield;
  }
  S.count = 0;
  return false;
}
export const slam = () => {
  S.ap.k = 2600;
  S.ap.c = 30;
  S.ap.to = -0.04;
  S.shut = true;
};
function* veto(r: Rod) {
  S.want = false;
  S.frozen = Math.min(90, Math.ceil(S.count)) || 90;
  S.count = 0;
  S.ap.to = r.r * 0.93;
  S.bul.to = 0;
  S.ell.to = 0;
  r.to = HOLD - 0.14;
  r.k = 900;
  r.c = 20;
  S.dome.v = -1;
  yield* wait(0.09);
  r.to = null;
  r.vz = 17;
  S.left = 275.66;
  say('v');
  while (r.z - LEN < ZB + 0.06) yield;
  slam();
  while (S.ap.x > 0.001 && S.ap.v <= 0) yield;
  r.to = rest();
  r.k = 38;
  r.c = 5.2;
  r.sv = 6.5;
  const e = S.t + 1.7;
  while (S.t < e) {
    r.held = Math.max(0, r.held - 0.07);
    r.mess = Math.min(1, r.mess + 0.05);
    yield;
  }
}
export const calmGate = () => {
  S.ap.k = 260;
  S.ap.c = 24;
  S.shut = false;
  S.bul.to = S.ell.to = 0;
};
const leave = () => {
  for (const x of S.rods)
    if (x.z < HOLD - 0.3) {
      x.to = null;
      x.vz = -8;
    } else {
      x.to = FAR + 3;
      x.k = 14;
      x.c = 3;
    }
};
export function* show(from = 0) {
  S.no = null;
  S.hot = false;
  if (!from) {
    S.frozen = S.count = 0;
    calmGate();
    S.rods = [];
    S.left = S.shown = 300.12;
    S.ap.to = RH;
    say('s0');
    yield* wait(0.8);
    yield* pass(0, 4.6);
    yield* wait(0.25);
    yield* pass(1, 4.6);
    S.ap.to = RH;
    yield* wait(0.3);
    const r = yield* arrive(2);
    yield* hold(r, 4.5);
    say('r2');
    yield* release(r);
    yield* wait(0.8);
  }
  let r = S.rods.find((x) => x.i === 3 && x.z > HOLD - 0.3);
  if (!r || r.held < 1 || S.key === 'v') {
    const others = S.rods.some((x) => x !== r);
    calmGate();
    if (others) {
      S.ap.to = RH;
      leave();
      yield* wait(0.6);
      S.rods = S.rods.filter((x) => x === r);
    }
    r = yield* arrive(3, r);
  }
  S.hot = true;
  say('h3');
  S.no = yield* hold(r, 18, true);
  S.hot = false;
  if (S.no) yield* veto(r);
  else {
    say('r3');
    yield* release(r);
  }
  words();
  yield* wait(3.4);
  // the last record: over the limit, so only an empty band goes through and the money stays outside
  const mark = S.frozen;
  leave();
  yield* wait(0.7);
  S.rods = [];
  S.frozen = 0;
  calmGate();
  S.ap.to = RH;
  yield* wait(0.3);
  const q = mk(4),
    b = mk(4);
  b.band = true;
  S.rods.push(q, b);
  q.vz = -6.5;
  say('p4');
  while (q.z > HOLD + 0.2) {
    b.z = q.z - LEN + 0.3;
    yield;
  }
  q.to = HOLD;
  q.k = 200;
  q.c = 16;
  S.bul.v = 0.9;
  const e = S.t + 0.6;
  while (S.t < e) {
    b.z = q.z - LEN + 0.3;
    yield;
  }
  b.vz = 0;
  q.to = rest() - 0.05;
  q.k = 26;
  q.c = 7;
  yield* wait(1.3);
  while (b.z > -4.5) {
    b.vz -= 0.035;
    yield;
  }
  S.rods = [q];
  yield* wait(1.2);
  if (S.no) {
    leave();
    yield* wait(0.5);
    slam();
    S.frozen = mark;
    yield* wait(0.25);
    const k = mk(3);
    k.mess = 1;
    k.to = rest();
    k.k = 30;
    k.c = 8;
    S.rods = [k];
    say('v');
    yield* wait(1.6);
  }
  S.play = false;
  words();
}
export function pose(k: Pose) {
  S.rods = [];
  S.gen = null;
  S.play = S.want = S.hot = false;
  S.count = S.frozen = S.outV = S.lip = 0;
  S.no = null;
  calmGate();
  for (const n of SPRINGS) if (n !== 'ap') S[n].set(0);
  S.view = k === 'outside' ? 'out' : 'own';
  S.train = 0.95;
  S.trainV = 0;
  const put = (i: number, z: number, h = 0) => {
    const r = mk(i, z);
    r.held = h;
    S.rods.push(r);
    return r;
  };
  if (k === 'intro') {
    S.ap.set(rad(3.21) * 1.25 + 0.05);
    S.left = 299.12;
    S.key = 'p1';
    put(0, -0.9);
    put(1, 0.7);
    if (!V.phone) put(2, 3.05);
  }
  if (k === 'held' || k === 'outside') {
    S.ap.set(rad(30.33));
    S.bul.set(0.03);
    S.ell.set(0.12);
    S.left = 245.33;
    S.count = 87;
    S.hot = true;
    S.key = 'h3';
    put(3, HOLD, 1);
  }
  if (k === 'vetoed') {
    S.ap.set(0);
    S.shut = true;
    S.left = 275.66;
    S.key = 'v';
    S.frozen = 87;
    S.no = true;
    put(3, rest()).mess = 1;
  }
  if (k === 'released') {
    S.ap.set(RH);
    S.left = 245.33;
    S.key = 'r3';
    S.no = false;
    put(3, 0.15);
  }
  if (k === 'outside') outGate();
  S.shown = S.left;
  words();
}
// outside, the ring must not hint that something is held: relaxed, one opening for every payment
export function outGate() {
  S.back = [S.ap.to, S.bul.to, S.ell.to];
  calmGate();
  S.ap.set(ROUT * 1.2);
  S.bul.set(0);
  S.ell.set(0);
}
