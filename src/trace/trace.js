// From pixels to traced, prepared outlines: the data the fitter and the page work from.
// Port of load / _load_ink / _load_regions / _nest / _detect_colors / _finish in reference/vector_tracer/core.py.
//
//   trace(rgba, width, height, options) is a generator: it yields now and then so a page can stay
//   responsive, and returns the result. Run it to the end with runSync() where that does not matter.
//
// The result has the fields of the reference page data (explore.page_data), without the two pictures:
//   w, h        - the cropped canvas, source px
//   palette     - detected colors '#rrggbb'; background: palette index of the background, or -1
//   step, noise - sample spacing and the image's noise floor
//   shapes      - per shape: p (samples, px x100, x,y interleaved), c (corners), cand, parent, fill,
//                 hidden ('small' or ''), z, ell, lines, j (corners as crossings)
// and, for drawing: crop {x, y, w, h} in the source, rgba (cropped source pixels), ink (0..255 mask).
import { resizeCubicF32, resizeCubicU8 } from './resize.js';
import { gaussianF32, gaussianU8 } from './gaussian.js';
import { openClose5, erodeRect } from './morph.js';
import { findContours, contourArea } from './contours.js';
import { analyseSteps, layerCoverage } from './regions.js';
import { fillPoly, pointPolygonTest } from './fill.js';
import { rint, npRound } from '../num.js';
import { STEP, CORNER_ANGLE, prepare, shapeNoise, junctions, PREP, ROUNDING, roundingPx } from '../prep.js';
import { npMedian } from '../num.js';

const UPSCALE = 4;
const f32 = Math.fround;
// minArea: shapes smaller than this x the ink's height squared start hidden, unless speckArea (px of area) is given;
// rounding: the largest corner rounding, % of the drawing's longer side (prep.js ROUNDING). The last two are settings in
// the page (src/detect.js).
export const DEFAULTS = { channel: 'auto', blur: 0.001, cornerAngle: CORNER_ANGLE, minArea: 0.00003, speckArea: null, rounding: ROUNDING };

export function runSync(gen) { let r; while (!(r = gen.next()).done); return r.value; }

// an: the color analysis (regions.js analyseSteps) if it has been made already
export function* trace(rgba, W, H, options = {}, pre = null) {
  const o = { ...DEFAULTS, ...options };
  let src;
  if (o.channel === 'auto') {
    const an = pre || (yield* analyseSteps(rgba, W, H));
    const opaque = an.cols.filter(c => c[3] >= 128).length;
    if (!(an.clear >= 0 && opaque === 1) && an.comps.length) src = yield* loadRegions(rgba, W, H, an, o);
  }
  if (!src) src = yield* loadInk(rgba, W, H, o);
  // the noise floor: the median edge roughness of the shapes shown (prep.js noiseFloor, a shape at a time)
  const rough = [];
  for (const c of src.contours) { if (c.hidden) continue; const v = shapeNoise(c.p); if (v !== null) rough.push(v); yield; }
  src.noise = rough.length ? npMedian(rough) : 0.15;
  for (const ct of src.contours) { ct.junc = ct.ell ? [] : junctions(ct.p, ct.corners, ct.lines, src.noise, false, PREP.bends, roundingPx(o.rounding, src.viewW, src.viewH)); yield; }
  return pageData(src);
}

