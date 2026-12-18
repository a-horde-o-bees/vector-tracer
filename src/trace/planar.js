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
import { mendSqueezes, squeezePixels, SQ_TURN } from './squeeze.js';

export const PINCH = 1;   // see partitionSteps
export const UP = 4;      // the map is cut at this many times the source resolution, so edges are sub-pixel accurate

// Returns { L: Int32Array label map at UP x source size (index of the region, or -1), W, H (its size),
//           regions: [{ color, area (source px), background, clear }], cols: palette (premultiplied RGBA) }
export function partition(rgba, w, h, minPx = 6, soft = false) { const g = partitionSteps(rgba, w, h, minPx, MERGE, soft); let r; while (!(r = g.next()).done); return r.value; }
// the same as a generator: it yields between steps so a page can stay responsive
// simplify: { areas, colors } for a picture that is not flat colors (simplify.js); its areas have no blended edge
// pixels to read, so their borders run along the pixels' own edges
// pinch (0 to 1): what is drawn where bands narrow past what the pixels can show. 1 (the default) connects them: every
// thin band the pixels show at all is drawn (thinBands), and stripes too fine for the pixels are carried through
// (squeeze.js). 0 draws claws: a band under half a pixel wide is cut at its narrowest, its two sides ending in points
// that meet there, and squeezes are left as the pixels read (but for bands that all narrow into one point, which end
// there, a fan, at any pinch). Between, the thinnest band drawn and how far an edge may
// turn to be carried through go between.
export function* partitionSteps(rgba, w, h, minPx = 6, merge = MERGE, soft = true, simplify = null, pinch = PINCH) {   // merge: the color tolerance (regions.js MERGE); soft: see regions.js label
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
  // two blend to. A pixel so given the color it blends toward still holds what it holds: it is that color blended
  // toward its own (a thin band's pixels, a few in a row each mostly its color, are such specks)
  const own = lab.slice(), back = new Uint8Array(w * h);   // back: a pixel given the color it blends toward, turned round
  components(lab, cols.length, w, h, minPx); yield;
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    if (lab[p] === own[p] || sec[p] !== lab[p]) continue;
    let two = true;   // (only between two colors: where three meet, the speck is the point's own blend, given away)
    for (let dy = -1; dy <= 1 && two; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w && own[yy * w + xx] !== own[p] && own[yy * w + xx] !== lab[p]) { two = false; break; } }
    if (two) { sec[p] = own[p]; t[p] = 1 - t[p]; back[p] = 1; }
  }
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
      if (sec[p] === k) {   // a blend toward a color counts only next to a pixel of that color, or in one that was it (a speck given away)
        let touch = back[p] === 1;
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
  // thin bands, where a band of a color narrows to under half a pixel: none of its pixels holds mostly it (thinBands)
  if (pm) { yield* thinBands(C, W, H, lab, sec, t, K, w, h, pinch, squeezePixels(pm, cols, w, h, merge), pm, cols, merge, minPx); }
  // stripes too fine for the pixels: drawn through between the places their edges come in (squeeze.js)
  if (pm) { mendSqueezes(C, W, H, UP, pm, cols, w, h, merge, planarMap, sameColor, SQ_TURN * pinch); yield; }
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
  const firstAt = new Int32Array(n).fill(-1);   // (its own first pixel: not one of a speck given to it, of another color)
  for (let q = 0; q < W * H; q++) { const r = top(R[q]); if (firstAt[r] < 0 && R[q] === r) firstAt[r] = q; }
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

// Thin bands. Where a band of a color narrows to under half a pixel wide (a pinch), it holds the most of none of the
// pixels it crosses, and the fine map, taking each fine pixel's color as the one it holds most of, loses it: the
// colors either side run together across it, and where it is near half a pixel it comes and goes from pixel to pixel
// (torn, jagged ends). It can still be seen: a line of pixels each a little of its color, the same across all the way
// along (what a magic wand follows). Its width is read across it, all that the pixels hold of it added up, which is
// steady along it however it lies on the pixels, and it is drawn on the ridge of its color's coverage that wide (and
// at least a fine pixel each side, so it stays whole), where it joins two parts of its color that the map has apart:
// a band between two of one other color (not where three colors meet), and not a corner's tip. Where two are drawn on
// the same fine pixel, the one that holds more of it keeps it. Not in a squeeze, where no pixel is clear: squeeze.js
// reads those. pinch (0 to 1) is how thin a band is still drawn: at 1 any band the pixels show at all; at 0 none under
// half a pixel. A band that narrows under that is cut at its narrowest, and each side ends in a point (a claw) reaching
// to there: the claws of a band cut meet tip to tip. Where bands of two colors pass within one pixel side by side, the
// pixels hold a blend of both, and which goes on through cannot be read: there the claws interleave.
function* thinBands(C, W, H, lab, sec, t, K, w, h, pinch, squeeze, pm, cols, merge, minPx) {
  const floor = 0.5 * (1 - pinch), cov = new Float32Array(w * h), held = new Float32Array(W * H);   // held: how much of its color each fine pixel drawn on holds
  for (let k = 0; k < K; k++) {
    let y0 = h, y1 = -1, x0 = w, x1 = -1;
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
      cov[p] = lab[p] === k ? 1 - t[p] : sec[p] === k ? t[p] : 0;
      if (lab[p] !== k && sec[p] === k && t[p] > 0) { if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    }
    if (y1 < 0) continue;
    yield;
    y0 = Math.max(y0 - 3, 0); y1 = Math.min(y1 + 4, h); x0 = Math.max(x0 - 3, 0); x1 = Math.min(x1 + 4, w);
    const cw = x1 - x0, ch = y1 - y0, crop = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = cov[(y + y0) * w + x + x0];
    const FW = cw * UP, FH = ch * UP, ox = x0 * UP, oy = y0 * UP, U = resizeCubicF32(crop, cw, ch, UP), F = blur(U, FW, FH, 0.6 * UP);
    const at = (x, y) => { x = Math.min(FW - 1, Math.max(0, x)); y = Math.min(FH - 1, Math.max(0, y)); const ix = Math.min(FW - 2, Math.floor(x)), iy = Math.min(FH - 2, Math.floor(y)), fx = x - ix, fy = y - iy, i = iy * FW + ix;
      return (F[i] * (1 - fx) + F[i + 1] * fx) * (1 - fy) + (F[i + FW] * (1 - fx) + F[i + FW + 1] * fx) * fy; };
    const paint = [];
    for (let y = 1; y < FH - 1; y++) for (let x = 1; x < FW - 1; x++) {
      const i = y * FW + x, v = F[i]; if (squeeze[Math.floor((y + oy) / UP) * w + Math.floor((x + ox) / UP)] || v <= 0.02 || (v >= 0.5 && C[(y + oy) * W + x + ox] === k)) continue;   // (the ridge of a band the map holds in places still drawn on, so it is whole)
      // across the ridge: the direction the coverage bends down most
      const hxx = F[i - 1] - 2 * v + F[i + 1], hyy = F[i - FW] - 2 * v + F[i + FW], hxy = (F[i + FW + 1] - F[i + FW - 1] - F[i - FW + 1] + F[i - FW - 1]) / 4;
      const tr = (hxx + hyy) / 2, dd = Math.sqrt(((hxx - hyy) / 2) ** 2 + hxy * hxy), l1 = tr - dd, l2 = tr + dd;
      if (!(l1 < 0) || l1 > l2) continue;
      let nx = hxy, ny = l1 - hxx; if (Math.abs(nx) + Math.abs(ny) < 1e-12) { nx = l1 - hyy; ny = hxy; } const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      if (at(x - nx, y - ny) > v || at(x + nx, y + ny) > v) continue;
      // and a band: its color falls off well either side within a pixel (not the ripple along a slanted edge's steps,
      // which has the color's inside on one side; bands side by side may have the next a pixel away)
      // (read in the pixels' own coverage, U: the blur fills in a gap under a pixel between two of the color)
      const u0 = Math.max(U[i], 1e-6), falls = sg => { for (let j = 1; j <= UP; j++) { const X = Math.round(x + sg * nx * j), Y = Math.round(y + sg * ny * j); if (X < 0 || Y < 0 || X >= FW || Y >= FH || U[Y * FW + X] <= 0.75 * u0) return true; } return false; };
      if (!falls(1) || !falls(-1)) continue;
      // its width: the coverage added up across it, out each side until the blurred coverage stops falling (the sum is of
      // the pixels' own, U: the blur carries a band on past where it ends, as far again as it spreads)
      const uat = (x, y) => { const X = Math.round(x), Y = Math.round(y); return X < 0 || Y < 0 || X >= FW || Y >= FH ? 0 : Math.max(0, U[Y * FW + X]); };
      let sum = uat(x, y), prev = v; for (let j = 1; j <= 2 * UP; j++) { const u = at(x + nx * j, y + ny * j); if (u > prev) break; sum += uat(x + nx * j, y + ny * j); prev = u; }
      prev = v; for (let j = 1; j <= 2 * UP; j++) { const u = at(x - nx * j, y - ny * j); if (u > prev) break; sum += uat(x - nx * j, y - ny * j); prev = u; }
      const wd = sum / UP; if (wd >= 1.5) continue;   // (a band 1.5 px wide or more has pixels mostly its color all along)
      // pinched between two of one other color (where three colors meet, a tip is the meeting point's, and an edge
      // between two colors can blend to look like a third), and seen: the pixel it is in is more than just that color
      const r = Math.max(wd * UP / 2, 0.5) + UP, A = C[clampF(y + oy + ny * r, H) * W + clampF(x + ox + nx * r, W)], B = C[clampF(y + oy - ny * r, H) * W + clampF(x + ox - nx * r, W)];
      if (A !== B || A < 0 || A === k || away(pm, 4 * (Math.floor((y + oy) / UP) * w + Math.floor((x + ox) / UP)), cols[A]) <= merge / 2) continue;
      paint.push(x, y, nx, ny, Math.max(wd * UP / 2, 0.5), v, wd * UP / 2 + UP / 2, A, wd);
    }
    // A band is drawn where it joins two parts of its color: ridge points joined (each within a fine pixel and a half of
    // the next) are a band if, taken out of the map, the color either side of them is in two pieces, each bigger than a
    // speck, that are apart near them (within two pixels round: the two ends of a band cut at a pinch, though they may
    // join far round). A corner's tip, which the blur draws out past the corner, is the tip of one piece only, and is
    // left to the map. A band is drawn as wide as it is (and at least a fine pixel, so it stays whole), where the pixels
    // hold some of it (U, before the blur, which carries a band on past where it ends); where it narrows under the
    // thinnest drawn (floor), it is cut at its narrowest: the two sides end in points (claws) that meet there.
    const S = 9, np = paint.length / S, at2 = new Map(), up = Int32Array.from({ length: np }, (_, i) => i), top = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let m = 0; m < np; m++) at2.set(paint[S * m + 1] * FW + paint[S * m], m);
    const join = (m, keep) => { const x = paint[S * m], y = paint[S * m + 1]; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const o = at2.get((y + dy) * FW + x + dx);
      if (o !== undefined && keep(o)) { const a = top(m), b = top(o); if (a !== b) up[a] = b; } } };
    for (let m = 0; m < np; m++) join(m, () => true);
    // a band's ridge breaks where it steps from one row of pixels to the next: an end carried on along it, as far as two
    // pixels over pixels that hold some of it, to another piece of the band lying the same way is joined to it
    const bridge = new Map(), ahead = (m, sg, ok) => { const x = paint[S * m], y = paint[S * m + 1], tx = -paint[S * m + 3], ty = paint[S * m + 2];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const o = at2.get((y + dy) * FW + x + dx); if (o !== undefined && o !== m && ok(o) && sg * (dx * tx + dy * ty) > 0.3) return true; } return false; };
    for (let m = 0; m < np; m++) for (const sg of [-1, 1]) {
      if (ahead(m, sg, o => top(o) === top(m))) continue;
      const x = paint[S * m], y = paint[S * m + 1], tx = -paint[S * m + 3], ty = paint[S * m + 2], hw = paint[S * m + 4], got = [];
      for (let j = 1; j <= 2 * UP; j++) { const cx = x + sg * tx * j, cy = y + sg * ty * j, X = Math.round(cx), Y = Math.round(cy);
        if (X < 1 || Y < 1 || X >= FW - 1 || Y >= FH - 1 || U[Y * FW + X] < 0.05) break;
        let o = -1; for (let dy = -1; dy <= 1 && o < 0; dy++) for (let dx = -1; dx <= 1; dx++) { const c = at2.get((Y + dy) * FW + X + dx); if (c !== undefined && top(c) !== top(m) && Math.abs(paint[S * c + 2] * paint[S * m + 2] + paint[S * c + 3] * paint[S * m + 3]) > 0.87) { o = c; break; } }
        if (o >= 0) { const a = top(m), b = top(o); up[a] = b; bridge.set(m, (bridge.get(m) || []).concat(got)); break; }
        for (let i = -hw; i <= hw + 1e-9; i += 0.5) { const XX = Math.round(cx + paint[S * m + 2] * i) + ox, YY = Math.round(cy + paint[S * m + 3] * i) + oy; if (XX >= 0 && YY >= 0 && XX < W && YY < H) got.push(YY * W + XX); } }
    }
    const cells = m => { const out = bridge.get(m)?.slice() || [], x = paint[S * m], y = paint[S * m + 1], nx = paint[S * m + 2], ny = paint[S * m + 3], hw = paint[S * m + 4];
      for (let j = -hw; j <= hw + 1e-9; j += 0.5) { const X = Math.round(x + nx * j) + ox, Y = Math.round(y + ny * j) + oy;
        if (X >= 0 && Y >= 0 && X < W && Y < H && U[(Y - oy) * FW + X - ox] >= 0.05) out.push(Y * W + X); } return out; };
    // cells of color k across a band, from past half its drawn width (hw, fine px; -1: all of it) to half a pixel past
    // its own, given to the color either side of it, unless a band is drawn on them: what the map has of the color past
    // a band's width is the pixels' steps (torn edges, spurs)
    const trim = (m, hw) => { const x = paint[S * m], y = paint[S * m + 1], nx = paint[S * m + 2], ny = paint[S * m + 3], out = paint[S * m + 6], a = paint[S * m + 7];
      for (let j = hw + 1; j <= out + 1e-9; j += 0.5) for (const sg of [-1, 1]) {
        const X = Math.round(x + sg * nx * j) + ox, Y = Math.round(y + sg * ny * j) + oy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const q = Y * W + X; if (C[q] === k && !held[q]) C[q] = a; } };
    const chains = new Map(); for (let m = 0; m < np; m++) { const r = top(m); if (!chains.has(r)) chains.set(r, []); chains.get(r).push(m); }
    for (const ms of chains.values()) {
      const all = new Set(ms.flatMap(cells)); if (!all.size) continue;
      const own = new Set(ms);
      const add = [...all].filter(q => C[q] !== k);
      let bx0 = W, by0 = H, bx1 = -1, by1 = -1; for (const q of all) { const X = q % W, Y = (q - X) / W; bx0 = Math.min(bx0, X); by0 = Math.min(by0, Y); bx1 = Math.max(bx1, X); by1 = Math.max(by1, Y); }
      bx0 = Math.max(0, bx0 - 2 * UP); by0 = Math.max(0, by0 - 2 * UP); bx1 = Math.min(W - 1, bx1 + 2 * UP); by1 = Math.min(H - 1, by1 + 2 * UP);
      const bw = bx1 - bx0 + 1, piece = new Int32Array(bw * (by1 - by0 + 1)).fill(-1); let pieces = 0;
      const pieceAt = q => { const X = q % W, Y = (q - X) / W; if (X < bx0 || X > bx1 || Y < by0 || Y > by1 || C[q] !== k) return -1; const b = (Y - by0) * bw + X - bx0;
        if (piece[b] < 0) { piece[b] = pieces; const st = [b]; while (st.length) { const c = st.pop(), cx = c % bw, cy = (c - cx) / bw;
          for (const [ddx, ddy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = cx + ddx, yy = cy + ddy; if (xx < 0 || yy < 0 || xx >= bw || yy > by1 - by0) continue; const d = yy * bw + xx;
            if (piece[d] < 0 && C[(yy + by0) * W + xx + bx0] === k) { piece[d] = pieces; st.push(d); } } } pieces++; }
        return piece[b]; };
      // (a piece smaller than a speck, which the map would give away, is not one: a fleck the map left past a tip)
      const met = new Set(), from = new Map(); for (const q of add) for (const o of [q - 1, q + 1, q - W, q + W]) { const p = pieceAt(o); if (p >= 0 && !from.has(p)) from.set(p, o); }
      for (const [p, o] of from) if (reaches(C, W, H, o, k, minPx * UP * UP)) met.add(p);
      const joins = met.size >= 2;
      // where it is under the floor, each stretch of it is cut at its narrowest point, a fine pixel and a half round,
      // where it narrows from both sides (not at its end: a corner's tip): in a band drawn, or one the map has whole
      const cut = new Set(), lowIn = new Set(ms.filter(m => paint[S * m + 8] < floor));
      if (lowIn.size && (joins || !add.length)) {
        for (const m of lowIn) up[m] = m; for (const m of lowIn) join(m, o => lowIn.has(o));
        const runs = new Map(); for (const m of lowIn) { const r = top(m); if (!runs.has(r) || paint[S * m + 8] < paint[S * runs.get(r) + 8]) runs.set(r, m); }
        const side = (m, sg) => { const x = paint[S * m], y = paint[S * m + 1], tx = -paint[S * m + 3], ty = paint[S * m + 2];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const o = at2.get((y + dy) * FW + x + dx); if (o !== undefined && own.has(o) && sg * (dx * tx + dy * ty) > 0.3) return true; } return false; };
        for (const c of runs.values()) if (side(c, 1) && side(c, -1)) for (const m of ms) if (Math.hypot(paint[S * m] - paint[S * c], paint[S * m + 1] - paint[S * c + 1]) <= 1.5) cut.add(m);
      }
      if (!joins) { if (lowIn.size) for (const m of ms) trim(m, cut.has(m) ? -1 : paint[S * m + 4]); continue; }   // (trimmed where it ends in claws)
      for (const m of ms) if (!cut.has(m)) { const v = paint[S * m + 5]; for (const q of cells(m)) if (v > held[q]) { C[q] = k; held[q] = v; } }
      for (const m of ms) trim(m, cut.has(m) ? -1 : paint[S * m + 4]);
    }
  }
}

