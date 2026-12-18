// Find shapes in an image with several flat colors, as stacked layers (port of reference/vector_tracer/regions.py).
//   palette  - the image's flat colors, from pixels whose neighbourhood is uniform (so blended edge pixels
//              do not invent colors); transparency counts as a color
//   labels   - every pixel belongs to one palette color; an edge pixel also records which neighbouring
//              color it blends toward and by how much, for sub-pixel edges
//   regions  - connected areas of one color; the area covering most of the image border is the background
//   stacking - regions are ordered by the area they enclose, largest at the bottom. Each region's shape is
//              itself plus every region above it that it touches, so a lower shape always runs underneath
//              the ones painted over it and no gaps can open between neighbours.
import { rectFilter, dilateRect } from './morph.js';
import { connectedComponents } from './components.js';
import { findContours, contourArea } from './contours.js';

const f32 = Math.fround;
export const UNIFORM = 12;
export const MERGE = 28.0;
export const MAX_COLORS = 16;
export const NOISY = 0.05;     // share of the plainly one-colored area failing the 3x3 test, above which a picture is noisy

// premultiplied RGBA as float32 (rgb * a / 255, a), and the "flat" pixels
export function premultiply(rgba, w, h) {
  const N = w * h, pm = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { const a = rgba[4 * i + 3]; for (let c = 0; c < 3; c++) pm[4 * i + c] = f32(rgba[4 * i + c] * a / 255); pm[4 * i + 3] = a; }
  return pm;
}
export function flatPixels(pm, w, h) {
  const N = w * h, spread = new Float32Array(N), ch = new Float32Array(N);
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < N; i++) ch[i] = pm[4 * i + c];
    const hi = rectFilter(ch, w, h, 1, 1, true), lo = rectFilter(ch, w, h, 1, 1, false);
    for (let i = 0; i < N; i++) { const s = f32(hi[i] - lo[i]); if (s > spread[i]) spread[i] = s; }
  }
  const core = new Uint8Array(N); for (let i = 0; i < N; i++) core[i] = spread[i] < UNIFORM ? 1 : 0;
  return core;
}

const norm4 = (a, b) => { const d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2], d3 = a[3] - b[3]; return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3); };

// dominant flat colors, as premultiplied RGBA vectors (float64), most common first
export function palette(pm, core, w, h, merge = MERGE) {
  const N = w * h; let idx = [];
  for (let i = 0; i < N; i++) if (core[i]) idx.push(i);
  if (idx.length < 16) idx = Array.from({ length: N }, (_, i) => i);
  const keyOf = new Map(), sums = [], counts = [], keys = [];
  for (const i of idx) {
    const q = [0, 1, 2, 3].map(c => Math.trunc(pm[4 * i + c]) >> 4), key = (q[0] << 12) | (q[1] << 8) | (q[2] << 4) | q[3];
    let k = keyOf.get(key);
    if (k === undefined) { k = keys.length; keyOf.set(key, k); keys.push(key); sums.push([0, 0, 0, 0]); counts.push(0); }
    const s = sums[k]; for (let c = 0; c < 4; c++) s[c] += pm[4 * i + c]; counts[k]++;
  }
  const order = keys.map((_, k) => k).sort((a, b) => keys[a] - keys[b]);          // np.unique: sorted keys
  const ranked = order.map((k, r) => [k, r]).sort((A, B) => (counts[B[0]] - counts[A[0]]) || (A[1] - B[1])).map(e => e[0]);
  const need = Math.max(12, 0.0002 * h * w), cols = [], wts = [];
  for (const j of ranked) {
    if (counts[j] < need) break;
    const c = sums[j].map(v => v / counts[j]);
    let merged = false;
    for (let i = 0; i < cols.length; i++) if (norm4(cols[i], c) < merge) {
      const e = cols[i]; cols[i] = e.map((v, q) => (v * wts[i] + c[q] * counts[j]) / (wts[i] + counts[j])); wts[i] += counts[j]; merged = true; break; }
    if (!merged && cols.length < MAX_COLORS) { cols.push(c); wts.push(counts[j]); }
  }
  // a picture whose few flat pixels give no color at all (noise everywhere) is read from every pixel instead
  if (!cols.length && idx.length < N) return palette(pm, new Uint8Array(N), w, h, merge);
  return cols;
}

