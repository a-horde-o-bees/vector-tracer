// Squeezes: stripes too fine for the pixels. Where bands of color narrow to under a pixel wide, no pixel holds only
// one of them, and once two bands together are under two pixels wide the pixels no longer show them at all (they
// show a pattern of their own, at another angle: moire). The fine map (planar.js) cannot read them there, and joins
// or cuts them wherever the pattern says. What the picture still says is how they come in: each band is read clearly
// where it is wide, on every side of the squeeze, and an edge between two colors cannot stop in the middle of one
// (nor can two edges cross: a shape would not be fillable). So each edge that runs into the squeeze runs out of it
// again, the edges keep their order, and the bands are drawn through it between the places their edges come in.
//
//   the squeeze  - pixels further than SQ_EDGE px from any clear pixel: one of a color of the picture (within
//                  `merge`) beside another of the same color. An edge's own blend is a pixel or two wide and always
//                  has clear pixels of each color beside it, so a drawing made of shapes wider than that has none.
//                  The area is taken SQ_PAD px wider, so that the edges are read coming in where they are clear, and
//                  a pocket of the picture reaching into it narrower than SQ_EDGE px either side is taken in too.
//   coming in    - every edge of the fine map that crosses into the squeeze after getting clear of it (further from
//                  it than SQ_EDGE), with the direction it comes in on and the colors either side of it
//   pairing      - each edge coming in is paired with one going out, the pairs not crossing (in order around the
//                  squeeze, as brackets nest), the colors either side the same, and the line between them turning
//                  least from the directions they come in on. An edge left unpaired costs as much as a pair that turns
//                  SQ_TURN degrees at each end. If the best pairing still leaves an edge unpaired, or turns one
//                  further than that, the squeeze is left as the map read it: the bands do not run through it (they
//                  end in it, at a point or against each other), and what they do there cannot be read: unless they
//                  all come in toward one point (spokes), and are drawn as a fan, each ending in a point there.
//   kept         - if the fine map already joins the bands in the squeeze just as the pairs do, it read them well
//                  enough (bands about a pixel wide), and it is kept.
//   drawing      - otherwise the pairs part the squeeze into faces, one color each, and the edges are drawn all at
//                  once as the level lines of a smooth (harmonic) field that takes each face's number where it meets
//                  the squeeze: such level lines never cross, and each runs between the two ends of its pair.
// Nothing here is drawn and compared with the picture: the picture is read where it can be, and the rest is
// carried on from there.
import { findContours } from './contours.js';

export const SQ_EDGE = 1.5;    // px: a pixel this far from any clear pixel is in a squeeze
export const SQ_PAD = 1;       // px: the squeeze is taken this much wider
export const SQ_MIN = 3;       // a squeeze of fewer pixels than this is left alone
export const SQ_TURN = 50;     // degrees: the most an edge through a squeeze may turn at either end from where it came in
const SQ_BACK = 3;             // px of an edge, before it comes in, read for its direction
const SQ_SIDE = 0.3;           // px either side of an edge where its two colors are read

// C: the fine map's color per fine pixel (W x H, UP fine pixels a source pixel); pm, cols, w, h, merge: the picture
// (premultiplied) and its colors; planarMap and sameColor: from planar.js. Mends C in place; returns the squeezes
// found, each { px (source pixels in it), coming, pairs, unpaired, read (kept as the map read it), mended }. turn: the
// most an edge may turn (degrees, SQ_TURN unless given; 0 carries nothing through and leaves every squeeze as read,
// but for a fan: bands that all end in one point end in it whatever is carried through).
export function mendSqueezes(C, W, H, UP, pm, cols, w, h, merge, planarMap, sameColor, turn = SQ_TURN) {
  const zone = squeezePixels(pm, cols, w, h, merge), out = [];
  if (!zone.some(v => v)) return out;
  // the squeeze in fine pixels, SQ_PAD px wider
  const NF = W * H, Z = new Uint8Array(NF), P = SQ_PAD;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!zone[y * w + x]) continue;
    for (let fy = Math.max(0, (y - P) * UP); fy < Math.min(H, (y + P + 1) * UP); fy++) for (let fx = Math.max(0, (x - P) * UP); fx < Math.min(W, (x + P + 1) * UP); fx++) Z[fy * W + fx] = 1; }
  fillPockets(Z, W, H, SQ_EDGE * UP);
  // the squeezes, one by one (8-connected)
  const seen = new Uint8Array(NF);
  for (let s = 0; s < NF; s++) {
    if (!Z[s] || seen[s]) continue;
    const px = [s]; seen[s] = 1;
    for (let q = 0; q < px.length; q++) { const x = px[q] % W, y = (px[q] - x) / W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (Z[j] && !seen[j]) { seen[j] = 1; px.push(j); } } }
    if (px.length < SQ_MIN * UP * UP) continue;
    out.push(mendOne(C, W, H, UP, px, Z, planarMap, sameColor, turn));
  }
  return out;
}