// ---------------------------------------------------------------- one flat ink color on transparency (or dark on light)
function* loadInk(rgba, W, H, o) {
  const N = W * H, a = new Float32Array(N);
  let low = 0; for (let i = 0; i < N; i++) { a[i] = rgba[4 * i + 3]; if (a[i] < 250) low++; }
  let channel = o.channel;
  if (channel === 'auto') channel = low / N > 0.02 ? 'alpha' : 'dark';
  let ink;
  if (channel === 'alpha') ink = a;
  else {
    ink = new Float32Array(N);
    const k0 = f32(0.299), k1 = f32(0.587), k2 = f32(0.114);
    for (let i = 0; i < N; i++) {
      const lum = f32(f32(f32(rgba[4 * i] * k0) + f32(rgba[4 * i + 1] * k1)) + f32(rgba[4 * i + 2] * k2));
      ink[i] = f32(f32(255 - lum) * f32(a[i] / 255));
    }
  }
  let ys0 = H, ys1 = -1, xs0 = W, xs1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ink[y * W + x] >= 128) { if (y < ys0) ys0 = y; if (y > ys1) ys1 = y; if (x < xs0) xs0 = x; if (x > xs1) xs1 = x; }
  if (ys1 < 0) throw new Error('no ink found');
  const h = ys1 - ys0 + 1, w = xs1 - xs0 + 1, pad = rint(0.025 * Math.max(h, w)) + 2;
  const y0 = Math.max(ys0 - pad, 0), y1 = Math.min(ys1 + pad + 1, H), x0 = Math.max(xs0 - pad, 0), x1 = Math.min(xs1 + pad + 1, W);
  const cw = x1 - x0, ch = y1 - y0, crop = new Float32Array(cw * ch), inkU8 = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const v = ink[(y + y0) * W + x + x0]; crop[y * cw + x] = v; inkU8[y * cw + x] = Math.trunc(v); }
  const src = source(rgba, W, x0, y0, cw, ch, h, w, inkU8);
  let big = resizeCubicF32(crop, cw, ch, UPSCALE); yield;
  const BW = cw * UPSCALE, BH = ch * UPSCALE, sig = o.blur * h * UPSCALE;
  if (sig > 0) big = yield* gaussianF32(big, BW, BH, sig);
  let m = new Uint8Array(BW * BH); for (let i = 0; i < m.length; i++) m[i] = big[i] >= 128 ? 1 : 0;
  big = null;
  m = yield* openClose5(m, BW, BH);
  const cs = findContours(m, BW, BH, 'list').contours; yield;
  const amin = (o.speckArea != null ? o.speckArea : o.minArea * h * h) * UPSCALE * UPSCALE; src.speckArea = amin / (UPSCALE * UPSCALE);
  for (const c of cs) {
    const ca = contourArea(c);
    if (ca < 4 * UPSCALE * UPSCALE || c.length / 2 < 16 * UPSCALE) continue;
    const pts = new Float64Array(c.length); for (let i = 0; i < c.length; i++) pts[i] = (c[i] + 0.5) / UPSCALE;
    const pr = prepare(pts, o.cornerAngle);
    src.contours.push({ ...pr, area: ca / (UPSCALE * UPSCALE), hidden: ca < amin ? 'small' : '', parent: -1, depth: 0, fill: -1, z: 0, junc: [] });
    yield;
  }
  readingOrder(src.contours, h);
  nest(src.contours);
  for (const c of src.contours) c.z = c.depth;
  yield* detectColors(src, channel === 'alpha' ? null : 'auto');
  return src;
}

function source(rgba, W, x0, y0, cw, ch, h, w, inkU8) {
  const crop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) crop.set(rgba.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + cw) * 4), y * cw * 4);
  return { crop: { x: x0, y: y0, w: cw, h: ch }, rgba: crop, ink: inkU8, height: h, width: w, viewW: cw, viewH: ch, contours: [], palette: [], background: -1, noise: 0.15 };
}

// stable reading order (top to bottom in bands, then left to right) so shape numbers mean something
function readingOrder(cs, h) {
  const band = 0.05 * h;
  const key = c => { let my = Infinity, mx = Infinity; for (let i = 0; i < c.p.x.length; i++) { if (c.p.y[i] < my) my = c.p.y[i]; if (c.p.x[i] < mx) mx = c.p.x[i]; } return [rint(my / band), mx]; };
  const keyed = cs.map((c, i) => [key(c), i, c]);
  keyed.sort((A, B) => (A[0][0] - B[0][0]) || (A[0][1] - B[0][1]) || (A[1] - B[1]));
  cs.length = 0; for (const k of keyed) cs.push(k[2]);
  return keyed.map(k => k[1]);
}

// parent = the smallest shape that contains this one
function nest(cs) {
  cs.forEach((c, i) => {
    const x = c.p.x[0], y = c.p.y[0]; let best = -1;
    cs.forEach((d, j) => { if (j !== i && d.area > c.area && pointPolygonTest(d.p.x, d.p.y, x, y) > 0 && (best < 0 || d.area < cs[best].area)) best = j; });
    c.parent = best;
  });
  for (const c of cs) { let d = 0, q = c; while (q.parent >= 0) { d++; q = cs[q.parent]; } c.depth = d; }
}

