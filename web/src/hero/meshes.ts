// Geometry: everything is triangles of [position, normal].
import { D, NB, NPOLY, RH, RO, ZB, thk, type Vec2 } from './view.ts';

/** [radius, z, normal r, normal z], and a 1 at the end when no surface follows this point. */
type ProfilePoint = number[];
export function lathe(pr: ProfilePoint[], seg = 128) {
  const o: number[] = [];
  for (let i = 0; i < pr.length - 1; i++) {
    const a = pr[i],
      b = pr[i + 1];
    if (a[4]) continue;
    for (let j = 0; j < seg; j++) {
      const f = (p: ProfilePoint, t: number) => {
        const c = Math.cos(t),
          s = Math.sin(t);
        return [p[0] * c, p[0] * s, p[1], p[2] * c, p[2] * s, p[3]];
      };
      const t = (j / seg) * 6.283185307,
        u = ((j + 1) / seg) * 6.283185307,
        A = f(a, t),
        B = f(b, t),
        C = f(b, u),
        E = f(a, u);
      o.push(...A, ...B, ...C, ...A, ...C, ...E);
    }
  }
  return o;
}
const arc = (cx: number, cz: number, r: number, a0: number, a1: number, n = 8): ProfilePoint[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n,
      c = Math.cos(a),
      s = Math.sin(a);
    return [cx + r * c, cz + r * s, c, s];
  });