// Chamfer distance (fine px) from the pixels where `on` is set.
function chamfer(on, W, H) {
  const N = W * H, D = new Float32Array(N), R2 = Math.SQRT2;
  for (let i = 0; i < N; i++) D[i] = on[i] ? 0 : 1e9;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; let v = D[i];
    if (x > 0) v = Math.min(v, D[i - 1] + 1); if (y > 0) { v = Math.min(v, D[i - W] + 1); if (x > 0) v = Math.min(v, D[i - W - 1] + R2); if (x + 1 < W) v = Math.min(v, D[i - W + 1] + R2); } D[i] = v; }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) { const i = y * W + x; let v = D[i];
    if (x + 1 < W) v = Math.min(v, D[i + 1] + 1); if (y + 1 < H) { v = Math.min(v, D[i + W] + 1); if (x + 1 < W) v = Math.min(v, D[i + W + 1] + R2); if (x > 0) v = Math.min(v, D[i + W - 1] + R2); } D[i] = v; }
  return D;
}

// A pocket of the picture reaching into the squeeze, too narrow for a disc r across (fine px), is taken into it:
// the edges in it are read no clearer than in the squeeze, and would come in from the wrong side.
function fillPockets(Z, W, H, r) {
  const N = W * H, Dz = chamfer(Z, W, H), deep = new Uint8Array(N);
  for (let i = 0; i < N; i++) deep[i] = Dz[i] > r ? 1 : 0;
  const Dd = chamfer(deep, W, H);
  for (let i = 0; i < N; i++) if (!Z[i] && Dd[i] > r) Z[i] = 1;
}

// Pixels further than SQ_EDGE px (chamfer distance) from any clear pixel: one of a color of the picture beside
// another of the same color.
export function squeezePixels(pm, cols, w, h, merge) {
  const N = w * h, lab = new Int32Array(N).fill(-1), clear = new Uint8Array(N);
  for (let i = 0; i < N; i++) for (let k = 0; k < cols.length; k++) { const c = cols[k]; if (Math.hypot(pm[4 * i] - c[0], pm[4 * i + 1] - c[1], pm[4 * i + 2] - c[2], pm[4 * i + 3] - c[3]) <= merge) { lab[i] = k; break; } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, k = lab[i];
    if (k >= 0 && ((x > 0 && lab[i - 1] === k) || (x + 1 < w && lab[i + 1] === k) || (y > 0 && lab[i - w] === k) || (y + 1 < h && lab[i + w] === k))) clear[i] = 1; }
  const D = chamfer(clear, w, h), z = new Uint8Array(N); for (let i = 0; i < N; i++) z[i] = D[i] > SQ_EDGE ? 1 : 0;
  return z;
}

