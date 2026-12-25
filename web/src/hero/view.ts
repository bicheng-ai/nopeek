// Sizes of the word NO and the camera, shared by the story, the 3D picture and the flat fallback.
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** Radius of the hole and of the O, depth, size and stem of the N, thickness and number of discs in a roll, blades. */
export const RH = 0.625,
  RO = 1,
  D = 0.46,
  NW = 1.74,
  NH = 1.95,
  ST = 0.5,
  TH = 0.13,
  ND = 10,
  LEN = TH * ND,
  ZB = -0.15,
  NB = 9;
/** The recorded testnet payments shown here, in cUSDC, and what is left of the budget after each. */
export const AMT = [1, 3.21, 20.25, 30.33, 60],
  LAB = ['1.00', '3.21', '20.25', '30.33', '60.00'],
  LEFT = [299.12, 295.91, 275.66, 245.33];
export const rad = (amount: number) => 0.0705 * Math.sqrt(amount); // end-face area is proportional to the amount
export const thk = (r: number) => TH * Math.min(1, 0.45 + r * 1.8); // small payments are short rolls too
export const ROUT = 0.28; // outside, every payment has this radius
export const PITCH = 1;

export const NPOLY = (
  [
    [0, 0],
    [ST, 0],
    [ST, NH - 0.92],
    [NW - ST, 0],
    [NW, 0],
    [NW, NH],
    [NW - ST, NH],
    [NW - ST, 0.92],
    [ST, NH],
    [0, NH],
  ] as Vec2[]
).map((p): Vec2 => [p[0] - NW / 2, p[1] - NH / 2]);

/** Canvas size (W, H), scale (s), centre of the O (ox, oy) and of the N (nx, ny), slant of the view (a, b), perspective (k). */
export const V = { W: 0, H: 0, s: 1, ox: 0, oy: 0, nx: 0, ny: 0, a: 0, b: 0, k: 0.1, phone: false, still: false };

export const rest = () => (V.phone ? 1.55 : 1.7); // where a refused roll lies
export const HOLD = 1.02; // where the visible end sits while held
export const FAR = 6.2;

/** iPhones and iPads showed the 3D picture as a black screen (in Facebook's browser), so they get the drawn one. */
export const isIOS = (userAgent: string, touchPoints: number) =>
  /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
