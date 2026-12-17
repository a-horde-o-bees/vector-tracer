// The state of one traced image and the choices made on it: shapes (fitters), palette, background, stacking,
// hidden shapes, export options. Moved from the original explorer page so the command line shares it.
// No DOM here.
import { Shape } from './fit.js';
import { EXPORT_DEFAULTS, svgText } from './svg.js';
import { readRaster } from './raster.js';
import { junctions, PREP, roundingPx } from './prep.js';
import { junctionData } from './trace/trace.js';
import { detectDefaults, savedDetect, mapCorners } from './detect.js';

// D: the trace result (src/trace/trace.js). name: the image's file name. detect: the detection settings it was
// traced with (src/detect.js; the fit tolerance applies to its shapes).
export function createModel(D, name = 'image.png', detect = null) {
  const M = { D, name, stem: name.replace(/\.[^.]*$/, '') || 'image', noise: D.noise, shapes: [], palette: [], bg: { fill: null }, X: { ...EXPORT_DEFAULTS, raster: readRaster() }, detect: detect ? { ...detect } : detectDefaults() };
  M.shapes = D.shapes.map((r, i) => { const s = new Shape(i, r, D.noise); s.settle = M.detect.fit; return s; });
  relink(M);
  detectedColors(M);
  return M;
}
export function relink(M) {
  const shapes = M.shapes;
  for (const s of shapes) s.kids = []; for (const s of shapes) if (s.parent >= 0 && shapes[s.parent]) shapes[s.parent].kids.push(s);
  for (const s of shapes) { let d = 0, q = s; while (q.parent >= 0 && shapes[q.parent]) { d++; q = shapes[q.parent]; } s.depth = d; }
}
// palette: colors found in the image; each shape's fill is one of them, or null (transparent)
export function detectedColors(M) {
  const D = M.D; M.palette = D.palette.map(hex => ({ hex, op: 1 })); M.X.inherit = null;
  for (const s of M.shapes) s.fill = D.shapes[s.i].fill >= 0 ? M.palette[D.shapes[s.i].fill] : null;
  M.bg.fill = D.background >= 0 ? M.palette[D.background] : null;
}
// everything chosen, as the working file stores it (without the image)
export function settings(M) {
  const { shapes, palette, bg, X } = M;
  const out = { image: M.name, shapes: shapes.length, offset: {}, corners: {}, background: bg.fill ? palette.indexOf(bg.fill) : null, hidden: shapes.filter(s => s.hidden).map(s => s.i + 1),
    curves: shapes.filter(s => s.ell && !s.useEll).map(s => s.i + 1),
    colors: palette.map(c => c.hex), opacity: palette.map(c => c.op), fill: shapes.map(s => s.fill ? palette.indexOf(s.fill) : null),
    order: shapes.map(s => s.z), export: { ...X, inherit: X.inherit ? palette.indexOf(X.inherit) : null, raster: { ...X.raster } } };
  const d = savedDetect(M.detect); if (d) out.detect = d;
  for (const s of shapes) { if (s.off) out.offset[s.i + 1] = s.off; if (s.cst.some((v, q) => v !== !!s.junc[q].s)) out.corners[s.i + 1] = s.cst.map(v => v ? 's' : 'r').join(''); }
  return out;
}
// how each corner of a shape is drawn, from a saved value: 'sharp', 'round', or one 's' or 'r' per corner; otherwise as measured
export function cornerStates(s, v) { return s.junc.map((j, q) => v === 'sharp' ? true : v === 'round' ? false : typeof v === 'string' && q < v.length ? v[q] === 's' : !!j.s); }
// apply saved choices; rebuild: refit shapes whose pins or corners changed
export function applySettings(M, o, rebuild) {
  const shapes = M.shapes, X = M.X;
  const hid = Array.isArray(o.hidden) ? o.hidden : o.dropped;      // dropped: the name in older settings
  if (Array.isArray(hid)) for (const s of shapes) { s.hidden = hid.includes(s.i + 1); s.why = s.hidden ? (s.auto || 'you') : ''; }
  if (Array.isArray(o.colors) && Array.isArray(o.fill) && o.fill.length === shapes.length) {
    M.palette = o.colors.map((hex, i) => ({ hex: String(hex), op: Array.isArray(o.opacity) && o.opacity[i] != null ? Math.min(Math.max(+o.opacity[i], 0), 1) : 1 }));
    for (const s of shapes) { const f = o.fill[s.i]; s.fill = f == null || f < 0 ? null : M.palette[f] || null; }
    M.bg.fill = o.background == null || o.background < 0 ? null : M.palette[o.background] || null;
  }
  const palette = M.palette;
  if (Array.isArray(o.curves)) for (const s of shapes) { s.useEll = !!s.ell && !o.curves.includes(s.i + 1); s.cache = null; }
  if (Array.isArray(o.order) && o.order.length === shapes.length) for (const s of shapes) s.z = +o.order[s.i] || 0;
  if (o.export) { const e = o.export; Object.assign(X, { crop: e.crop === 'tight' ? 'tight' : 'image', pad: Math.min(Math.max(+e.pad || 0, 0), 50), square: !!e.square, title: String(e.title || ''), ids: !!e.ids,
    prec: [0, 1, 2].includes(+e.prec) ? +e.prec : 2, minify: !!e.minify, inherit: e.inherit != null && palette[e.inherit] ? palette[e.inherit] : null, raster: readRaster(e.raster) }); }
  for (const s of shapes) {
    const st = cornerStates(s, o.corners && o.corners[s.i + 1]);   // pins in older files are left out (pins are gone)
    const diff = s.pins.size > 0 || st.some((v, q) => v !== s.cst[q]);
    s.pins = new Set(); s.cst = st; if (diff && rebuild) s.build();
    const of = o.offset && o.offset[s.i + 1], k = o.points && o.points[s.i + 1];      // points: an absolute count, from older settings
    if (s.built) { s.off = of != null ? Math.round(+of) || 0 : k != null ? Math.round(+k) - s.rec : 0; s.place(); if (rebuild) settle(s); }
  }
}
// how many pinned points saved choices hold (pins are no longer used: they are left out when a file is opened)
export function pinsIn(o) {
  if (!o || typeof o !== 'object') return 0; let n = 0;
  if (o.pins && typeof o.pins === 'object') for (const v of Object.values(o.pins)) if (Array.isArray(v)) n += v.length;
  if (o.lines && typeof o.lines === 'object') for (const v of Object.values(o.lines)) if (v && Array.isArray(v.pins)) n += v.pins.length;
  return n;
}
// corner choices from saved settings, before fitting (so a shape is fitted once, with them)
export function presetShapes(M, o) {
  if (o && o.corners) for (const s of M.shapes) s.cst = cornerStates(s, o.corners[s.i + 1]);
}
// stacking: move a shape (and what is cut out of or nested in it) past its nearest neighbour in paint order
export function restack(M, s, dir) {
  const shapes = M.shapes;
  const fam = new Set([s]); for (let grew = true; grew;) { grew = false; for (const q of shapes) if (!fam.has(q) && q.parent >= 0 && fam.has(shapes[q.parent])) { fam.add(q); grew = true; } }
  const zs = [...new Set(shapes.filter(q => !fam.has(q)).map(q => q.z))].sort((a, b) => a - b);
  const t = dir > 0 ? zs.find(z => z > s.z) : zs.filter(z => z < s.z).pop(); if (t == null) return false;
  for (const q of fam) q.z = t + dir * 0.5;
  const rank = [...new Set(shapes.map(q => q.z))].sort((a, b) => a - b); for (const q of shapes) q.z = rank.indexOf(q.z);
  return true;
}
// fit one shape completely (build its table, solve, settle its best fit, place it at best fit + offset)
export function fitShape(s) { if (!s.built) s.build(); if (!s.scanned) s.scanBest(); s.place(); settle(s); }
// a count below what the table holds was asked for (an offset under best fit): work out the counts below best fit, then place
export function settle(s) { if (s.built && s.want != null) { s.lower(); s.place(); } }
export const svgOf = M => svgText({ shapes: M.shapes, bg: M.bg, X: M.X, w: M.D.w, h: M.D.h });