const H = Math.PI / 2;
export function discMesh(r: number, hollow = 0) {
  const b = Math.min(0.022, r * 0.2),
    z = -thk(r);
  const edge = [...arc(r - b, -b, b, H, 0, 6), ...arc(r - b, z + b, b, 0, -H, 6)];
  if (hollow)
    return lathe([
      [hollow, z, -1, 0],
      [hollow, 0, -1, 0, 1],
      [hollow, 0, 0, 1],
      [r - b, 0, 0, 1],
      ...edge,
      [hollow, z, 0, -1],
    ]);
  const m = r * 0.86,
    q = Math.min(0.02, r * 0.1);
  return lathe([
    [0, -q, 0, 1],
    [m - q, -q, 0, 1],
    [m - q, -q, -0.7, 0.7],
    [m, 0, -0.7, 0.7],
    [m, 0, 0, 1],
    [r - b, 0, 0, 1],
    ...edge,
    [0, z, 0, -1],
  ]);
}
export function ringMesh() {
  const b = 0.05,
    g = (r: number, d = 0.011) => [
      [r - d, 0, 0, 1],
      [r - d, 0, 0.7, 0.7],
      [r, -d, 0.7, 0.7],
      [r, -d, -0.7, 0.7],
      [r + d, 0, -0.7, 0.7],
      [r + d, 0, 0, 1],
    ]; // two turned grooves frame the seconds
  return lathe(
    [
      ...arc(RH + b, -b, b, Math.PI, H, 10),
      ...g(0.832),
      ...g(0.944, 0.006),
      ...arc(RO - b, -b, b, H, 0, 10),
      [RO, -D, 1, 0, 1],
      [RH, -D, -1, 0],
      [RH, -b, -1, 0],
    ],
    256,
  );
}
export function nMesh() {
  // rounded in both directions, so every edge can hold a line of light
  const b = 0.05,
    m0 = NPOLY.length,
    out: number[][] = [],
    o: number[] = [];
  NPOLY.forEach((p, i) => {
    const u = (a: Vec2, c: Vec2) => {
        const x = c[0] - a[0],
          y = c[1] - a[1],
          l = Math.hypot(x, y);
        return [x / l, y / l];
      },
      A = u(NPOLY[(i + m0 - 1) % m0], p),
      B = u(p, NPOLY[(i + 1) % m0]);
    const cr = A[0] * B[1] - A[1] * B[0],
      sg = Math.sign(cr),
      turn = Math.atan2(cr, A[0] * B[0] + A[1] * B[1]),
      R = sg > 0 ? 0.056 : 0.036,
      t = R * Math.tan(Math.abs(turn) / 2),
      nA = [A[1], -A[0]];
    const c = [p[0] - A[0] * t - nA[0] * R * sg, p[1] - A[1] * t - nA[1] * R * sg];
    for (let j = 0; j <= 6; j++) {
      const a = (turn * j) / 6,
        n = [nA[0] * Math.cos(a) - nA[1] * Math.sin(a), nA[0] * Math.sin(a) + nA[1] * Math.cos(a)];
      out.push([c[0] + n[0] * R * sg, c[1] + n[1] * R * sg, ...n]);
    }
  });
  const m = out.length,
    rows = [...Array(9)].map((_, i) => {
      const a = H * (1 - i / 8),
        d = b * (1 - Math.cos(a));
      return {
        p: out.map((q) => [q[0] - q[2] * d, q[1] - q[3] * d]),
        z: -b + b * Math.sin(a),
        c: Math.cos(a),
        s: Math.sin(a),
      };
    });
  rows.push({ p: out, z: -D, c: 1, s: 0 });
  for (let k = 0; k < rows.length - 1; k++)
    for (let i = 0; i < m; i++) {
      const A = rows[k],
        B = rows[k + 1],
        j = (i + 1) % m,
        v = (R: (typeof rows)[number], q: number) => [
          ...R.p[q].slice(0, 2),
          R.z,
          out[q][2] * R.c,
          out[q][3] * R.c,
          R.s,
        ];
      o.push(...v(A, i), ...v(B, i), ...v(B, j), ...v(A, i), ...v(B, j), ...v(A, j));
    }
  // ear clipping for the front
  const f = rows[0].p,
    id = f.map((_, i) => i),
    cr = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let g = 0; id.length > 2 && g < 400; g++)
    for (let i = 0; i < id.length; i++) {
      const a = f[id[(i + id.length - 1) % id.length]],
        c = f[id[i]],
        e = f[id[(i + 1) % id.length]];
      if (cr(a, c, e) <= 1e-9) continue;
      if (
        id.some((q) => {
          const p = f[q];
          return p !== a && p !== c && p !== e && cr(a, c, p) >= 0 && cr(c, e, p) >= 0 && cr(e, a, p) >= 0;
        })
      )
        continue;
      for (const p of [a, c, e]) o.push(p[0], p[1], 0, 0, 0, 1);
      id.splice(i, 1);
      break;
    }
  return o;
}
/** Filled by blades() before every frame. */
export const bladeBuf = new Float32Array(NB * 28 * 3 * 6 * 6);
export function blades(ap: number, sw: number, dome: number) {
  // each blade leans, so it sits over one neighbour and under the other
  const Rc = RH + 0.05,
    K = 0.32,
    sl = 0.14,
    N = 28;
  let w = 0;
  for (let i = 0; i < NB; i++) {
    const th = (i / NB) * 6.2832 + sw,
      nx = Math.cos(th),
      ny = Math.sin(th),
      tx = -ny,
      ty = nx;
    const e = (t: number) => ap + K * t * t;
    let Tm = Rc;
    for (let k = 0; k < 12; k++) Tm = Math.sqrt(Math.max(0.0004, Rc * Rc - Math.min(Rc * 0.999, e(Tm)) ** 2));
    const v = (u: number, row: number) => {
      const t = u * Tm,
        ed = e(t),
        no =
          row === 0
            ? Math.sqrt(Math.max(0, Rc * Rc - t * t))
            : row === 1
              ? Math.min(ed + 0.016, Math.max(ed, Math.sqrt(Math.max(0, Rc * Rc - t * t))))
              : ed;
      const x = nx * no + tx * t,
        y = ny * no + ty * t,
        z = ZB + sl * t + dome * (1 - (x * x + y * y) / (Rc * Rc)) - (row === 2 ? 0.012 : row === 3 ? 0.05 : 0);
      const N3 = row < 2 ? [-tx * sl, -ty * sl, 1] : row === 2 ? [-nx * 0.7, -ny * 0.7, 0.7] : [-nx, -ny, 0];
      return [x, y, z, ...N3];
    };
    for (let j = 0; j < N; j++) {
      const a = (j / N) * 2 - 1,
        b = ((j + 1) / N) * 2 - 1;
      for (let r = 0; r < 3; r++) {
        const A = v(a, r),
          B = v(b, r),
          C = v(b, r + 1),
          E = v(a, r + 1);
        for (const q of [A, B, C, A, C, E]) {
          bladeBuf.set(q, w);
          w += 6;
        }
      }
    }
  }
}