function mendOne(C, W, H, UP, px, ZF, planarMap, sameColor, turn) {
  // a crop of the fine map around the squeeze, with room for the edges coming in
  let x0 = W, y0 = H, x1 = -1, y1 = -1; for (const p of px) { const x = p % W, y = (p - x) / W; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const M = (SQ_BACK + 3) * UP; x0 = Math.max(0, Math.floor((x0 - M) / UP) * UP); y0 = Math.max(0, Math.floor((y0 - M) / UP) * UP); x1 = Math.min(W - 1, x1 + M); y1 = Math.min(H - 1, y1 + M);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1, F0x = x0, F0y = y0;
  const sub = new Int32Array(cw * ch), Z = new Uint8Array(cw * ch), mine = new Set(px);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const q = (y + F0y) * W + x + F0x; sub[y * cw + x] = C[q]; Z[y * cw + x] = mine.has(q) ? 1 : 0; }
  const colAt = (x, y) => { const fx = Math.floor(x * UP), fy = Math.floor(y * UP); return fx < 0 || fy < 0 || fx >= cw || fy >= ch ? -1 : sub[fy * cw + fx]; };
  // a point of an edge (a corner of the fine pixels) is in the squeeze if a pixel round it is
  const zAt = (fx, fy) => fx >= 0 && fy >= 0 && fx < cw && fy < ch && Z[fy * cw + fx] === 1;
  const inZ = (x, y) => { const fx = Math.round(x * UP), fy = Math.round(y * UP); return zAt(fx, fy) || zAt(fx - 1, fy) || zAt(fx, fy - 1) || zAt(fx - 1, fy - 1); };
  // the edges of the fine map in the crop (crop source px), and where each comes in
  const DZ = chamfer(Z, cw, ch), depth = (x, y) => { const fx = Math.min(cw - 1, Math.max(0, Math.floor(x * UP))), fy = Math.min(ch - 1, Math.max(0, Math.floor(y * UP))); return DZ[fy * cw + fx] / UP; };
  const { R } = sameColor(sub, cw, ch), G = planarMap(R, cw, ch), ins = [];
  const comeIn = (pts) => {
    for (let k = 1; k < pts.length; k++) {
      if (inZ(pts[k][0], pts[k][1]) && !inZ(pts[k - 1][0], pts[k - 1][1])) {
        // read back from the last point outside, as long as the edge stays outside
        let j = k - 1, L = 0; while (j > 0 && !inZ(pts[j - 1][0], pts[j - 1][1]) && L < SQ_BACK) { L += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]); j--; }
        if (L < SQ_BACK / 2) continue;
        // it must get clear of the squeeze (further from it than SQ_EDGE) before it ends or goes back in
        let clear = false; for (let i = k - 1; i >= 0 && !inZ(pts[i][0], pts[i][1]); i--) if (depth(pts[i][0], pts[i][1]) > SQ_EDGE) { clear = true; break; }
        if (!clear) continue;
        const P = pts[k - 1], B = pts[j], dx = P[0] - B[0], dy = P[1] - B[1], l = Math.hypot(dx, dy) || 1, t = [dx / l, dy / l], n = [-t[1], t[0]];
        const a = colAt(P[0] + n[0] * SQ_SIDE, P[1] + n[1] * SQ_SIDE), b = colAt(P[0] - n[0] * SQ_SIDE, P[1] - n[1] * SQ_SIDE);
        if (a < 0 || b < 0 || a === b) continue;
        ins.push({ p: P, t, a, b });
      }
    }
  };
  for (const e of G.edges) { comeIn(e.pts); comeIn(e.pts.slice().reverse()); }
  const res = { px: px.length / (UP * UP), pairs: 0, mended: false, coming: ins.length };
  if (ins.length < 2) return res;
  // their order round the squeeze: by the nearest point of its outline
  const { contours } = findContours(Z, cw, ch, 'external'); let ring = null;
  for (const c of contours) if (!ring || c.length > ring.length) ring = c;
  if (!ring) return res;
  const nR = ring.length / 2;
  for (const e of ins) { let best = 0, bd = Infinity; const fx = e.p[0] * UP, fy = e.p[1] * UP;
    for (let i = 0; i < nR; i++) { const g = (ring[2 * i] + 0.5 - fx) ** 2 + (ring[2 * i + 1] + 0.5 - fy) ** 2; if (g < bd) { bd = g; best = i; } } e.o = best; }
  ins.sort((p, q) => p.o - q.o);
  // the pairing: brackets nesting round the squeeze, least turning
  const n = ins.length, TURN = turn * Math.PI / 180, SKIP = 2 * TURN * TURN;
  const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
  const cost = (e, f) => {
    if (e.a !== f.b || e.b !== f.a) return Infinity;
    const vx = f.p[0] - e.p[0], vy = f.p[1] - e.p[1], l = Math.hypot(vx, vy); if (l < 1e-9) return Infinity;
    const v = [vx / l, vy / l], a1 = ang(e.t, v), a2 = ang([-f.t[0], -f.t[1]], v);
    return a1 > TURN || a2 > TURN ? Infinity : a1 * a1 + a2 * a2;
  };
  const best = Array.from({ length: n + 1 }, () => new Float64Array(n + 1)), how = Array.from({ length: n + 1 }, () => new Int32Array(n + 1));
  // best[i][j]: the least cost for ins[i .. j-1]
  for (let len = 1; len <= n; len++) for (let i = 0; i + len <= n; i++) { const j = i + len;
    let b = best[i + 1][j] + SKIP, hw = -1;
    for (let k = i + 1; k < j; k++) { const c = cost(ins[i], ins[k]); if (c === Infinity) continue; const v = c + best[i + 1][k] + best[k + 1][j]; if (v < b) { b = v; hw = k; } }
    best[i][j] = b; how[i][j] = hw; }
  const pairs = [], unpaired = [], pairIdx = [];
  const take = (i, j) => { if (i >= j) return; const k = how[i][j]; if (k < 0) { unpaired.push(i); take(i + 1, j); return; } pairs.push([ins[i], ins[k]]); pairIdx.push([i, k]); take(i + 1, k); take(k + 1, j); };
  take(0, n);
  res.pairs = pairs.length; res.unpaired = unpaired.length;
  if (unpaired.length || !pairs.length) { if (fan(C, W, H, UP, ins, Z, cw, ch, F0x, F0y)) { res.fan = res.mended = true; } return res; }
  // Where the fine map already reads it so, the picture was read clearly enough there and is kept: the band pieces
  // outside the squeeze (one color, 4-connected), joined as the pairs say, are joined the same way by the fine map's
  // regions, no more and no less.
  { const pcs = new Int32Array(cw * ch).fill(-1); let np = 0;
    for (let s0 = 0; s0 < cw * ch; s0++) { if (Z[s0] || pcs[s0] >= 0) continue; const c = sub[s0], q = [s0]; pcs[s0] = np;
      for (let h = 0; h < q.length; h++) { const i = q[h], x = i % cw, y = (i - x) / cw;
        for (const j of [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1]) if (j >= 0 && !Z[j] && pcs[j] < 0 && sub[j] === c) { pcs[j] = np; q.push(j); } }
      np++; }
    const at = (A, x, y) => { const fx = Math.floor(x * UP), fy = Math.floor(y * UP); return fx < 0 || fy < 0 || fx >= cw || fy >= ch ? -1 : A[fy * cw + fx]; };
    const side = (e, sg) => { const n = [-e.t[1], e.t[0]], o = 0.5 / UP, x = e.p[0] + sg * n[0] * o, y = e.p[1] + sg * n[1] * o; return [at(pcs, x, y), at(R, x, y)]; };
    const pts = []; for (const e of ins) { e.sa = side(e, 1); e.sb = side(e, -1); pts.push(e.sa, e.sb); }
    if (pts.every(([p]) => p >= 0)) {
      const up = Array.from({ length: np }, (_, i) => i), fd = i => up[i] === i ? i : (up[i] = fd(up[i]));
      for (const [i, k] of pairIdx) { up[fd(ins[i].sa[0])] = fd(ins[k].sb[0]); up[fd(ins[i].sb[0])] = fd(ins[k].sa[0]); }
      let same = true; for (let u = 0; u < pts.length && same; u++) for (let v = u + 1; v < pts.length; v++) if ((fd(pts[u][0]) === fd(pts[v][0])) !== (pts[u][1] === pts[v][1])) { same = false; break; }
      if (same) { res.read = true; return res; } } }
  // the curves, all at once: the faces between them (each a band of one color) numbered in order, and the curves
  // drawn as the level lines of the smooth (harmonic) field that takes each face's number where it meets the squeeze.
  // Level lines of such a field never cross, and the line k + 1/2 runs between the two ends of the k-th pair.
  const nA = n, par = Array.from({ length: nA }, (_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
  for (const [i, k] of pairIdx) { par[find((i - 1 + nA) % nA)] = find(k); par[find(i)] = find(k - 1); }
  const face = Array.from({ length: nA }, (_, j) => find(j)), adj = new Map();
  for (const [i] of pairIdx) { const f = face[i], g = face[(i - 1 + nA) % nA]; if (!adj.has(f)) adj.set(f, []); if (!adj.has(g)) adj.set(g, []); adj.get(f).push(g); adj.get(g).push(f); }
  // The faces make a tree (each pair parts two of them). Its longest row (the stripes) is drawn as one field; a face
  // off the row (beside an edge that dips into the squeeze and back out, or a band that ends in it) is drawn as the
  // part of the squeeze nearer, in the same smooth sense, to its own arcs than to the rest (its harmonic measure
  // over a half), over the row.
  const far = f0 => { const d = new Map([[f0, 0]]), prev = new Map(), q = [f0]; let last = f0;
    for (let h = 0; h < q.length; h++) { const f = q[h]; last = f; for (const g of adj.get(f)) if (!d.has(g)) { d.set(g, d.get(f) + 1); prev.set(g, f); q.push(g); } }
    return { last, prev, n: d.size }; };
  const f0 = adj.keys().next().value, A = far(f0).last, Bf = far(A); if (Bf.n !== adj.size) return res;
  const path = []; for (let f = Bf.last; f !== undefined; f = Bf.prev.get(f)) path.push(f);
  const level = new Map(path.map((f, k) => [f, k])), up = new Map(), branches = [];
  for (const q = [...path]; q.length;) { const f = q.shift(); for (const g of adj.get(f)) if (!level.has(g)) { level.set(g, level.get(f)); up.set(g, f); branches.push(g); q.push(g); } }
  const under = (f, g) => { for (let x = f; x !== undefined; x = up.get(x)) if (x === g) return true; return false; };
  // the outside pixels beside the squeeze, each with the arc of its outline it is beside; enclosed ones join it
  const outside = new Uint8Array(cw * ch), st = [];
  for (let x = 0; x < cw; x++) for (const y of [0, ch - 1]) if (!Z[y * cw + x] && !outside[y * cw + x]) { outside[y * cw + x] = 1; st.push(y * cw + x); }
  for (let y = 0; y < ch; y++) for (const x of [0, cw - 1]) if (!Z[y * cw + x] && !outside[y * cw + x]) { outside[y * cw + x] = 1; st.push(y * cw + x); }
  while (st.length) { const i = st.pop(), x = i % cw, y = (i - x) / cw;
    for (const j of [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1]) if (j >= 0 && !Z[j] && !outside[j]) { outside[j] = 1; st.push(j); } }
  const Zm = new Uint8Array(cw * ch); for (let i = 0; i < cw * ch; i++) Zm[i] = outside[i] ? 0 : 1;
  // each pixel beside the squeeze takes the face of the arc of the outline it is beside; one whose face is not its
  // color (beside where an edge comes in, the nearest arc can be the next one) takes the face most pixels of its band
  // piece outside (one color, 4-connected) that are its color are on
  const arcOf = c => { let j = nA - 1; for (let q = 0; q < nA; q++) if (ins[q].o <= c) j = q; return ins[0].o > c ? nA - 1 : j; };
  const pc = new Int32Array(cw * ch).fill(-1); let npc = 0;
  for (let s0 = 0; s0 < cw * ch; s0++) { if (Zm[s0] || pc[s0] >= 0) continue; const c = sub[s0], q = [s0]; pc[s0] = npc;
    for (let h = 0; h < q.length; h++) { const i = q[h], x = i % cw, y = (i - x) / cw;
      for (const j of [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1]) if (j >= 0 && !Zm[j] && pc[j] < 0 && sub[j] === c) { pc[j] = npc; q.push(j); } }
    npc++; }
  const rim = [], rf = new Map(), votes = new Map(), vote = (m, k) => m.set(k, (m.get(k) || 0) + 1), top = m => { let b, bc = 0; for (const [k, c] of m) if (c > bc) { bc = c; b = k; } return b; };
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const i = y * cw + x; if (Zm[i]) continue;
    if (!((x > 0 && Zm[i - 1]) || (x + 1 < cw && Zm[i + 1]) || (y > 0 && Zm[i - cw]) || (y + 1 < ch && Zm[i + cw]))) continue;
    let best = 0, bd = Infinity; for (let q = 0; q < nR; q++) { const g = (ring[2 * q] - x) ** 2 + (ring[2 * q + 1] - y) ** 2; if (g < bd) { bd = g; best = q; } }
    const f = face[arcOf(best)]; rf.set(i, f); rim.push(i); if (!votes.has(f)) votes.set(f, new Map()); vote(votes.get(f), sub[i]); }
  // a face with no pixels beside the squeeze (two edges coming in at one place) has the other color of a pair beside it
  const fcol = new Map(); for (const f of adj.keys()) if (votes.has(f)) fcol.set(f, top(votes.get(f)));
  for (let more = true; more;) { more = false;
    for (const [i] of pairIdx) { const f = face[i], g = face[(i - 1 + nA) % nA], two = [ins[i].a, ins[i].b];
      if (fcol.has(f) && !fcol.has(g)) { fcol.set(g, two[0] === fcol.get(f) ? two[1] : two[0]); more = true; }
      if (fcol.has(g) && !fcol.has(f)) { fcol.set(f, two[0] === fcol.get(g) ? two[1] : two[0]); more = true; } } }
  for (const f of adj.keys()) if (!fcol.has(f)) return res;
  const pv = new Map(); for (const i of rim) if (fcol.get(rf.get(i)) === sub[i]) { if (!pv.has(pc[i])) pv.set(pc[i], new Map()); vote(pv.get(pc[i]), rf.get(i)); }
  for (const i of rim) if (fcol.get(rf.get(i)) !== sub[i] && pv.has(pc[i])) rf.set(i, top(pv.get(pc[i])));
  // a harmonic field over the squeeze taking the value B on the pixels beside it, by over-relaxation from the nearest
  const cells = []; for (let i = 0; i < cw * ch; i++) if (Zm[i]) cells.push(i);
  const nb = cells.map(i => { const x = i % cw, y = (i - x) / cw; return [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1].filter(j => j >= 0 && (Zm[j] || rf.has(j))); });
  const solve = B => {
    const U = new Float32Array(cw * ch), got = new Uint8Array(cw * ch), q = [];
    for (const i of rim) { U[i] = B(rf.get(i)); got[i] = 1; q.push(i); }
    for (let h = 0; h < q.length; h++) { const i = q[h], x = i % cw, y = (i - x) / cw;
      for (const j of [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1]) if (j >= 0 && Zm[j] && !got[j]) { got[j] = 1; U[j] = U[i]; q.push(j); } }
    for (let it = 0; it < 4000; it++) { let d = 0;
      for (let c = 0; c < cells.length; c++) { const i = cells[c], N = nb[c]; if (!N.length) continue; let s = 0; for (const j of N) s += U[j];
        const nv = U[i] + 1.9 * (s / N.length - U[i]); if (Math.abs(nv - U[i]) > d) d = Math.abs(nv - U[i]); U[i] = nv; }
      if (d < 1e-3) break; }
    return U; };
  const U = solve(f => level.get(f)), own = new Map();
  for (const i of cells) own.set(i, path[Math.max(0, Math.min(path.length - 1, Math.round(U[i])))]);
  for (const g of branches) { const h = solve(f => under(f, g) ? 1 : 0); for (const i of cells) if (h[i] > 0.5) own.set(i, g); }
  for (const i of cells) { const x = i % cw, y = (i - x) / cw; C[(y + F0y) * W + x + F0x] = fcol.get(own.get(i)); }
  res.mended = true;
  return res;
}

