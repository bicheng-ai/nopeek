// The 3D picture. Plain WebGL 2, no library.
import { bladeBuf, blades, discMesh, lathe, nMesh, ringMesh } from './meshes.ts';
import { FS, VS } from './shaders.ts';
import { S } from './story.ts';
import { AMT, D, LAB, ND, PITCH, RH, ROUT, TH, V, rad, thk } from './view.ts';

interface Mesh {
  b: WebGLBuffer;
  n: number;
}
/** Mesh, material, matrix, bulge, colour, material numbers, texture. */
type Item = [Mesh, number, number[], number[], number[], number[], WebGLTexture?];
type Paint = (x: CanvasRenderingContext2D, z: number) => void;

const hex = (h: string) => [1, 3, 5].map((i) => Math.pow(parseInt(h.slice(i, i + 2), 16) / 255, 2.2));
const face = (x: CanvasRenderingContext2D, px: number) => {
  x.font = `850 ${px}px "Archivo Variable",sans-serif`;
  x.fontStretch = 'expanded';
};
const word =
  (s: string): Paint =>
  (x, z) => {
    face(x, 100);
    const f = 100 * Math.min((z * 0.61) / x.measureText(s).width, 2.3);
    face(x, f);
    x.fillText(s, z / 2, z / 2 + f * 0.35);
  };
const around =
  (l: [string, number][], r: number, f: number): Paint =>
  (x, z) =>
    l.forEach(([s, a]) => {
      x.setTransform(1, 0, 0, 1, z / 2, z / 2);
      x.rotate(a * 6.283185);
      face(x, f * z);
      x.fillText(s, 0, (-r * z) / 2 + f * z * 0.35);
    });
const mat = (x = 0, y = 0, z = 0, rz = 0, tilt = 0) => {
  const c = Math.cos(rz),
    s = Math.sin(rz);
  return [c, s, 0, 0, -s, c, 0, 0, tilt * 0.5, tilt * 0.35, 1, 0, x, y, z, 1];
};