// CIE Lab of an RGB color (0..255), as OpenCV's float conversion (sRGB, D65)
function lab(rgb) {
  const g = v => { v = f32(v / 255); return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const R = g(rgb[0]), G = g(rgb[1]), B = g(rgb[2]);
  const X = (0.412453 * R + 0.357580 * G + 0.180423 * B) / 0.950456, Y = 0.212671 * R + 0.715160 * G + 0.072169 * B, Z = (0.019334 * R + 0.119193 * G + 0.950227 * B) / 1.088754;
  const F = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const L = Y > 0.008856 ? 116 * F(Y) - 16 : 903.3 * Y;
  return [L, 500 * (F(X) - F(Y)), 200 * (F(Y) - F(Z))];
}
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hex = c => '#' + c.map(v => rint(v).toString(16).padStart(2, '0')).join('');

// Average source color inside each shape (excluding the shapes nested in it). Shapes that are mostly
// transparent, or match the paper color of an image without transparency, get no fill. Colors closer
// than `merge` (CIE Lab distance) share one palette entry.
function* detectColors(src, background, merge = 10.0) {
  const cs = src.contours, W = src.viewW, H = src.viewH, rgba = src.rgba, N = W * H;
  const poly = cs.map(c => { const o = new Int32Array(2 * c.p.x.length); for (let i = 0; i < c.p.x.length; i++) { o[2 * i] = rint(c.p.x[i]); o[2 * i + 1] = rint(c.p.y[i]); } return o; });
  let bg = null;
  if (background === 'auto') {
    const ch = [[], [], []];
    for (let i = 0; i < N; i++) if (src.ink[i] < 128) for (let c = 0; c < 3; c++) ch[c].push(rgba[4 * i + c]);
    if (ch[0].length) bg = ch.map(v => { const s = Float32Array.from(v).sort(), n = s.length, h = n >> 1; return n % 2 ? s[h] : f32(f32(s[h - 1] + s[h]) / 2); });
  }
  const means = [], m = new Uint8Array(N);
  for (let i = 0; i < cs.length; i++) { yield; const c = cs[i];
    m.fill(0); fillPoly(m, W, H, poly[i], 1);
    cs.forEach((d, j) => { if (d.parent === i) fillPoly(m, W, H, poly[j], 0); });
    const e = erodeRect(m, W, H, 1); let es = 0; for (let k = 0; k < N; k++) es += e[k];
    const use = es >= 4 ? e : m;
    let cnt = 0, as = 0, s0 = 0, s1 = 0, s2 = 0;
    for (let k = 0; k < N; k++) if (use[k]) { const al = f32(rgba[4 * k + 3] / 255); cnt++; as += al; s0 += f32(rgba[4 * k] * al); s1 += f32(rgba[4 * k + 1] * al); s2 += f32(rgba[4 * k + 2] * al); }
    if (c.hidden || !cnt || as / cnt < 0.5) { means.push(null); continue; }
    const col = [s0 / as, s1 / as, s2 / as];
    if (bg && dist3(lab(col), lab(bg)) < merge) { means.push(null); continue; }
    means.push(col);
  }
  const groups = [];
  const byArea = cs.map((c, i) => i).sort((a, b) => (cs[b].area - cs[a].area) || (a - b));
  for (const i of byArea) {
    if (!means[i]) continue;
    const L = lab(means[i]), g = groups.find(g => dist3(g[0], L) < merge);
    if (g) g[1].push(i); else groups.push([L, [i]]);
  }
  src.palette = [];
  groups.forEach(([, idx], gi) => {
    let ws = 0; const col = [0, 0, 0];
    for (const i of idx) { ws += cs[i].area; for (let c = 0; c < 3; c++) col[c] += f32(means[i][c]) * cs[i].area; }
    src.palette.push(hex(col.map(v => v / ws)));
    for (const i of idx) cs[i].fill = gi;
  });
  if (bg) { src.palette.push(hex(bg)); src.background = src.palette.length - 1; }
}

// ---------------------------------------------------------------- several flat colors: stacked layers
function* loadRegions(rgba, W, H, an, o) {
  const { cols, comps, background, region } = an;
  const mine = new Uint8Array(region.length ? Math.max(...comps.map(c => c.id), 0) + 1 : 0); for (const c of comps) mine[c.id] = 1;
  let ys0 = H, ys1 = -1, xs0 = W, xs1 = -1;
  const fg = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const r = region[y * W + x]; if (r >= 0 && mine[r]) { fg[y * W + x] = 255; if (y < ys0) ys0 = y; if (y > ys1) ys1 = y; if (x < xs0) xs0 = x; if (x > xs1) xs1 = x; } }
  const h = ys1 - ys0 + 1, w = xs1 - xs0 + 1;
  let y0, y1, x0, x1;
  if (background < 0) { const pad = rint(0.025 * Math.max(h, w)) + 2; y0 = Math.max(ys0 - pad, 0); y1 = Math.min(ys1 + pad + 1, H); x0 = Math.max(xs0 - pad, 0); x1 = Math.min(xs1 + pad + 1, W); }
  else { y0 = 0; y1 = H; x0 = 0; x1 = W; }
  const cw = x1 - x0, ch = y1 - y0, inkU8 = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) inkU8[y * cw + x] = fg[(y + y0) * W + x + x0];
  const src = source(rgba, W, x0, y0, cw, ch, h, w, inkU8);
  const hexOf = k => { const c = cols[k], a = Math.max(c[3], 1.0); return '#' + [0, 1, 2].map(q => rint(Math.min(255, c[q] * 255 / a)).toString(16).padStart(2, '0')).join(''); };
  const pal = new Map(), pidx = k => { if (!pal.has(k)) { pal.set(k, src.palette.length); src.palette.push(hexOf(k)); } return pal.get(k); };
  const amin = o.speckArea != null ? o.speckArea : o.minArea * h * h, shapes = []; src.speckArea = amin;
  for (let z = 0; z < comps.length; z++) {
    const L = layerCoverage(z, an, W, H); yield;
    const by0 = Math.max(L.y0 - 4, 0), by1 = Math.min(L.y1 + 5, H), bx0 = Math.max(L.x0 - 4, 0), bx1 = Math.min(L.x1 + 5, W);
    const cw8 = bx1 - bx0 + 8, ch8 = by1 - by0 + 8, c8 = new Uint8Array(cw8 * ch8);
    for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) c8[(y - by0 + 4) * cw8 + x - bx0 + 4] = rint(L.cov[y * W + x] * 255);
    let big = resizeCubicU8(c8, cw8, ch8, UPSCALE);
    const BW = cw8 * UPSCALE, BH = ch8 * UPSCALE, sig = o.blur * h * UPSCALE;
    if (sig > 0) big = yield* gaussianU8(big, BW, BH, sig);
    let m = new Uint8Array(BW * BH); for (let i = 0; i < m.length; i++) m[i] = big[i] >= 128 ? 1 : 0;
    m = yield* openClose5(m, BW, BH);
    const { contours: cs, parent } = findContours(m, BW, BH, 'ccomp');
    const made = new Map(), ox = bx0 - 4 - x0, oy = by0 - 4 - y0;
    const order = cs.map((_, j) => j).sort((a, b) => ((parent[a] >= 0) - (parent[b] >= 0)) || (a - b));
    for (const j of order) {
      const c = cs[j], ca = contourArea(c), par = parent[j];
      if (ca < 4 * UPSCALE * UPSCALE || c.length / 2 < 16 * UPSCALE || (par >= 0 && !made.has(par))) continue;
      const pts = new Float64Array(c.length); for (let i = 0; i < c.length; i += 2) { pts[i] = (c[i] + 0.5) / UPSCALE + ox; pts[i + 1] = (c[i + 1] + 0.5) / UPSCALE + oy; }
      const pr = prepare(pts, o.cornerAngle);
      const ct = { ...pr, area: ca / (UPSCALE * UPSCALE), hidden: ca / (UPSCALE * UPSCALE) < amin ? 'small' : '', z, depth: par < 0 ? 0 : 1,
        fill: par < 0 ? pidx(comps[z].color) : -1, parent: -1, junc: [], _parent: par >= 0 ? made.get(par) : null };
      made.set(j, ct); shapes.push(ct);
      yield;
    }
  }
  readingOrder(shapes, h);
  const index = new Map(shapes.map((c, i) => [c, i]));
  for (const ct of shapes) { ct.parent = ct._parent ? index.get(ct._parent) : -1; delete ct._parent; }
  src.contours = shapes;
  if (background >= 0) src.background = pidx(background);
  return src;
}

