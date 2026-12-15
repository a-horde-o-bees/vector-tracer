// Cut an image with several flat colors into regions that share their boundaries (port of
// reference/vector_tracer/planar.py). Not used by the page yet: it is the start of the regions model.
//
// Nothing is combined here. Every connected area of one color is a region, and the image is a map:
//   regions  - connected areas of one color (the one covering most of the image border is the background)
//   edges    - the line where two regions meet, traced once and used by both
//   vertices - the points where three or more regions meet, so where one edge runs into others
// Every region's outline is a loop of edges, so neighbours match exactly and each vertex is a corner of
// the regions that end there.
import { premultiply, flatPixels, palette, label, components, MERGE } from './regions.js';
import { resizeCubicF32 } from './resize.js';
import { connectedComponents } from './components.js';

export const UP = 4;      // the map is cut at this many times the source resolution, so edges are sub-pixel accurate

// Returns { L: Int32Array label map at UP x source size (index of the region, or -1), W, H (its size),
//           regions: [{ color, area (source px), background, clear }], cols: palette (premultiplied RGBA) }
export function partition(rgba, w, h, minPx = 6) { const g = partitionSteps(rgba, w, h, minPx); let r; while (!(r = g.next()).done); return r.value; }
// the same as a generator: it yields between steps so a page can stay responsive
export function* partitionSteps(rgba, w, h, minPx = 6, merge = MERGE) {   // merge: the color tolerance (regions.js MERGE)
  const pm = premultiply(rgba, w, h), core = flatPixels(pm, w, h); yield;
  const cols = palette(pm, core, w, h, merge); yield;
  const { lab, sec, t } = label(pm, core, cols, w, h); yield;
  const { region, comps } = components(lab, cols.length, w, h, minPx); yield;
  let mn = Infinity, clear = -1; cols.forEach((c, k) => { if (c[3] < mn) { mn = c[3]; clear = k; } }); if (!(mn < 128)) clear = -1;
  const W = w * UP, H = h * UP, best = new Float32Array(W * H).fill(-1), L = new Int32Array(W * H).fill(-1);
  const nb = 2 * w + 2 * h - 4, regions = [];
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i]; if (i) yield;
    let onB = 0;
    for (let x = 0; x < w; x++) { if (region[x] === i) onB++; if (h > 1 && region[(h - 1) * w + x] === i) onB++; }
    for (let y = 1; y < h - 1; y++) { if (region[y * w] === i) onB++; if (w > 1 && region[y * w + w - 1] === i) onB++; }
    regions.push({ color: c.color, area: 0, background: onB > 0.5 * nb, clear: c.color === clear });
    // soft coverage: the region's own pixels, less what each blends away, plus what neighbours blend toward it
    const cov = new Float64Array(w * h); let y0 = h, y1 = -1, x0 = w, x1 = -1;
    const [bx0, by0, bx1, by1] = c.bbox;
    for (let y = Math.max(by0 - 1, 0); y <= Math.min(by1, h - 1); y++) for (let x = Math.max(bx0 - 1, 0); x <= Math.min(bx1, w - 1); x++) {
      const p = y * w + x; let v = 0;
      if (region[p] === i) v = 1 - t[p];
      else if (sec[p] === c.color) {
        let touch = false;
        for (let dy = -1; dy <= 1 && !touch; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w && region[yy * w + xx] === i) { touch = true; break; } }
        if (touch) v = t[p];
      }
      cov[p] = v;
      if (v > 0) { if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    }
    if (y1 < 0) continue;
    y0 = Math.max(y0 - 2, 0); y1 = Math.min(y1 + 3, h); x0 = Math.max(x0 - 2, 0); x1 = Math.min(x1 + 3, w);
    const cw = x1 - x0, ch = y1 - y0, crop = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = cov[(y + y0) * w + x + x0];
    const big = resizeCubicF32(crop, cw, ch, UP), BW = cw * UP;
    for (let y = 0; y < ch * UP; y++) for (let x = 0; x < BW; x++) {
      const q = (y + y0 * UP) * W + x + x0 * UP, v = big[y * BW + x];
      if (v > best[q]) { best[q] = v; L[q] = i; }
    }
  }
  yield;
  // every region in one piece: stray bits go to whatever surrounds them
  const m = new Uint8Array(W * H);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < comps.length; i++) {
      yield;
      for (let q = 0; q < W * H; q++) m[q] = L[q] === i ? 1 : 0;
      const { n, labels, stats } = connectedComponents(m, W, H, 4);
      if (n <= 2) continue;
      let keep = 1; for (let j = 2; j < n; j++) if (stats[j * 5 + 4] > stats[keep * 5 + 4]) keep = j;
      for (let j = 1; j < n; j++) {
        if (j === keep) continue;
        const sx0 = stats[j * 5], sy0 = stats[j * 5 + 1], sx1 = sx0 + stats[j * 5 + 2], sy1 = sy0 + stats[j * 5 + 3];
        const cnt = new Map(); let any = false;
        for (let y = Math.max(sy0 - 1, 0); y <= Math.min(sy1, H - 1); y++) for (let x = Math.max(sx0 - 1, 0); x <= Math.min(sx1, W - 1); x++) {
          const q = y * W + x; if (labels[q] === j) continue;
          let touch = false;
          for (let dy = -1; dy <= 1 && !touch; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < H && xx >= 0 && xx < W && labels[yy * W + xx] === j) { touch = true; break; } }
          if (touch) { any = true; cnt.set(L[q], (cnt.get(L[q]) || 0) + 1); }
        }
        if (!any) continue;
        let bl = 0, bc = -1; for (const [l, c] of cnt) if (c > bc || (c === bc && l < bl)) { bc = c; bl = l; }
        for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) if (labels[y * W + x] === j) L[y * W + x] = bl;
      }
    }
  }
  const counts = new Float64Array(comps.length); for (let q = 0; q < W * H; q++) if (L[q] >= 0) counts[L[q]]++;
  regions.forEach((r, i) => { r.area = counts[i] / UP / UP; });
  return { L, W, H, regions, cols };
}