// per pixel: color index, the neighbouring color it blends toward (-1 if none), blend fraction t in [0, 0.5]
// A pixel that is not flat is a blend of the flat colors near it (those with a flat pixel within 3 px) and takes the
// nearest of those, so a blend of two colors is never given a third that happens to lie between them.
// soft (the regions model sets it; the stacked path and the reference do not have it) does two things:
//  - in a noisy picture, a pixel also counts as flat when it and its eight neighbours are all the same color to
//    within `merge`. In a soft or noisy picture (a JPEG) a stripe a few px wide has no pixel as even as UNIFORM asks,
//    so only the color beside it had a flat pixel near and stretches of the stripe took that color: a thin white
//    stripe between black ones came out with black bulges.
//  - in any picture, stripes too fine for any pixel of them to be flat are read as blends of their colors (below).
// soft = 'thin' does the second alone.
export function label(pm, core, cols, w, h, soft = false, merge = MERGE) {
  const N = w * h, K = cols.length, d = new Float64Array(N * K), lab0 = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    let best = Infinity, bk = 0;
    for (let k = 0; k < K; k++) {
      const c = cols[k], d0 = pm[4 * i] - c[0], d1 = pm[4 * i + 1] - c[1], d2 = pm[4 * i + 2] - c[2], d3 = pm[4 * i + 3] - c[3];
      const v = Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3); d[i * K + k] = v; if (v < best) { best = v; bk = k; }
    }
    lab0[i] = bk;
  }
  const near = new Uint8Array(N * K), m = new Uint8Array(N), flat = new Uint8Array(core);
  if (soft === true) {
    // A picture with compression noise or a soft focus fails the 3x3 test inside its flat areas, so its thin
    // shapes have no flat pixel at all and would be given to the color beside them. Such a picture is told
    // by how much of its plainly one-colored area (a pixel and its eight neighbours all within `merge` of the
    // same color) fails the test; in it, any 2x2 block of one color counts as flat. A clean drawing is under
    // the limit and is labelled exactly as before.
    const own = new Uint8Array(N); for (let i = 0; i < N; i++) own[i] = d[i * K + lab0[i]] <= merge ? 1 : 0;
    let plain = 0, failed = 0;
    for (let y = 1; y + 1 < h; y++) for (let x = 1; x + 1 < w; x++) { const i = y * w + x, k = lab0[i]; let all = own[i];
      for (let dy = -1; dy <= 1 && all; dy++) for (let dx = -1; dx <= 1; dx++) { const j = i + dy * w + dx; if (!own[j] || lab0[j] !== k) { all = 0; break; } }
      if (all) { plain++; if (!core[i]) failed++; } }
    if (failed > NOISY * plain) for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) { const i = y * w + x, k = lab0[i];
      if (own[i] && own[i + 1] && own[i + w] && own[i + w + 1] && lab0[i + 1] === k && lab0[i + w] === k && lab0[i + w + 1] === k) flat[i] = flat[i + 1] = flat[i + w] = flat[i + w + 1] = 1; }
  }
  for (let k = 0; k < K; k++) {
    for (let i = 0; i < N; i++) m[i] = lab0[i] === k && flat[i] ? 1 : 0;
    const dm = dilateRect(m, w, h, 3);
    for (let i = 0; i < N; i++) near[i * K + k] = dm[i];
  }
  // (soft) Stripes too fine for any pixel of them to be flat: a pixel there may have one color's flat pixels near (the
  // ground beside the stripes) and not the other's, and would be read as that one color however dark it is. Where a
  // pixel has one color near and is not it (or none), a color that a pixel within 2 px is (to within UNIFORM) counts
  // as near too. (A pixel of a clean drawing is a blend of the colors near it, or the one: it is read as before.)
  const seg = (i, a, b) => {   // how far pixel i is from the nearest blend of colors a and b
    const A = cols[a], B = cols[b], ab = [0, 1, 2, 3].map(q => B[q] - A[q]), ap = [0, 1, 2, 3].map(q => pm[4 * i + q] - A[q]), den = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] + ab[3] * ab[3];
    const u = den > 1e-6 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2] + ap[3] * ab[3]) / den)) : 0;
    return Math.hypot(ap[0] - u * ab[0], ap[1] - u * ab[1], ap[2] - u * ab[2], ap[3] - u * ab[3]);
  };
  if (soft) for (let i = 0; i < N; i++) {
    let c = 0, a = -1; for (let k = 0; k < K; k++) if (near[i * K + k]) { c++; a = k; }
    if (c >= 2 || (c === 1 && d[i * K + a] <= merge)) continue;   // a blend of two colors near it, or the one color near it
    const x = i % w, y = (i - x) / w;
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
      const j = yy * w + xx, k = lab0[j]; if (d[j * K + k] <= UNIFORM) { if (!near[i * K + k]) c++; near[i * K + k] = 1; }
    }
    if (c >= 2) continue;
    // Still one color near, and the pixel is not it (or none): in the middle of stripes too fine for any pixel of
    // them to be one color. It is a blend of that color and the one whose blend with it comes closest to it (or,
    // with no color near, of the two colors nearest it).
    a = -1; for (let k = 0; k < K; k++) if (near[i * K + k]) a = k;
    if (a >= 0 && d[i * K + a] <= merge) continue;
    if (a < 0) { for (let k = 0; k < K; k++) if (a < 0 || d[i * K + k] < d[i * K + a]) a = k; near[i * K + a] = 1; }
    let b = -1, bo = Infinity;
    for (let k = 0; k < K; k++) { if (k === a) continue; const o = seg(i, a, k); if (o < bo) { bo = o; b = k; } }
    if (b >= 0) near[i * K + b] = 1;
  }
  const lab = new Int32Array(N), sec = new Int32Array(N), t = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let has = false, bn = Infinity, bk = 0;
    for (let k = 0; k < K; k++) if (near[i * K + k]) { has = true; const v = d[i * K + k]; if (v < bn) { bn = v; bk = k; } }
    const l = flat[i] || !has ? lab0[i] : bk; lab[i] = l;
    let b2 = Infinity, s = -1;
    for (let k = 0; k < K; k++) { if (k === l || !near[i * K + k]) continue; const v = d[i * K + k]; if (v < b2) { b2 = v; s = k; } }
    sec[i] = s;
    if (s >= 0) {
      const A = cols[l], B = cols[s];
      const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2], B[3] - A[3]], den = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] + ab[3] * ab[3];
      if (den > 1e-6) {
        const num = (pm[4 * i] - A[0]) * ab[0] + (pm[4 * i + 1] - A[1]) * ab[1] + (pm[4 * i + 2] - A[2]) * ab[2] + (pm[4 * i + 3] - A[3]) * ab[3];
        const v = num / Math.max(den, 1e-6); t[i] = v < 0 ? 0 : v > 0.5 ? 0.5 : v;
      }
    }
  }
  return { lab, sec, t };
}

