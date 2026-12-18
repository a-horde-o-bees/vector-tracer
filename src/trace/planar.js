// Cut an image with several flat colors into regions that share their boundaries (port of
// reference/vector_tracer/planar.py). Not used by the page yet: it is the start of the regions model.
//
// Nothing is combined here. Every connected area of one color is a region, and the image is a map:
//   regions  - connected areas of one color (the one covering most of the image border is the background), read in
//              the map UP times finer than the image, so a stripe a pixel wide is its own region
//   edges    - the line where two regions meet, traced once and used by both
//   vertices - the points where three or more regions meet, so where one edge runs into others
// Every region's outline is a loop of edges, so neighbours match exactly and each vertex is a corner of
// the regions that end there.
import { premultiply, flatPixels, palette, label, components, MERGE } from './regions.js';
import { resizeCubicF32 } from './resize.js';
import { simplifySteps } from './simplify.js';
import { mendSqueezes } from './squeeze.js';

export const UP = 4;      // the map is cut at this many times the source resolution, so edges are sub-pixel accurate

// Returns { L: Int32Array label map at UP x source size (index of the region, or -1), W, H (its size),
//           regions: [{ color, area (source px), background, clear }], cols: palette (premultiplied RGBA) }
export function partition(rgba, w, h, minPx = 6, soft = false) { const g = partitionSteps(rgba, w, h, minPx, MERGE, soft); let r; while (!(r = g.next()).done); return r.value; }
// the same as a generator: it yields between steps so a page can stay responsive
// simplify: { areas, colors } for a picture that is not flat colors (simplify.js); its areas have no blended edge
// pixels to read, so their borders run along the pixels' own edges
export function* partitionSteps(rgba, w, h, minPx = 6, merge = MERGE, soft = true, simplify = null) {   // merge: the color tolerance (regions.js MERGE); soft: see regions.js label
  let cols, lab, sec, t, simplified = null, pm = null;
  if (simplify) {
    simplified = yield* simplifySteps(rgba, w, h, minPx, merge, simplify);
    ({ cols, lab } = simplified); sec = new Int32Array(w * h).fill(-1); t = new Float64Array(w * h);
  } else {
    pm = premultiply(rgba, w, h); const core = flatPixels(pm, w, h); yield;
    cols = palette(pm, core, w, h, merge); yield;
    ({ lab, sec, t } = label(pm, core, cols, w, h, soft, merge)); yield;
  }
  // specks of a color in the pixels (smaller than minPx) are given to the color around them first: where three colors
  // meet, the pixel at the point holds some of each and can read as a fourth, or as the one of the three the other
  // two blend to
  components(lab, cols.length, w, h, minPx); yield;
  let mn = Infinity, clear = -1; cols.forEach((c, k) => { if (c[3] < mn) { mn = c[3]; clear = k; } }); if (!(mn < 128)) clear = -1;
  // How much of each color every pixel holds (its own, less what it blends away, and what it blends toward), drawn
  // UP times finer, and each fine pixel given the color it holds most of. The regions are then read in the fine map,
  // not in the pixels: a stripe a pixel wide between two others of the other color has its pixels touching the next
  // stripe's only at their corners, so read in the pixels every stripe of a color ran into the next (and the stripes
  // between them were cut). In the fine map the color shows where it is, and each stripe is whole and apart.
  const K = cols.length, W = w * UP, H = h * UP, best = new Float32Array(W * H).fill(-1), C = new Int32Array(W * H).fill(-1);
  const cov = new Float32Array(w * h);
  for (let k = 0; k < K; k++) {
    yield;
    let y0 = h, y1 = -1, x0 = w, x1 = -1;
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
      let v = lab[p] === k ? 1 - t[p] : 0;
      if (sec[p] === k) {   // a blend toward a color counts only next to a pixel of that color
        let touch = false;
        for (let dy = -1; dy <= 1 && !touch; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w && lab[yy * w + xx] === k) { touch = true; break; } }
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
    for (let y = 0; y < ch * UP; y++) for (let x = 0, q = (y + y0 * UP) * W + x0 * UP; x < BW; x++, q++) { const v = big[y * BW + x]; if (v > best[q]) { best[q] = v; C[q] = k; } }
  }
  yield;
  // stripes too fine for the pixels: drawn through between the places their edges come in (squeeze.js)
  if (pm) { mendSqueezes(C, W, H, UP, pm, cols, w, h, merge, planarMap, sameColor); yield; }
  // regions: areas of one color in the fine map, joined along the sides of its fine pixels (not their corners)
  const { R, n, area } = sameColor(C, W, H); yield;
  // specks (smaller than minPx source px) go to what they share most of their border with, smallest first
  const rep = Int32Array.from({ length: n }, (_, i) => i), top = c => { while (rep[c] !== c) c = rep[c] = rep[rep[c]]; return c; };
  const small = [...Array(n).keys()].filter(c => area[c] < minPx * UP * UP).sort((a, b) => area[a] - area[b] || a - b);
  if (small.length) {
    const isSmall = new Uint8Array(n); for (const c of small) isSmall[c] = 1;
    const pix = new Map(); for (const c of small) pix.set(c, []);
    for (let q = 0; q < W * H; q++) if (isSmall[R[q]]) pix.get(R[q]).push(q);
    for (const c of small) {
      if (top(c) !== c || area[c] >= minPx * UP * UP) continue;
      const cnt = new Map();
      for (const q of pix.get(c)) {
        const x = q % W, nb = [x > 0 ? q - 1 : -1, x + 1 < W ? q + 1 : -1, q >= W ? q - W : -1, q + W < W * H ? q + W : -1];
        for (const o of nb) { if (o < 0) continue; const r = top(R[o]); if (r !== c) cnt.set(r, (cnt.get(r) || 0) + 1); }
      }
      let to = -1, bc = 0; for (const [r, m] of cnt) if (m > bc || (m === bc && r < to)) { bc = m; to = r; }
      if (to < 0) continue;
      rep[c] = to; area[to] += area[c];
      if (isSmall[to]) pix.get(to).push(...pix.get(c));
    }
    yield;
  }
  // numbered by color, then by where each first appears scanning the map
  const firstAt = new Int32Array(n).fill(-1);
  for (let q = 0; q < W * H; q++) { const r = top(R[q]); if (firstAt[r] < 0) firstAt[r] = q; }
  const roots = [...Array(n).keys()].filter(c => top(c) === c).sort((a, b) => (C[firstAt[a]] - C[firstAt[b]]) || (firstAt[a] - firstAt[b]));
  const id = new Int32Array(n).fill(-1); roots.forEach((r, i) => { id[r] = i; });
  const L = new Int32Array(W * H), counts = new Float64Array(roots.length), border = new Float64Array(roots.length);
  for (let q = 0; q < W * H; q++) { const r = id[top(R[q])]; L[q] = r; counts[r]++; }
  for (let x = 0; x < W; x++) { border[L[x]]++; if (H > 1) border[L[(H - 1) * W + x]]++; }
  for (let y = 1; y < H - 1; y++) { border[L[y * W]]++; if (W > 1) border[L[y * W + W - 1]]++; }
  const nb = 2 * W + 2 * H - 4;
  const regions = roots.map((r, i) => ({ color: C[firstAt[r]], area: counts[i] / UP / UP, background: border[i] > 0.5 * nb, clear: C[firstAt[r]] === clear }));
  return { L, W, H, regions, cols, simplified: simplified && { areas: simplified.areas, colors: simplified.colors, most: simplified.most } };
}

// Areas of one value in a map (C, W x H), joined along the sides of its cells. Returns { R (area of each cell), n,
// area (cells in each) }.
function sameColor(C, W, H) {
  const N = W * H, R = new Int32Array(N), parent = [0];
  const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0, q = 0; y < H; y++) for (let x = 0; x < W; x++, q++) {
    const c = C[q]; let l = 0;
    if (x > 0 && C[q - 1] === c) l = find(R[q - 1]);
    if (y > 0 && C[q - W] === c) { const u = find(R[q - W]); if (!l) l = u; else if (u !== l) { if (u < l) { parent[l] = u; l = u; } else parent[u] = l; } }
    if (!l) { l = parent.length; parent.push(l); }
    R[q] = l;
  }
  const rank = new Int32Array(parent.length).fill(-1); let n = 0;
  for (let q = 0; q < N; q++) { const r = find(R[q]); if (rank[r] < 0) rank[r] = n++; R[q] = rank[r]; }
  const area = new Float64Array(n); for (let q = 0; q < N; q++) area[R[q]]++;
  return { R, n, area };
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