// A fan: bands that all narrow into one point (spokes meeting in the middle, straight or twisting round it the same
// way). Their edges, carried on from where they come in, all run into that point: the point P and the angle beta
// (between each edge's way in and its way to P, the same for every edge: straight spokes 0, a spiral's the angle it
// winds at) are the ones that bring the edges' lines nearest to one point (least squares, beta tried a degree at a
// time). If they all pass close to it (on average within a fifth of how far they come in from), P is ahead of each
// and inside the squeeze, and the colors round it go in order (the color after one edge is the color before the
// next), the squeeze is drawn as the fan: each fine pixel takes the color of the band whose edges are either side of
// it, going round P, the edges carried on in to P turning as they come in (by as much a pixel of the way in, their
// middle one), so that, as a curve ending in a point does, each comes into P headed straight at it. Each band so ends
// in a point, and the points meet at P.
function fan(C, W, H, UP, ins, Z, cw, ch, F0x, F0y) {
  const n = ins.length; if (n < 3) return false;
  const pts = ins.map(e => [e.p[0] * UP, e.p[1] * UP]);
  let best = null;
  for (let deg = -80; deg <= 80; deg++) {
    const b = deg * Math.PI / 180, cb = Math.cos(b), sb = Math.sin(b);
    let a11 = 0, a12 = 0, a22 = 0, r1 = 0, r2 = 0; const ds = [];
    for (let i = 0; i < n; i++) { const t = ins[i].t, d = [t[0] * cb - t[1] * sb, t[0] * sb + t[1] * cb]; ds.push(d);
      const m11 = 1 - d[0] * d[0], m12 = -d[0] * d[1], m22 = 1 - d[1] * d[1], [x, y] = pts[i];
      a11 += m11; a12 += m12; a22 += m22; r1 += m11 * x + m12 * y; r2 += m12 * x + m22 * y; }
    const det = a11 * a22 - a12 * a12; if (Math.abs(det) < 1e-9) continue;
    const P = [(a22 * r1 - a12 * r2) / det, (a11 * r2 - a12 * r1) / det];
    let e2 = 0, far = 0, ahead = true;
    for (let i = 0; i < n; i++) { const vx = P[0] - pts[i][0], vy = P[1] - pts[i][1], along = vx * ds[i][0] + vy * ds[i][1];
      if (along <= 0) ahead = false; e2 += vx * vx + vy * vy - along * along; far += Math.hypot(vx, vy); }
    const rms = Math.sqrt(e2 / n), mean = far / n;
    if (ahead && (!best || rms / mean < best.q)) best = { q: rms / mean, P, mean };
  }
  if (!best || best.q > 0.2) return false;
  const [px, py] = best.P, pi = Math.round(py) * cw + Math.round(px);
  if (px < 0 || py < 0 || px >= cw || py >= ch || !Z[pi]) return false;
  // each edge: its angle round P, how fast it turns round P on the way in (dtheta/dr), and which of its colors is on
  // the side going round
  const es = ins.map((e, i) => { const rx = pts[i][0] - px, ry = pts[i][1] - py, r = Math.hypot(rx, ry), ur = [rx / r, ry / r], ut = [-ur[1], ur[0]];
    const dr = e.t[0] * ur[0] + e.t[1] * ur[1], dt = e.t[0] * ut[0] + e.t[1] * ut[1], nrm = [-e.t[1], e.t[0]], s = nrm[0] * ut[0] + nrm[1] * ut[1];
    return { th: Math.atan2(ry, rx), r, a: dt / dr / r, after: s > 0 ? e.a : e.b, before: s > 0 ? e.b : e.a }; });
  const a = es.map(e => e.a).sort((u, v) => u - v)[n >> 1], TAU = 2 * Math.PI, wrap = v => ((v % TAU) + TAU) % TAU;
  for (const e of es) e.phi = wrap(e.th - a * e.r);
  es.sort((u, v) => u.phi - v.phi);
  for (let i = 0; i < n; i++) if (es[i].after !== es[(i + 1) % n].before) return false;
  // the squeeze and what it encloses
  const outside = new Uint8Array(cw * ch), st = [];
  for (let x = 0; x < cw; x++) for (const y of [0, ch - 1]) { const i = y * cw + x; if (!Z[i] && !outside[i]) { outside[i] = 1; st.push(i); } }
  for (let y = 0; y < ch; y++) for (const x of [0, cw - 1]) { const i = y * cw + x; if (!Z[i] && !outside[i]) { outside[i] = 1; st.push(i); } }
  while (st.length) { const i = st.pop(), x = i % cw, y = (i - x) / cw;
    for (const j of [x > 0 ? i - 1 : -1, x + 1 < cw ? i + 1 : -1, y > 0 ? i - cw : -1, y + 1 < ch ? i + cw : -1]) if (j >= 0 && !Z[j] && !outside[j]) { outside[j] = 1; st.push(j); } }
  for (let i = 0; i < cw * ch; i++) { if (outside[i]) continue; const x = i % cw, y = (i - x) / cw, rx = x + 0.5 - px, ry = y + 0.5 - py;
    const phi = wrap(Math.atan2(ry, rx) - a * Math.hypot(rx, ry));
    let k = n - 1; for (let j = 0; j < n; j++) if (es[j].phi <= phi) k = j;
    C[(y + F0y) * W + x + F0x] = es[k].after; }
  return true;
}