// connected areas of one color (8-connected); specks are absorbed into the color around them.
// Returns { region: Int32Array (index into comps, or -1), comps: [{ color, area, bbox }] }
export function components(lab, K, w, h, minPx) {
  const N = w * h, m = new Uint8Array(N);
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (let k = 0; k < K; k++) {
      for (let i = 0; i < N; i++) m[i] = lab[i] === k ? 1 : 0;
      const { n, labels, stats } = connectedComponents(m, w, h, 8);
      for (let j = 1; j < n; j++) {
        if (stats[j * 5 + 4] >= minPx) continue;
        // ring: pixels next to the speck, outside it
        const x0 = stats[j * 5], y0 = stats[j * 5 + 1], x1 = x0 + stats[j * 5 + 2], y1 = y0 + stats[j * 5 + 3];
        const cnt = new Map(); let any = false;
        for (let y = Math.max(y0 - 1, 0); y <= Math.min(y1, h - 1); y++) for (let x = Math.max(x0 - 1, 0); x <= Math.min(x1, w - 1); x++) {
          const i = y * w + x; if (labels[i] === j) continue;
          let touch = false;
          for (let dy = -1; dy <= 1 && !touch; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w && labels[yy * w + xx] === j) { touch = true; break; } }
          if (touch) { any = true; cnt.set(lab[i], (cnt.get(lab[i]) || 0) + 1); }
        }
        if (!any) continue;
        let bestL = -1, bestC = -1; for (const [l, c] of cnt) if (c > bestC || (c === bestC && l < bestL)) { bestC = c; bestL = l; }
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (labels[y * w + x] === j) lab[y * w + x] = bestL;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const region = new Int32Array(N).fill(-1), comps = [];
  for (let k = 0; k < K; k++) {
    for (let i = 0; i < N; i++) m[i] = lab[i] === k ? 1 : 0;
    const { n, labels, stats } = connectedComponents(m, w, h, 8), base = comps.length;
    for (let j = 1; j < n; j++) comps.push({ color: k, area: stats[j * 5 + 4], bbox: [stats[j * 5], stats[j * 5 + 1], stats[j * 5] + stats[j * 5 + 2], stats[j * 5 + 1] + stats[j * 5 + 3]] });
    for (let i = 0; i < N; i++) if (labels[i]) region[i] = base + labels[i] - 1;
  }
  return { region, comps };
}

// The whole analysis. comps come back in stacking order, bottom to top; each has its index in `region` (id).
// A generator (it yields between stages); analyse() runs it to the end.
export function analyse(rgba, w, h, minPx = 6) { const g = analyseSteps(rgba, w, h, minPx); let r; while (!(r = g.next()).done); return r.value; }
export function* analyseSteps(rgba, w, h, minPx = 6) {
  const pm = premultiply(rgba, w, h), core = flatPixels(pm, w, h); yield;
  const cols = palette(pm, core, w, h); yield;
  const { lab, sec, t } = label(pm, core, cols, w, h), K = cols.length; yield;
  let mn = Infinity, clear = -1; cols.forEach((c, k) => { if (c[3] < mn) { mn = c[3]; clear = k; } }); if (!(mn < 128)) clear = -1;
  const { region, comps: all } = components(lab, K, w, h, minPx); yield;
  all.forEach((c, i) => { c.id = i; });
  const nb = 2 * w + 2 * h - 4, onBorder = new Int32Array(all.length);
  for (let x = 0; x < w; x++) { onBorder[region[x]]++; if (h > 1) onBorder[region[(h - 1) * w + x]]++; }
  for (let y = 1; y < h - 1; y++) { onBorder[region[y * w]]++; if (w > 1) onBorder[region[y * w + w - 1]]++; }
  let bgi = -1, best = 0.5 * nb;
  all.forEach((c, i) => { if (onBorder[i] > best) { bgi = i; best = onBorder[i]; } });
  let background = -1, comps = all.slice();
  if (bgi >= 0) { background = all[bgi].color; comps.splice(bgi, 1); if (background === clear) background = -1; }
  comps = comps.filter(c => c.color !== clear);
  for (const c of comps) {   // area enclosed by the outer edge: an enclosing region is always larger
    const [x0, y0, x1, y1] = c.bbox, bw = x1 - x0, bh = y1 - y0, m = new Uint8Array(bw * bh);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[(y - y0) * bw + x - x0] = region[y * w + x] === c.id ? 1 : 0;
    let s = 0; for (const ct of findContours(m, bw, bh, 'external').contours) s += contourArea(ct);
    c.filled = s + c.area * 1e-6;
  }
  comps = comps.map((c, i) => [c, i]).sort((A, B) => (B[0].filled - A[0].filled) || (A[1] - B[1])).map(e => e[0]);
  return { cols, clear, comps, background, lab, sec, t, region };
}

// Soft coverage (0..1) of layer i's shape: itself plus every region above it that it touches.
// Returns { cov: Float64Array over the bounding box (x0, y0, w, h) of where it is above zero }.
export function layerCoverage(i, an, w, h) {
  const { comps, region, lab, sec, t } = an, N = w * h, above = new Uint8Array(comps.length + 1);
  const pos = new Int32Array(an.comps.length ? Math.max(...an.comps.map(c => c.id)) + 1 : 0).fill(-1);
  comps.forEach((c, q) => { pos[c.id] = q; });
  const U = new Uint8Array(N);
  for (let p = 0; p < N; p++) { const r = region[p]; if (r >= 0 && pos[r] >= i) U[p] = 1; }
  const { labels } = connectedComponents(U, w, h, 8);
  let first = -1; const me = comps[i].id;
  for (let p = 0; p < N; p++) if (region[p] === me) { first = p; break; }
  const L = labels[first], M = new Uint8Array(N);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let p = 0; p < N; p++) if (labels[p] === L) { M[p] = 1; const x = p % w, y = (p - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  // sec_in: next to M's pixels of color b, and blending toward b
  const secIn = new Uint8Array(N);
  const X0 = Math.max(x0 - 1, 0), X1 = Math.min(x1 + 1, w - 1), Y0 = Math.max(y0 - 1, 0), Y1 = Math.min(y1 + 1, h - 1);
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
    const p = y * w + x, b = sec[p]; if (b < 0) continue;
    let hit = false;
    for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue; const q = yy * w + xx; if (M[q] && lab[q] === b) { hit = true; break; } }
    if (hit) secIn[p] = 1;
  }
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
  const cov = new Float64Array(N);
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
    const p = y * w + x, v = (M[p] ? 1 - t[p] : 0) + (secIn[p] ? t[p] : 0); cov[p] = v;
    if (v > 0) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  }
  return { cov, x0: bx0, y0: by0, x1: bx1, y1: by1 };
}
