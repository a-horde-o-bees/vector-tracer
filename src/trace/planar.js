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
import { simplifySteps } from './simplify.js';

export const UP = 4;      // the map is cut at this many times the source resolution, so edges are sub-pixel accurate

// Returns { L: Int32Array label map at UP x source size (index of the region, or -1), W, H (its size),
//           regions: [{ color, area (source px), background, clear }], cols: palette (premultiplied RGBA) }
export function partition(rgba, w, h, minPx = 6, soft = false) { const g = partitionSteps(rgba, w, h, minPx, MERGE, soft); let r; while (!(r = g.next()).done); return r.value; }
// the same as a generator: it yields between steps so a page can stay responsive
// simplify: { areas, colors } for a picture that is not flat colors (simplify.js); its areas have no blended edge
// pixels to read, so their borders run along the pixels' own edges
export function* partitionSteps(rgba, w, h, minPx = 6, merge = MERGE, soft = true, simplify = null) {   // merge: the color tolerance (regions.js MERGE); soft: see regions.js label
  let cols, lab, sec, t, simplified = null;
  if (simplify) {
    simplified = yield* simplifySteps(rgba, w, h, minPx, merge, simplify);
    ({ cols, lab } = simplified); sec = new Int32Array(w * h).fill(-1); t = new Float64Array(w * h);
  } else {
    const pm = premultiply(rgba, w, h), core = flatPixels(pm, w, h); yield;
    cols = palette(pm, core, w, h, merge); yield;
    ({ lab, sec, t } = label(pm, core, cols, w, h, soft, merge)); yield;
  }
  const { region, comps } = components(lab, cols.length, w, h, minPx); yield;
  let mn = Infinity, clear = -1; cols.forEach((c, k) => { if (c[3] < mn) { mn = c[3]; clear = k; } }); if (!(mn < 128)) clear = -1;
  const W = w * UP, H = h * UP, best = new Float32Array(W * H).fill(-1), L = new Int32Array(W * H).fill(-1);
  const nb = 2 * w + 2 * h - 4, regions = [], cov = new Float64Array(w * h);   // cov: all zero between regions
  // how much of the image's border each region has
  const onBorder = new Int32Array(comps.length), edgePx = p => { const i = region[p]; if (i >= 0) onBorder[i]++; };
  for (let x = 0; x < w; x++) { edgePx(x); if (h > 1) edgePx((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { edgePx(y * w); if (w > 1) edgePx(y * w + w - 1); }
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i]; if (i) yield;
    regions.push({ color: c.color, area: 0, background: onBorder[i] > 0.5 * nb, clear: c.color === clear });
    // soft coverage: the region's own pixels, less what each blends away, plus what neighbours blend toward it
    let y0 = h, y1 = -1, x0 = w, x1 = -1;
    const [bx0, by0, bx1, by1] = c.bbox, wipe = () => { for (let y = Math.max(by0 - 1, 0); y <= Math.min(by1, h - 1); y++) cov.fill(0, y * w + Math.max(bx0 - 1, 0), y * w + Math.min(bx1, w - 1) + 1); };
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
    if (y1 < 0) { wipe(); continue; }
    y0 = Math.max(y0 - 2, 0); y1 = Math.min(y1 + 3, h); x0 = Math.max(x0 - 2, 0); x1 = Math.min(x1 + 3, w);
    const cw = x1 - x0, ch = y1 - y0, crop = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = cov[(y + y0) * w + x + x0];
    const big = resizeCubicF32(crop, cw, ch, UP), BW = cw * UP;
    for (let y = 0; y < ch * UP; y++) for (let x = 0; x < BW; x++) {
      const q = (y + y0 * UP) * W + x + x0 * UP, v = big[y * BW + x];
      if (v > best[q]) { best[q] = v; L[q] = i; }
    }
    wipe();
  }
  yield;
  // every region in one piece: stray bits go to whatever surrounds them, and a piece as big as the smallest region kept
  // (minPx source px) becomes a region of its own. Such pieces come from stripes that thin to under a pixel between
  // wider parts: one area of color at the image's resolution, cut in two in the finer map. Given to what surrounds
  // them they would paint a whole stripe in its neighbour's color. Each region is looked at within its own box
  // of the map (kept up to date as bits change hands), not over the whole map: with a thousand regions that is the
  // difference between seconds and minutes.
  const box = new Int32Array(4 * comps.length);   // x0, y0, x1, y1 (inclusive) of each region in L
  const grow = (i, x, y) => { const o = 4 * i; if (x < box[o]) box[o] = x; if (y < box[o + 1]) box[o + 1] = y; if (x > box[o + 2]) box[o + 2] = x; if (y > box[o + 3]) box[o + 3] = y; };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < comps.length; i++) { box[4 * i] = W; box[4 * i + 1] = H; box[4 * i + 2] = -1; box[4 * i + 3] = -1; }
    for (let y = 0, q = 0; y < H; y++) for (let x = 0; x < W; x++, q++) if (L[q] >= 0) grow(L[q], x, y);
    for (let i = 0; i < comps.length; i++) {
      if (i % 16 === 0) yield;
      const X0 = box[4 * i], Y0 = box[4 * i + 1], cw = box[4 * i + 2] - X0 + 1, ch = box[4 * i + 3] - Y0 + 1; if (cw <= 0 || ch <= 0) continue;
      const m = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0, q = (y + Y0) * W + X0; x < cw; x++, q++) m[y * cw + x] = L[q] === i ? 1 : 0;
      const { n, labels, stats } = connectedComponents(m, cw, ch, 4);
      if (n <= 2) continue;
      let keep = 1; for (let j = 2; j < n; j++) if (stats[j * 5 + 4] > stats[keep * 5 + 4]) keep = j;
      const lab = (x, y) => x < X0 || y < Y0 || x >= X0 + cw || y >= Y0 + ch ? 0 : labels[(y - Y0) * cw + x - X0];   // by place in the whole map
      for (let j = 1; j < n; j++) {
        if (j === keep) continue;
        if (stats[j * 5 + 4] >= minPx * UP * UP) {   // its own region, of the same color
          const id = regions.length; regions.push({ color: regions[i].color, area: 0, background: false, clear: regions[i].clear });
          for (let y = stats[j * 5 + 1]; y < stats[j * 5 + 1] + stats[j * 5 + 3]; y++) for (let x = stats[j * 5]; x < stats[j * 5] + stats[j * 5 + 2]; x++) if (labels[y * cw + x] === j) L[(y + Y0) * W + x + X0] = id;
          continue;
        }
        const sx0 = stats[j * 5] + X0, sy0 = stats[j * 5 + 1] + Y0, sx1 = sx0 + stats[j * 5 + 2], sy1 = sy0 + stats[j * 5 + 3];
        const cnt = new Map(); let any = false;
        for (let y = Math.max(sy0 - 1, 0); y <= Math.min(sy1, H - 1); y++) for (let x = Math.max(sx0 - 1, 0); x <= Math.min(sx1, W - 1); x++) {
          const q = y * W + x; if (lab(x, y) === j) continue;
          let touch = false;
          for (let dy = -1; dy <= 1 && !touch; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < H && xx >= 0 && xx < W && lab(xx, yy) === j) { touch = true; break; } }
          if (touch) { any = true; cnt.set(L[q], (cnt.get(L[q]) || 0) + 1); }
        }
        if (!any) continue;
        let bl = 0, bc = -1; for (const [l, c] of cnt) if (c > bc || (c === bc && l < bl)) { bc = c; bl = l; }
        for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) if (lab(x, y) === j) { L[y * W + x] = bl; if (bl >= 0 && bl < comps.length) grow(bl, x, y); }
      }
    }
  }
  const counts = new Float64Array(regions.length); for (let q = 0; q < W * H; q++) if (L[q] >= 0) counts[L[q]]++;
  regions.forEach((r, i) => { r.area = counts[i] / UP / UP; });
  return { L, W, H, regions, cols, simplified: simplified && { areas: simplified.areas, colors: simplified.colors, most: simplified.most } };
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