const clampF = (v, n) => Math.min(n - 1, Math.max(0, Math.round(v)));
// how far a pixel (premultiplied, pm from index i) is from color c
const away = (pm, i, c) => Math.hypot(pm[i] - c[0], pm[i + 1] - c[1], pm[i + 2] - c[2], pm[i + 3] - c[3]);

// whether the area of value k in map C (W x H) holding cell q has n cells or more (searched only until it has)
function reaches(C, W, H, q, k, n) {
  const seen = new Set([q]), st = [q];
  while (st.length) { const c = st.pop(), x = c % W; if (seen.size >= n) return true;
    for (const d of [x > 0 ? c - 1 : -1, x + 1 < W ? c + 1 : -1, c - W, c + W]) if (d >= 0 && d < W * H && C[d] === k && !seen.has(d)) { seen.add(d); st.push(d); } }
  return seen.size >= n;
}

// A map (W x H) blurred by a Gaussian of deviation sd (cells), each way in turn.
function blur(F, W, H, sd) {
  const r = Math.ceil(3 * sd), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sd * sd))), ks = k.reduce((a, b) => a + b, 0), T = new Float32Array(W * H), O = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let i = -r; i <= r; i++) s += k[i + r] * F[y * W + Math.min(W - 1, Math.max(0, x + i))]; T[y * W + x] = s / ks; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let i = -r; i <= r; i++) s += k[i + r] * T[Math.min(H - 1, Math.max(0, y + i)) * W + x]; O[y * W + x] = s / ks; }
  return O;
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
