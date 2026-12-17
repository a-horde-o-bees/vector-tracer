// Simplifying a picture that is not made of flat colors (a photograph, a painting): an optional step, off unless
// asked for, so a clean drawing is traced exactly as without it.
//
// A shaded surface has no flat colors: cut by color it comes out as bands, one for each step of the shading, and the
// borders between the bands are not borders of anything. What a border has that a band's edge has not is a sudden
// change. So:
//   1. the picture is smoothed in a way that keeps borders (smooth.js), which evens out grain and fine shading;
//   2. it is cut into areas of one color exactly as a drawing is (regions.js): too many areas, in bands;
//   3. every border between two touching areas gets a strength: how much the color changes across it (the mean step
//      between the pixels either side, read one pixel further back so a soft border counts in full) plus a share of
//      how different the two areas are on average;
//   4. the weakest border is removed, joining its two areas into one with their average color, again and again. The
//      order is recorded, so any number of areas is a point on one line: the first so-many joins are replayed, and
//      going back to more areas undoes the last ones. Nothing has been fitted yet: areas are sets of pixels.
//   5. the areas' colors are then reduced: the two nearest colors become one (their average, by area), until the
//      asked number is left; touching areas that end with the same color are one area.
// Left to itself (no numbers asked) it stops joining when the weakest border is six tenths as strong as the color
// tolerance (at the full tolerance a carved pumpkin lost its teeth and the detail of its eyes), and stops reducing
// colors when the nearest two are further apart than the color tolerance.
import { premultiply, flatPixels, palette, label, components, MERGE } from './regions.js';
import { smooth } from './smooth.js';

export const SMOOTH = { radius: 4, passes: 4 };   // the smoothing used; its range is the color tolerance
export const AUTO_SHARE = 0.6;                    // left to itself, joining stops when the weakest border is this share of the color tolerance
export const MEAN_SHARE = 0.25;                   // share of the two areas' average color difference in a border's strength

const dist = (a, i, b, j) => Math.hypot(a[i] - b[j], a[i + 1] - b[j + 1], a[i + 2] - b[j + 2], a[i + 3] - b[j + 3]);

// The picture smoothed, cut into areas, and the order in which their borders go. Kept for the last picture and
// settings, so stepping the number of areas or colors does not do it again.
let kept = null;
export function* areasOf(rgba, w, h, minPx, tol) {
  if (kept && kept.rgba === rgba && kept.w === w && kept.h === h && kept.minPx === minPx && kept.tol === tol) return kept.S;
  const N = w * h, sm = smooth(rgba, w, h, { ...SMOOTH, range: tol }); yield;
  const pm = premultiply(sm, w, h), core = flatPixels(pm, w, h), cols = palette(pm, core, w, h, tol); yield;
  const { lab } = label(pm, core, cols, w, h, true, tol); yield;
  const { region, comps } = components(lab, cols.length, w, h, minPx), A = comps.length; yield;
  const n = new Float64Array(A), sum = new Float64Array(4 * A);
  for (let i = 0; i < N; i++) { const r = region[i]; n[r]++; for (let c = 0; c < 4; c++) sum[4 * r + c] += pm[4 * i + c]; }
  // borders between touching areas: pixel pairs across each, and the color steps across them summed
  const nb = Array.from({ length: A }, () => new Map());
  const add = (p, q, pb, qb) => {
    const a = region[p], b = region[q]; if (a === b) return;
    let e = nb[a].get(b); if (!e) { e = { len: 0, s: 0 }; nb[a].set(b, e); nb[b].set(a, e); }
    e.len++; e.s += dist(pm, 4 * (region[pb] === a ? pb : p), pm, 4 * (region[qb] === b ? qb : q));
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (x + 1 < w) add(p, p + 1, x > 0 ? p - 1 : p, x + 2 < w ? p + 2 : p + 1);
    if (y + 1 < h) add(p, p + w, y > 0 ? p - w : p, y + 2 < h ? p + 2 * w : p + w);
  }
  yield;
  // weakest border first; a joined area's border with a third is both its parts' borders with it together
  const live = new Uint8Array(A).fill(1), mean = new Float64Array(4 * A), steps = [];
  for (let a = 0; a < A; a++) for (let c = 0; c < 4; c++) mean[4 * a + c] = sum[4 * a + c] / n[a];
  for (let left = A; left > 1; left--) {
    let best = Infinity, ba = -1, bb = -1;
    for (let a = 0; a < A; a++) if (live[a]) for (const [b, e] of nb[a]) if (b > a) { const v = e.s / e.len + MEAN_SHARE * dist(mean, 4 * a, mean, 4 * b); if (v < best) { best = v; ba = a; bb = b; } }
    if (ba < 0) break;   // areas that touch nothing (none, in one picture)
    steps.push({ a: ba, b: bb, v: best }); live[bb] = 0; n[ba] += n[bb];
    for (let c = 0; c < 4; c++) { sum[4 * ba + c] += sum[4 * bb + c]; mean[4 * ba + c] = sum[4 * ba + c] / n[ba]; }
    nb[ba].delete(bb);
    for (const [c, e] of nb[bb]) { if (c === ba) continue; nb[c].delete(bb); const o = nb[ba].get(c); if (o) { o.len += e.len; o.s += e.s; } else { nb[ba].set(c, e); nb[c].set(ba, e); } }
    nb[bb].clear();
    if (left % 64 === 0) yield;
  }
  const S = { pm, region, A, steps };
  kept = { rgba, w, h, minPx, tol, S };
  return S;
}