// Edges and vertices of a label map. Returns { vertices: [[x, y]] (source px),
//   edges: [{ a, b (vertex indices, or -1 for a closed loop), pts: [[x, y]] (from a to b), left, right
//             (the regions on each side, walking along pts; -1 is outside the image) }] }
export function planarMap(L, W, H) {
  const PW = W + 2, P = (x, y) => (x < 1 || y < 1 || x > W || y > H) ? -1 : L[(y - 1) * W + x - 1];   // padded with -1
  const cid = (x, y) => y * (W + 1) + x, NC = (W + 1) * (H + 1);
  const adj = new Map();
  const add = (a, b, l, r) => { if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []); adj.get(a).push([b, l, r]); adj.get(b).push([a, r, l]); };
  // cracks between pixels, as steps between grid corners: under padded row y (east), right of padded column x (south)
  for (let y = 0; y <= H; y++) for (let x = 0; x < W; x++) if (P(x + 1, y) !== P(x + 1, y + 1)) add(cid(x, y), cid(x + 1, y), P(x + 1, y), P(x + 1, y + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x <= W; x++) if (P(x, y + 1) !== P(x + 1, y + 1)) add(cid(x, y), cid(x, y + 1), P(x + 1, y + 1), P(x, y + 1));
  const xy = c => [(c % (W + 1)) / UP, Math.floor(c / (W + 1)) / UP];
  const verts = [...adj.keys()].filter(c => adj.get(c).length !== 2).sort((a, b) => a - b), vid = new Map(verts.map((c, i) => [c, i]));
  const seen = new Set(), key = (a, b) => a * NC + b, edges = [];
  const walk = (a, step, a0) => {
    let [b, l, r] = step; const pts = [xy(a), xy(b)]; seen.add(key(a, b)); seen.add(key(b, a)); let prev = a;
    while (!vid.has(b) && b !== a0) {
      const nx = adj.get(b).find(s => s[0] !== prev); prev = b; b = nx[0]; seen.add(key(prev, b)); seen.add(key(b, prev)); pts.push(xy(b));
    }
    return [pts, l, r, b];
  };
  for (const a of verts) for (const step of adj.get(a)) {
    if (seen.has(key(a, step[0]))) continue;
    const [pts, l, r, b] = walk(a, step, -1);
    edges.push({ a: vid.get(a), b: vid.get(b), pts, left: l, right: r });
  }
  for (const a of [...adj.keys()].sort((p, q) => p - q)) for (const step of adj.get(a)) {
    if (seen.has(key(a, step[0]))) continue;
    const [pts, l, r] = walk(a, step, a);
    edges.push({ a: -1, b: -1, pts: pts.slice(0, -1), left: l, right: r });
  }
  return { vertices: verts.map(xy), edges };
}