/** Compiles the scene. Returns the function that draws the current state of the story. */
export async function createRenderer(gl: WebGL2RenderingContext) {
  const cv = gl.canvas;
  const css = getComputedStyle(document.documentElement),
    colour = (k: string) => hex(css.getPropertyValue('--' + k).trim()),
    PAL = { ground: colour('ground'), ink: colour('ink'), held: colour('held'), paper: colour('paper') };
  function mesh(d: number[] | Float32Array): Mesh {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, d instanceof Float32Array ? d : new Float32Array(d), gl.DYNAMIC_DRAW);
    return { b, n: d.length / 6 };
  }
  function stamp(paint: Paint, z = 512) {
    // r: ink, g: blurred copy used as relief
    const c = document.createElement('canvas');
    c.width = c.height = z;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    const get = (bl: number) => {
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.filter = 'none';
      x.fillStyle = '#000';
      x.fillRect(0, 0, z, z);
      x.filter = bl ? `blur(${bl}px)` : 'none';
      x.fillStyle = '#fff';
      x.textAlign = 'center';
      x.textBaseline = 'alphabetic';
      paint(x, z);
      return x.getImageData(0, 0, z, z);
    };
    const a = get(0),
      b = get(3);
    for (let i = 0; i < a.data.length; i += 4) a.data[i + 1] = b.data[i];
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    return t;
  }
  const sh = (t: number, s: string) => {
    const x = gl.createShader(t)!;
    gl.shaderSource(x, s);
    gl.compileShader(x);
    return x;
  };
  const P = gl.createProgram(),
    shaders = [sh(gl.VERTEX_SHADER, VS), sh(gl.FRAGMENT_SHADER, FS)];
  shaders.forEach((x) => gl.attachShader(P, x));
  gl.bindAttribLocation(P, 0, 'aP');
  gl.bindAttribLocation(P, 1, 'aN');
  gl.linkProgram(P);
  const par = gl.getExtension('KHR_parallel_shader_compile');
  while (par && !gl.getProgramParameter(P, par.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 16));
  if (!gl.getProgramParameter(P, gl.LINK_STATUS))
    throw Error(shaders.map((x) => gl.getShaderInfoLog(x)).join('') + gl.getProgramInfoLog(P));
  gl.useProgram(P);
  const U = new Proxy({} as Record<string, WebGLUniformLocation | null>, {
    get: (o, k: string) => (o[k] ??= gl.getUniformLocation(P, k)),
  });
  gl.bindVertexArray(gl.createVertexArray());
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  const w = 14,
    G = {
      n: mesh(nMesh()),
      o: mesh(ringMesh()),
      b: mesh(bladeBuf),
      wall: mesh(
        [
          [-w, -w],
          [w, -w],
          [w, w],
          [-w, -w],
          [w, w],
          [-w, w],
        ].flatMap((p) => [...p, -D, 0, 0, 1]),
      ),
      bore: mesh(
        lathe([
          [RH + 0.03, -D, -1, 0],
          [RH + 0.03, -5, -1, 0],
          [RH + 0.03, -5, 0, 1],
          [0, -5, 0, 1],
        ]),
      ),
      rod: AMT.map((a) => mesh(discMesh(rad(a)))),
      band: mesh(discMesh(rad(60) + 0.026, 0.4)),
      out: mesh(discMesh(ROUT)),
    };
  const txs = [
    ...[...LAB, '•••••'].map((s) => stamp(word(s))),
    stamp(
      around(
        [0, 1, 2, 3, 4, 5, 6, 7].map((i): [string, number] => ['0', i / 8]),
        0.835,
        0.085,
      ),
    ),
    stamp(
      around(
        [90, 15, 30, 45, 60, 75].map((n): [string, number] => [String(n), n / 90]),
        0.752,
        0.042,
      ),
      1024,
    ),
  ];
  const shTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, shTex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 2048, 2048);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  const shFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, shFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shTex, 0);
  gl.drawBuffers([gl.NONE]);
  gl.enable(gl.DEPTH_TEST);

  /** The sun: direction and shadow matrix. */
  function light() {
    const l = [V.phone ? -0.42 : 0.5, 0.8, 1.0],
      q = Math.hypot(...l),
      L = l.map((x) => x / q);
    const r = [L[2], 0, -L[0]].map((x) => x / Math.hypot(L[0], L[2])),
      u = [L[1] * r[2] - L[2] * r[1], L[2] * r[0] - L[0] * r[2], L[0] * r[1] - L[1] * r[0]],
      e = 4.6,
      cx = -1,
      f = 7;
    const LV = [
      r[0] / e,
      u[0] / e,
      -L[0] / f,
      0,
      r[1] / e,
      u[1] / e,
      -L[1] / f,
      0,
      r[2] / e,
      u[2] / e,
      -L[2] / f,
      0,
      (-cx * r[0]) / e,
      (-cx * u[0]) / e,
      (cx * L[0]) / f,
      1,
    ];
    return { L, LV };
  }

  /** eye: small shift of the viewpoint with the pointer. taps: shadow samples, more is smoother and slower. */
  return function draw(eye: { x: number; y: number }, taps: number) {
    const { L, LV } = light();
    blades(S.ap.x, (RH - S.ap.x) * 1.5, S.dome.x);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.b.b);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, bladeBuf);
    const def = [S.bul.x, S.ell.x * 0.35, V.phone ? 0.9 : -0.57, 1],
      no = [0, 0, 0, 0],
      out = S.view === 'out',
      it: Item[] = [];
    it.push([G.n, 2, mat(V.nx + S.nx.x * 0.35, V.ny, S.oz.x * 0.25, S.nr.x * 0.5), no, PAL.ink, [0, 0, 0, 0]]);
    it.push([
      G.o,
      3,
      mat(0, 0, S.oz.x * 0.5),
      def,
      PAL.ink,
      [out ? 0 : S.frozen || S.count, S.frozen ? 1 : 0, out ? 0 : S.lip, out ? 0 : 1],
      txs[7],
    ]);
    if (S.ap.x < RH - 0.02) it.push([G.b, 4, mat(0, 0, S.oz.x * 0.5), def, PAL.ink.map((x) => x * 1.6 + 0.006), no]);
    const mix = (h: number) => PAL.paper.map((x, i) => x + (PAL.held[i] - x) * h);
    const stack = (
      g: Mesh,
      z: number,
      r: number,
      col: number | number[],
      k: number[],
      tx: WebGLTexture,
      sp = 0,
      mess = 0,
      nd = ND,
    ) => {
      for (let j = 0; j < nd; j++) {
        const a = j * 2.4 + r * 9,
          m = ((0.012 + mess * 0.05 + sp * 0.16) * r) / 0.4;
        it.push([
          g,
          5,
          mat(
            Math.cos(a) * m,
            Math.sin(a * 1.7) * m,
            z - j * (thk(r) + sp * (1 + 0.7 * Math.sin(j * 1.9)) * 0.42),
            0,
            Math.sin(a * 2.3) * (mess * 0.1 + sp * 0.5),
          ),
          no,
          typeof col === 'object' ? col : mix(Math.min(1, Math.max(0, col * (ND + 1) - (ND - 1 - j)))),
          [0, r, j ? 0 : k[2], k[3]],
          tx,
        ]);
      }
    };
    if (out)
      for (let i = -4; i < 7; i++) stack(G.out, S.train + i * PITCH, ROUT, PAL.paper, [0, 0, 1, 0], txs[5], 0, 0, 2);
    else
      for (const r of S.rods) {
        if (r.band) stack(G.band, r.z, rad(60) + 0.026, PAL.paper, [0, 0, 2, 0], txs[6], 0, 0, 2);
        else stack(G.rod[r.i], r.z, r.r, r.held, [0, 0, 1, r.rot], txs[r.i], r.sp, r.mess);
      }
    const go = (a: Item) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, a[0].b);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      gl.uniform1i(U.uMat, a[1]);
      gl.uniformMatrix4fv(U.uM, false, a[2]);
      gl.uniform4fv(U.uDef, a[3]);
      gl.uniform3fv(U.uCol, a[4]);
      gl.uniform4fv(U.uK, a[5]);
      if (a[6]) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, a[6]);
      }
      gl.drawArrays(gl.TRIANGLES, 0, a[0].n);
    };
    gl.uniformMatrix4fv(U.uLV, false, LV);
    gl.uniform1i(U.uSh, 0);
    gl.uniform1i(U.uTx, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, txs[0]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.uniform1i(U.uDepth, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shFb);
    gl.viewport(0, 0, 2048, 2048);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    it.forEach(go);
    gl.uniform1i(U.uDepth, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shTex);
    gl.uniform4f(U.uView, (V.s * 2) / V.W, (V.s * 2) / V.H, (V.ox * 2) / V.W - 1, 1 - (V.oy * 2) / V.H);
    gl.uniform3f(U.uCam, V.a + eye.x, -V.b + eye.y, V.k);
    const zn = 8.5,
      zf = -6,
      B = (1 - V.k * zf + 1 - V.k * zn) / (zf - zn);
    gl.uniform2f(U.uZ, -(1 - V.k * zn) - B * zn, B);
    const rd = new Float32Array(28);
    (out
      ? [0, 1, 2, 3, 4, 5].map((i) => [S.train + (i - 1) * PITCH - TH * 2, S.train + (i - 1) * PITCH, ROUT, 0])
      : S.rods.slice(0, 7).map((r) => [r.z - thk(r.r) * (r.band ? 2 : ND), r.z, r.r, r.held])
    ).forEach((q, i) => rd.set(q, i * 4));
    gl.uniform4fv(U.uRod, rd);
    gl.uniform2f(U.uN, V.nx, V.ny);
    gl.uniform2f(U.uSw, V.a * 5, -V.b * 5);
    gl.uniform1i(U.uTap, taps);
    gl.uniform3fv(U.uG, PAL.ground);
    gl.uniform3fv(U.uAcc, PAL.held);
    gl.uniform3fv(U.uInk, PAL.ink);
    gl.uniform3fv(U.uL, L);
    it.push([G.bore, 1, mat(), no, PAL.ground, no], [G.wall, 0, mat(), no, PAL.ground, no]);
    it.forEach(go);
  };
}
