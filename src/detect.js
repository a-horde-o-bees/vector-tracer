// Detection settings: how shapes are found and how closely they are fitted. The page shows them in the Source tab,
// the working file keeps them (`detect`, only those not at their default) and the command line takes them as options.
// At their defaults every result is exactly as without them.
//
//   fit     - fit tolerance, x the noise floor: the largest miss a best fit may have (fit.js SETTLE). Refit only.
//   rounding - largest corner rounding, % of the drawing's longer side: a rounding wider than this is a curve, not a
//             corner (prep.js ROUNDING). Corners are found again and the outlines refitted. (It was `corner`, in px:
//             a working file's old `corner` is not read, so such a file opens at the default.)
//   speck   - smallest shape kept, px across (the side of a square of the same area). Ink: shapes smaller than this
//             start hidden (default: 0.003% of the ink's height squared, as before). Regions: specks smaller than
//             this are merged into the color around them (default 6 px of area). null = the image's default. Retrace.
//   colors  - color tolerance (distance between two flat colors, premultiplied RGBA 0..255 per channel) below which
//             they are one color (regions.js MERGE). Multi-color images only. Retrace.
//   simplify - 1 for a picture that is not made of flat colors (a photograph): it is smoothed and its areas are joined
//             across weak borders before anything is fitted (trace/simplify.js). 0 (the default) leaves it out. Retrace.
//   areas   - with simplify: how many areas to join down to. null = the picture's own (joined until the weakest
//             border is six tenths as strong as the color tolerance). Retrace.
//   ncolors - with simplify: how many colors the areas keep. null = the picture's own (the nearest two are made one
//             until they are further apart than the color tolerance). Retrace.
//   pinch   - where bands narrow past what the pixels can show (planar.js PINCH): 0 draws claws (a band ends in a
//             point where it gets under half a pixel wide; stripes too fine for the pixels are left as read), 1 (the
//             default) connects (every thin band the pixels show is drawn, and too-fine stripes are carried through
//             where their edges come in). Regions only. Retrace.
import { SETTLE } from './fit.js';
import { PINCH } from './trace/planar.js';
import { ROUNDING } from './prep.js';
import { MERGE } from './trace/regions.js';

export const DETECT = {
  fit: { def: SETTLE, min: 1, max: 10, step: 0.1, dec: 1 },
  rounding: { def: ROUNDING, min: 0.1, max: 10, step: 0.1, dec: 1 },
  speck: { def: null, min: 0, max: 100, step: 0.5, dec: 1 },
  colors: { def: MERGE, min: 2, max: 150, step: 2, dec: 0 },
  simplify: { def: 0, min: 0, max: 1, step: 1, dec: 0 },
  areas: { def: null, min: 1, max: 5000, step: 1, dec: 0 },
  ncolors: { def: null, min: 1, max: 64, step: 1, dec: 0 },
  pinch: { def: PINCH, min: 0, max: 1, step: 0.05, dec: 2 },
};
export const DETECT_KEYS = ['fit', 'rounding', 'speck', 'colors', 'simplify', 'areas', 'ncolors', 'pinch'];
export const detectDefaults = () => ({ fit: DETECT.fit.def, rounding: DETECT.rounding.def, speck: null, colors: DETECT.colors.def, simplify: 0, areas: null, ncolors: null, pinch: DETECT.pinch.def });

// a value for one setting: a number, clamped and rounded to its step's decimals; NaN or absent gives the default
export function clampDetect(k, v) {
  const S = DETECT[k];
  if (v === null || v === undefined || v === '' || !Number.isFinite(+v)) return S.def;
  const m = 10 ** S.dec; return Math.round(Math.min(Math.max(+v, S.min), S.max) * m) / m;
}
// settings from a working file or the command line (absent: defaults)
export function readDetect(o) {
  const d = detectDefaults(); if (!o || typeof o !== 'object') return d;
  for (const k of DETECT_KEYS) if (o[k] !== undefined && o[k] !== null) d[k] = clampDetect(k, o[k]);
  return d;
}
export const sameDetect = (a, b) => DETECT_KEYS.every(k => a[k] === b[k]);
export const isDefault = (d, k) => d[k] === DETECT[k].def;
// what the working file stores: the settings not at their default, or undefined when all are
export function savedDetect(d) {
  if (!d) return undefined; const o = {};
  for (const k of DETECT_KEYS) if (!isDefault(d, k)) o[k] = d[k];
  return Object.keys(o).length ? o : undefined;
}
// the tracer's options for these settings (at the defaults: exactly the tracer's own defaults)
export function traceOptions(d) {
  const o = {};
  if (d.rounding !== DETECT.rounding.def) o.rounding = d.rounding;
  if (d.speck !== null && d.speck !== undefined) o.speckArea = d.speck * d.speck;
  if (d.colors !== DETECT.colors.def) o.colorTol = d.colors;
  if (d.simplify) o.simplify = { areas: d.areas ?? null, colors: d.ncolors ?? null };
  if (d.pinch !== undefined && d.pinch !== DETECT.pinch.def) o.pinch = d.pinch;
  return o;
}
// which kind of work a change needs: 'trace' (smallest shape, colors, simplify and its numbers, pinch), 'corners'
// (corner rounding), 'fit', or ''
export function detectWork(from, to) {
  if (from.speck !== to.speck || from.colors !== to.colors || !!from.simplify !== !!to.simplify || from.pinch !== to.pinch) return 'trace';
  if (to.simplify && (from.areas !== to.areas || from.ncolors !== to.ncolors)) return 'trace';
  if (from.rounding !== to.rounding) return 'corners';
  return from.fit !== to.fit ? 'fit' : '';
}

// Corners found again (a new corner rounding limit, or a retrace): carry each corner the person switched (sharp or
// rounded, other than measured) to the new corner at the same place (within 6 samples). Returns { cst, lost }: the
// new states and how many switched corners had nowhere to go.
export function mapCorners(oldJ, oldCst, newJ, n, open = false) {
  const dist = (a, b) => open ? Math.abs(a - b) : Math.min(((a - b) % n + n) % n, ((b - a) % n + n) % n);
  const taken = new Set(), cst = newJ.map(j => !!j.s);
  newJ.forEach((j, q) => {
    let best = -1, bd = 7;
    oldJ.forEach((o, p) => { const d = dist(o.m, j.m); if (!taken.has(p) && d < bd) { bd = d; best = p; } });
    if (best < 0) return; taken.add(best);
    if (oldCst[best] !== !!oldJ[best].s) cst[q] = oldCst[best];
  });
  let lost = 0; oldJ.forEach((o, p) => { if (!taken.has(p) && oldCst[p] !== !!o.s) lost++; });
  return { cst, lost };
}
