// The same scene drawn as SVG: shown until the graphics card is ready, and for good where there is no WebGL.
import { S } from './story.ts';
import { D, LAB, NB, ND, NPOLY, RH, RO, ROUT, V, ZB, thk, type Vec3 } from './view.ts';

export function flatSvg() {
  const e: string[] = [],
    P = (x: number, y: number, z: number): Vec3 => {
      const q = 1 - V.k * z;
      return [V.ox + (V.s * (x + V.a * z)) / q, V.oy - (V.s * (y - V.b * z)) / q, V.s / q];
    };
  const N = NPOLY.map((p) => [p[0] + V.nx, p[1] + V.ny]),
    out = S.view === 'out',
    hole = P(0, 0, 0),
    f2 = (x: number) => x.toFixed(1);
  const disc = (z: number, r: number, f: string) => {
    const p = P(0, 0, z);
    e.push(`<circle cx="${p[0]}" cy="${p[1]}" r="${r * p[2]}" fill="${f}"/>`);
  };
  const poly = (z: number, f: string) =>
    e.push(`<polygon points="${N.map((p) => P(p[0], p[1], z).slice(0, 2)).join(' ')}" fill="${f}"/>`);
  const ring = (z: number, f: string) => {
    const p = P(0, 0, z);
    e.push(
      `<circle cx="${p[0]}" cy="${p[1]}" r="${((RH + RO) / 2) * p[2]}" fill="none" stroke="${f}" stroke-width="${(RO - RH) * p[2]}"/>`,
    );
  };
  e.push(
    `<defs><clipPath id="hole"><circle cx="${hole[0]}" cy="${hole[1]}" r="${RH * hole[2]}"/></clipPath><linearGradient id="nf" gradientUnits="userSpaceOnUse" x1="0" y1="${V.oy - V.s}" x2="${V.s * 0.6}" y2="${V.oy + V.s * 0.5}"><stop stop-color="#3C4A42"/><stop offset="1" stop-color="#0B1410"/></linearGradient></defs>`,
  );
  const stretch = `<g transform="translate(${hole[0]} ${hole[1]}) rotate(${V.phone ? -52 : 33}) scale(${1 + S.bul.x + S.ell.x * 0.35} ${1 + S.bul.x - S.ell.x * 0.35}) rotate(${V.phone ? 52 : -33}) translate(${-hole[0]} ${-hole[1]})">`;
  for (let i = 0; i < 24; i++) poly(-D + (D * i) / 24, '#0A2A1B');
  poly(0, 'url(#nf)');
  e.push(stretch);
  for (let i = 0; i < 24; i++) ring(-D + (D * i) / 24, '#0A2A1B');
  ring(0, 'url(#nf)');
  const lit = out ? 0 : S.frozen || S.count;
  for (let i = 0; i < 90; i++) {
    const a = ((i + 0.5) / 90) * 6.28318,
      q = (r: number) => `${f2(hole[0] + Math.sin(a) * r * V.s)} ${f2(hole[1] - Math.cos(a) * r * V.s)}`;
    e.push(
      `<path d="M${q(0.854)}L${q(0.922)}" stroke="${i < lit ? (S.frozen ? '#F7F8F0' : '#FF4015') : '#000'}" stroke-width="${V.s * 0.026}"/>`,
    );
  }
  if (S.ap.x < RH - 0.02) {
    e.push('<g clip-path="url(#hole)">'); // the same nine blades, from the same curve
    for (let i = 0; i < NB; i++) {
      const th = (i / NB) * 6.2832 + (RH - S.ap.x) * 1.5,
        c = Math.cos(th),
        s = Math.sin(th),
        R = RH + 0.12,
        pt: number[][] = [];
      for (let k = -14; k <= 14; k++) {
        const t = (k / 14) * R * 0.98;
        pt.push([S.ap.x + 0.32 * t * t, t]);
      }
      pt.push([R * 1.4, R], [R * 1.4, -R]);
      e.push(
        `<polygon points="${pt
          .map(([n, t]) =>
            P(c * n - s * t, s * n + c * t, 0)
              .slice(0, 2)
              .map(f2),
          )
          .join(' ')}" fill="${['#2C3B33', '#1E2B24', '#3A4A41'][i % 3]}" stroke="#07110C" stroke-width="1.5"/>`,
      );
    }
    e.push('</g>');
  }
  e.push('</g>');
  const list = (
    out ? (S.shut ? [0.62, 1.62, 2.62] : [-0.05, 0.95, 1.95]).map((z) => ({ z, r: ROUT, held: 0, i: -1 })) : [...S.rods]
  ).sort((a, b) => a.z - b.z);
  for (const r of list)
    for (let j = (out ? 2 : ND) - 1; j >= 0; j--) {
      const z = r.z - j * thk(r.r);
      if (z < ZB) continue;
      const c = r.held ? ['#A82408', '#FF4015'] : ['#A9B8A4', '#F3F4EC'];
      disc(z - thk(r.r) * 0.6, r.r, c[0]);
      disc(z, r.r, c[1]);
      if (!j) {
        const p = P(0, 0, z);
        e.push(
          `<text x="${p[0]}" y="${p[1] + r.r * p[2] * 0.16}" text-anchor="middle" font-size="${r.r * p[2] * 0.46}" font-weight="850" fill="#07110C">${out ? '•••••' : LAB[r.i]}</text>`,
        );
      }
    }
  return `<svg width="100%" height="100%" viewBox="0 0 ${V.W} ${V.H}">${e.join('')}</svg>`;
}