// ---------------------------------------------------------------- the page data
const x100 = v => rint(v * 100);
export function junctionData(j) {
  const c = pts => pts.flatMap(([x, y]) => [x100(x), x100(y)]), f = ds => ds.flatMap(d => [d[0], d[1]]);
  return { m: j.m, x: x100(j.x), y: x100(j.y), u: j.u, v: j.v, r: j.r, s: j.sharp ? 1 : 0, c: j.c, la: j.la, lb: j.lb, ka: j.ka, kb: j.kb,
    sa: c(j.sa), da: f(j.da), sb: c(j.sb), db: f(j.db), zp: c(j.zp), one: j.one ? 1 : 0 };
}
function pageData(src) {
  const shapes = src.contours.map(ct => {
    const n = ct.p.x.length, p = new Array(2 * n);
    for (let i = 0; i < n; i++) { p[2 * i] = x100(ct.p.x[i]); p[2 * i + 1] = x100(ct.p.y[i]); }
    return { p, c: ct.corners.slice(), cand: ct.cand.slice(), parent: ct.parent, fill: ct.fill, hidden: ct.hidden, z: ct.z, ell: ct.ell,
      lines: ct.lines.map(l => l.slice()), j: ct.junc.map(junctionData) };
  });
  return { w: npRound(src.viewW, 2), h: npRound(src.viewH, 2), palette: src.palette.slice(), background: src.background, step: STEP, noise: src.noise, shapes, speckArea: src.speckArea,
    crop: src.crop, rgba: src.rgba, ink: src.ink };
}