// ---- the working file: the image (embedded) plus every choice
export const WORK_FORMAT = 'vector-tracer working file';
export function workingFile(M, image) {
  return { format: WORK_FORMAT, version: 2, ...settings(M), imageFile: { name: image.name, type: image.type, data: image.base64 } };
}
// a parsed working file: { image: { name, type, bytes } or null, choices }
export function readWorkingFile(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not a working file');
  const { imageFile, format, version, ...choices } = o;
  let image = null;
  if (imageFile && typeof imageFile.data === 'string') image = { name: String(imageFile.name || o.image || 'image.png'), type: String(imageFile.type || ''), bytes: fromBase64(imageFile.data) };
  return { image, choices };
}
// base64 without depending on the platform (atob / Buffer)
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toBase64(bytes) {
  let out = '', i = 0;
  for (; i + 2 < bytes.length; i += 3) { const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]; out += B64[v >> 18] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63]; }
  if (i < bytes.length) { const v = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8); out += B64[v >> 18] + B64[(v >> 12) & 63] + (i + 1 < bytes.length ? B64[(v >> 6) & 63] : '=') + '='; }
  return out;
}
export function fromBase64(s) {
  s = s.replace(/^data:[^,]*,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const n = Math.floor(s.length * 3 / 4), out = new Uint8Array(n), map = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) map[B64.charCodeAt(i)] = i;
  let o = 0, buf = 0, bits = 0;
  for (let i = 0; i < s.length; i++) { buf = (buf << 6) | map[s.charCodeAt(i)]; bits += 6; if (bits >= 8) { bits -= 8; out[o++] = (buf >> bits) & 255; } }
  return out.subarray(0, o);
}
// a short hash of decoded pixels (cyrb53), to key choices kept in the browser
export function pixelHash(rgba, w, h) {
  let h1 = 0xdeadbeef ^ w, h2 = 0x41c6ce57 ^ h;
  for (let i = 0; i < rgba.length; i++) { const c = rgba[i]; h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

// ---- detection settings changed (src/detect.js)
// the fit tolerance: every shape takes it; all of them are to be refitted (their kept pieces stay valid)
export function setFit(M, v) { M.detect.fit = v; for (const s of M.shapes) s.settle = v; return M.shapes.slice(); }
// the largest corner rounding: corners found again on every outline (as traced). Corners the person switched go to
// the new corner at the same place. Returns { todo: shapes whose corners changed (to refit), lost: switched corners
// that had nowhere to go }.
export function setCorner(M, v) {
  M.detect.rounding = v; const todo = [], rmax = roundingPx(v, M.D.w, M.D.h); let lost = 0;
  for (const s of M.shapes) {
    if (s.ell) continue;
    const J = junctions({ x: s.x0, y: s.y0 }, s.corners0, s.lines, M.noise, false, PREP.bends, rmax).map(junctionData);
    if (JSON.stringify(J) === JSON.stringify(s.junc)) continue;
    const m = mapCorners(s.junc, s.cst, J, s.n); lost += m.lost;
    s.junc = J; s.raw = { ...s.raw, j: J }; s.cst = m.cst; s.cache = null; todo.push(s);   // (a new raw: the trace data is not changed)
  }
  return { todo, lost };
}
// Traced again (smallest shape kept): the shapes are the same outlines, so every choice carries over shape by shape,
// except for a shape that became, or stopped being, a speck: it starts as found (hidden or shown, its detected
// color). Corners go to the same place (mapCorners). Called before fitting. Returns a sentence for the person, or ''.
export function carryInk(old, M) {
  const S = old.shapes, T = M.shapes, X = M.X;
  Object.assign(X, old.X, { raster: { ...old.X.raster } });
  if (S.length !== T.length) {
    X.inherit = null;
    return 'The shapes changed, so their points, corners, colors, order and hidden shapes were reset.';
  }
  const pal = old.palette.map(c => ({ hex: c.hex, op: c.op })), mapOld = c => c ? pal[old.palette.indexOf(c)] || null : null;
  const mapNew = c => { if (!c) return null; let q = pal.find(e => e.hex.toLowerCase() === c.hex.toLowerCase() && e.op === c.op); if (!q) { q = { hex: c.hex, op: c.op }; pal.push(q); } return q; };
  let nowSpeck = 0, notSpeck = 0, lost = 0;
  T.forEach((t, i) => {
    const s = S[i], moved = (s.auto || '') !== (t.auto || '');
    t.z = s.z; t.off = s.off; if (t.ell && s.ell) t.useEll = s.useEll;
    if (JSON.stringify(t.junc) === JSON.stringify(s.junc)) t.cst = s.cst.slice();
    else { const m = mapCorners(s.junc, s.cst, t.junc, t.n); t.cst = m.cst; lost += m.lost; }
    if (moved) { t.fill = mapNew(t.fill); if (t.auto) nowSpeck++; else notSpeck++; }
    else { t.fill = mapOld(s.fill); t.hidden = s.hidden && s.why !== 'unfit'; t.why = t.hidden ? s.why : ''; }
  });
  M.palette = pal; M.bg.fill = mapOld(old.bg.fill); X.inherit = mapOld(old.X.inherit);
  const say = [];
  if (nowSpeck) say.push(`${nowSpeck === 1 ? '1 shape is' : `${nowSpeck} shapes are`} now too small and ${nowSpeck === 1 ? 'starts' : 'start'} hidden`);
  if (notSpeck) say.push(`${notSpeck === 1 ? '1 shape is' : `${notSpeck} shapes are`} no longer too small and ${notSpeck === 1 ? 'is' : 'are'} shown`);
  if (lost) say.push(`${lost === 1 ? '1 corner you switched was' : `${lost} corners you switched were`} reset`);
  return say.length ? say.join('; ').replace(/^./, c => c.toUpperCase()) + '.' : '';
}