// Labels for the tracer: every pixel's color index in a palette of the areas' colors. want: { areas, colors }, each a
// number or null (see the top of the file). Returns { cols (premultiplied RGBA), lab, areas, colors: the numbers used,
// most: the number of areas the picture was first cut into }.
export function* simplifySteps(rgba, w, h, minPx, tol = MERGE, want = {}) {
  const { pm, region, A, steps } = yield* areasOf(rgba, w, h, minPx, tol), N = w * h;
  let m = 0;
  if (want.areas != null) m = Math.min(Math.max(A - Math.round(want.areas), 0), steps.length);
  else while (m < steps.length && steps[m].v < AUTO_SHARE * tol) m++;
  const par = Int32Array.from({ length: A }, (_, i) => i), find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  for (let i = 0; i < m; i++) par[find(steps[i].b)] = find(steps[i].a);
  const id = new Int32Array(A).fill(-1); let M = 0;
  for (let a = 0; a < A; a++) { const r = find(a); if (id[r] < 0) id[r] = M++; }
  const n = new Float64Array(M), sum = new Float64Array(4 * M), of = new Int32Array(N);
  for (let i = 0; i < N; i++) { const r = id[find(region[i])]; of[i] = r; n[r]++; for (let c = 0; c < 4; c++) sum[4 * r + c] += pm[4 * i + c]; }
  yield;
  // the colors: the nearest two become one
  let C = []; for (let r = 0; r < M; r++) C.push({ c: [0, 1, 2, 3].map(q => sum[4 * r + q] / n[r]), n: n[r], ids: [r] });
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]);
  for (;;) {
    if (C.length < 2 || (want.colors != null && C.length <= Math.max(1, Math.round(want.colors)))) break;
    let best = Infinity, bi = 0, bj = 1;
    for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++) { const v = d(C[i].c, C[j].c); if (v < best) { best = v; bi = i; bj = j; } }
    if (want.colors == null && best >= tol) break;
    const P = C[bi], Q = C[bj], t = P.n + Q.n;
    C[bi] = { c: P.c.map((v, q) => (v * P.n + Q.c[q] * Q.n) / t), n: t, ids: [...P.ids, ...Q.ids] }; C.splice(bj, 1);
  }
  C.sort((p, q) => q.n - p.n);
  const colorOf = new Int32Array(M); C.forEach((e, k) => { for (const r of e.ids) colorOf[r] = k; });
  const lab = new Int32Array(N); for (let i = 0; i < N; i++) lab[i] = colorOf[of[i]];
  return { cols: C.map(e => e.c), lab, areas: M, colors: C.length, most: A };
}
