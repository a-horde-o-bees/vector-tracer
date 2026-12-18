// Corners and sharp tips. Where two edges of a shape close to a point, the strip between them gets too thin for the
// map before they meet: the traced line leaves both edges a little early and rounds across, a fraction of a pixel
// at a right angle, four pixels at the tip of a thin spike. The edges themselves are well known from further out,
// where the strip between them is wide enough to hold a flat pixel. Each is read there, close in (crossings.js
// nearFit: 12 px, as a straight line or a quadratic, and no further than the next bend), and carried on, and where
// the two meet is the corner. The dots the line cut the corner with are replaced by the two edges up to that point,
// and the line is divided there: the corner becomes a meeting point of its two parts, each fitted on its own with
// its end on the corner, so nothing downstream has to find the corner again in the dots.
//
// A corner that was drawn rounded is left alone, as dots for the fitter to round. Its dots pass well inside where
// its edges would meet (a 10 px rounding at a right angle, 4 px inside), further than a rounding of 2 px would,
// which is as far as the map cuts a corner on its own. At a thin tip the dots cannot say: the map stops where the
// tip is about two pixels wide, rounded or not. There the tip's color is counted in the pixels instead (tipArea): a
// tip drawn to its point holds all the color its two edges enclose, a rounded one is short of it by what the
// rounding cut off.
import { outward, cleanFrom, nearFit } from './crossings.js';

export const TURN_SPAN = 3;       // a line's turn at a dot is measured between the chords this far (px) either way
export const TURN_MIN = 30;       // dots where it turns by at least this (degrees) are looked at
export const CORNER_MIN = 30;     // ... and are corners when the edges carried on meet at this or more
export const WEDGE_PX = 2, WEDGE_MAX = 10;   // an edge's dots are clean from where the other edge is this far off (that far out at most)
export const CAP_PX = 5;          // two bends no further apart than this (px along the line) may be the ends of one tip's flat cap
export const ROUND_PX = 2;        // a corner whose dots pass no further inside it than a rounding of this radius would is drawn sharp,
export const BLUR_CUT = 0.25, READ_PX = 0.5;   // ... and no further than the blend cuts a sharp corner (where it is 2 BLUR_CUT = half a px wide) by more than READ_PX
export const TIP_DEG = 60;        // a corner sharper than this is a tip, read from the pixels (tipRead):
export const TIP_ROUND = 1.2;     // ... drawn to its point when it is short of no more than a rounding of this radius (px) would cut off
export const TIP_W = 3, TIP_RUN = 4, TIP_FIT = 0.12;   // the fall is read where the tip is 1 to TIP_W px wide: TIP_RUN stations at least, within TIP_FIT px (rms) of a straight fall
export const TIP_TAIL = 0.05, TIP_BLUR = 1;   // a cusp's point: TIP_BLUR px short of where all but TIP_TAIL of its last color has been met
export const TIP_HALF = 3.5, TIP_BACK = 6, TIP_PAST = 3;   // px read across the axis either way, back from the tip's base and past its point (the blur)
export const TIP_COLOR = 40, TIP_OFF = 12;   // the two colors are found within TIP_COLOR of a region's; no pixel of the tip is further than TIP_OFF from a mix of them
export const TIP_JOIN = 0.75, TIP_EXT = 2;   // the edges as read (carried back TIP_EXT px if need be) start within TIP_JOIN px of the traced line, or the tip is left as traced
const STEP_S = 0.5, SUB = 4;
export const LEAVE = [48, 24, 12, 6], LEAVE_SKIP = 1, LEAVE_RMS = 0.08, LEAVE_MAX = 0.2, LEAVE_PIN = 1.15, LEAVE_DOTS = [0.13, 0.3];   // the way an edge leaves a corner: read over the longest of these (px) it keeps to a curve through the corner
const FAR_PX = 0.5;                // a side that ends at the next bend is read to this much short of where any other line's far end is left out
const DEG = Math.PI / 180, STEP = 0.1;

// edges: [{ id, a, b (-1 for a closed loop), pts (Float64Array, x y interleaved), left, right, len }]; vertices:
// [[x, y]]; members: per vertex, where the meeting points merged into it lay; colors(region): its premultiplied
// RGBA; img: { rgba, w, h, x0, y0 } (the image, and the crop the edges' coordinates are in). Each edge with corners
// is divided at them: it keeps its first part (and its id), the other parts are added as new edges, the corners as
// new vertices. An edge's end at a corner carries the direction it leaves the corner in (da at a, db at b; unit). Returns { corners: [vertex], moved: Map(edge index -> index of the edge that now holds its b end) }.
export function sharpenCorners(edges, vertices, members, colors, img) {
  const count = edges.length, corners = [], moved = new Map(); let nextId = edges.reduce((m, e) => Math.max(m, e.id), -1) + 1;
  const flat = q => { const o = new Float64Array(2 * q.length); q.forEach((p, i) => { o[2 * i] = p[0]; o[2 * i + 1] = p[1]; }); return o; };
  const elen = q => { let l = 0; for (let i = 1; i < q.length; i++) l += Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]); return l; };
  for (let k = 0; k < count; k++) {
    const e = edges[k]; if (e.left < 0 || e.right < 0) continue;
    const r = sharpen(e, colors, img); if (!r) continue;
    const P = r.pts, at = r.at, ring = e.a < 0, vs = at.map(i => { vertices.push(P[i].slice()); members.push([P[i].slice()]); return vertices.length - 1; }), parts = [];
    corners.push(...vs);
    if (ring) at.forEach((i0, q) => { const i1 = at[(q + 1) % at.length], seg = [];
      for (let j = i0; ; j = (j + 1) % P.length) { seg.push(P[j]); if (j === i1 && seg.length > 1) break; }
      parts.push({ a: vs[q], b: vs[(q + 1) % at.length], pts: seg, da: r.dirs[q][1], db: r.dirs[(q + 1) % at.length][0] }); });
    else { const cut = [0, ...at, P.length - 1], ends = [e.a, ...vs, e.b];
      for (let q = 0; q + 1 < cut.length; q++) parts.push({ a: ends[q], b: ends[q + 1], pts: P.slice(cut[q], cut[q + 1] + 1), da: q ? r.dirs[q - 1][1] : null, db: q < at.length ? r.dirs[q][0] : null }); }
    parts.forEach((g, q) => { const o = q ? { id: nextId++, left: e.left, right: e.right } : e; o.a = g.a; o.b = g.b; o.pts = flat(g.pts); o.len = elen(g.pts); if (g.da) o.da = g.da; if (g.db) o.db = g.db; if (q) edges.push(o); });
    if (!ring) moved.set(k, edges.length - 1);
  }
  return { corners, moved };
}

// A tip read from the pixels. O: a point inside the shape on the tip's axis, a (unit): along the axis toward the
// point, len: how far to read. cA, cB: the colors of the regions either side of the line (premultiplied RGBA); img:
// { rgba, w, h, x0, y0 }. Each pixel near the tip is a mix of the tip's color and the one around it, and how much of
// the tip's it holds is read from its color. Across the axis, the amount met is the tip's width there and where it
// lies its middle: right though no one pixel is, as in strip.js. Along the axis the width falls to nothing at the
// point. Where the tip is too thin to fill a pixel that fall is blurred, so the point is where the straight fall of
// the widths before that (TIP_W px down to 1) reaches zero. A tip drawn rounded stops short of that point, and the
// width it is short of adds up to what the rounding cut off (`missing`).
// Returns { apex: [x, y], half (half the tip's angle, radians), missing (px^2), left, right: [[x, y], ...] (its two
// edges as read, from TIP_W px wide to 1 px wide; left is to the left looking along a), dl, dr (unit: the way each
// edge leaves the point) }, or null where it cannot be read: other colors in the way, or no straight fall; or
// { far } where the point lies past len (far: how far to read to find it).
export function tipRead(O, a, len, cA, cB, img, base = null) {
  const { rgba, w: IW, h: IH, x0, y0 } = img, nx = a[1], ny = -a[0], memo = new Map();
  const pix = (x, y) => { if (x < 0 || y < 0 || x >= IW || y >= IH) return null; const q = 4 * (y * IW + x), al = rgba[q + 3]; return [rgba[q] * al / 255, rgba[q + 1] * al / 255, rgba[q + 2] * al / 255, al]; };
  const far = (c, e) => Math.hypot(c[0] - e[0], c[1] - e[1], c[2] - e[2], c[3] - e[3]);
  // the two colors as they are right here (a region's own is the average of all of it, and of what merged into
  // it): the tip's from inside it, the other from past its point, each the nearest of the pixels around to one of
  // the two region colors
  const local = (x, y) => { let best = null; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const c = pix(Math.floor(x + x0) + i, Math.floor(y + y0) + j); if (!c) continue; for (const [k, e] of [[0, cA], [1, cB]]) { const g = far(c, e); if (!best || g < best.g) best = { g, k, c }; } } return best; };
  const cIn = local(O[0], O[1]); let cOut = local(O[0] + a[0] * len, O[1] + a[1] * len);
  // (or, where what lies that far on is neither color, from beside the tip's base)
  if (base && cIn && (!cOut || cOut.k === cIn.k || cOut.g > TIP_COLOR)) for (const sg of [-1, 1]) { const c = local(base[0] + nx * sg * TIP_HALF, base[1] + ny * sg * TIP_HALF); if (c && c.k !== cIn.k && (!cOut || cOut.k === cIn.k || c.g < cOut.g)) cOut = c; }
  if (!cIn || !cOut || cIn.k === cOut.k || cIn.g > TIP_COLOR || cOut.g > TIP_COLOR) return null;
  const d = [0, 1, 2, 3].map(i => cIn.c[i] - cOut.c[i]), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] + d[3] * d[3]; if (dd < 1) return null;
  const frac = (px, py) => {   // how much of the tip's color the pixel holds, and how far it is from any mix of the two
    px = Math.max(0, Math.min(IW - 1, px)); py = Math.max(0, Math.min(IH - 1, py)); const k = py * IW + px; let f = memo.get(k);
    if (!f) { const c = pix(px, py), v = [0, 1, 2, 3].map(i => c[i] - cOut.c[i]), t = Math.max(0, Math.min(1, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2] + v[3] * d[3]) / dd));
      f = [t, Math.hypot(v[0] - t * d[0], v[1] - t * d[1], v[2] - t * d[2], v[3] - t * d[3])]; memo.set(k, f); }
    return f; };
  const at = (x, y) => {   // between pixel centres
    const fx = x + x0 - 0.5, fy = y + y0 - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy, p = frac(ix, iy), q = frac(ix + 1, iy), r = frac(ix, iy + 1), g = frac(ix + 1, iy + 1);
    return [(p[0] * (1 - u) + q[0] * u) * (1 - v) + (r[0] * (1 - u) + g[0] * u) * v, Math.max(p[1], q[1], r[1], g[1])]; };
  // the tip's color in each STEP_S of the axis, summed over the area either side of it
  const nS = Math.floor(len / STEP_S), S = []; for (let i = 0; i < nS; i++) S.push({ s: (i + 0.5) * STEP_S, w: 0, c: 0, off: 0 });
  const G = 1 / SUB, nT = Math.round(2 * TIP_HALF / G), nU = Math.round(STEP_S / G);
  for (let k = 0; k < nS; k++) for (let j = 0; j < nU; j++) for (let i = 0; i < nT; i++) { const u = k * STEP_S + (j + 0.5) * G, t = -TIP_HALF + (i + 0.5) * G, f = at(O[0] + a[0] * u + nx * t, O[1] + a[1] * u + ny * t);
    if (f[0] <= 0) continue; const g = f[0] * G * G / STEP_S; S[k].w += g; S[k].c += g * t; if (f[0] > 0.05 && f[1] > S[k].off) S[k].off = f[1]; }
  for (const q of S) q.c = q.w > 1e-6 ? q.c / q.w : 0;
  // from the point back: the stations under 1 px wide, then those the straight fall is read from
  let i1 = S.length; while (i1 > 0 && S[i1 - 1].w < 1) i1--;
  if (i1 === S.length) return { far: 2 * len };   // still a pixel wide at the far end: the point lies further on
  let i0 = i1; while (i0 > 0 && S[i0 - 1].w <= TIP_W && S[i0 - 1].w >= S[i0].w - 0.05) i0--;
  if (i1 === S.length || i1 - i0 < TIP_RUN) return null;
  for (let i = i0; i < S.length; i++) if (S[i].off > TIP_OFF) return null;
  const line = key => { let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0; for (let i = i0; i < i1; i++) { const x = S[i].s, y = S[i][key]; n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const q = (n * sxy - sx * sy) / (n * sxx - sx * sx), p = (sy - q * sx) / n; let ss = 0; for (let i = i0; i < i1; i++) ss += (S[i][key] - p - q * S[i].s) ** 2; return { p, q, rms: Math.sqrt(ss / n) }; };
  let W = line('w'); while (W.rms > TIP_FIT && i1 - i0 > TIP_RUN) { i0++; W = line('w'); }
  if (W.rms > TIP_FIT || W.q >= -0.02) return null;
  const sFall = -W.p / W.q, s1 = S[i1].s - STEP_S / 2; if (sFall > len) return { far: sFall + TIP_PAST };
  if (sFall < s1) return null;
  let seen = 0; for (let i = i1; i < S.length; i++) seen += S[i].w * STEP_S;
  const wAt = s => W.p + W.q * s, missing = (sFall - s1) * wAt(s1) / 2 - seen;
  // edges that curve toward each other close later than their straight fall says (a cusp): the point is no nearer
  // than TIP_BLUR short of where all but TIP_TAIL of the color past the 1 px station has been met (the blur carries
  // a straight tip's color that far past its point, so there this changes nothing)
  let sTail = s1, acc = 0; for (let i = i1; i < S.length && acc < (1 - TIP_TAIL) * seen; i++) { acc += S[i].w * STEP_S; sTail = S[i].s + STEP_S / 2; }
  // (and where the color is still met in the last TIP_PAST px read, the reading ended before the point did)
  let end = 0; for (let i = Math.max(i1, S.length - Math.round(TIP_PAST / STEP_S)); i < S.length; i++) end += S[i].w * STEP_S;
  if (end > TIP_TAIL * seen) return { far: len + TIP_PAST };
  const C = line('c'), s0 = Math.max(sFall, sTail - TIP_BLUR), c0 = C.p + C.q * s0; if (s0 > len) return { far: s0 + TIP_PAST };
  const pt = (s, t) => [O[0] + a[0] * s + nx * t, O[1] + a[1] * s + ny * t], left = [], right = [], apex = pt(s0, c0);
  for (let i = i0; i < i1; i++) { left.push(pt(S[i].s, S[i].c + S[i].w / 2)); right.push(pt(S[i].s, S[i].c - S[i].w / 2)); }
  const dir = k => { const x = -(a[0] + nx * k), y = -(a[1] + ny * k), l = Math.hypot(x, y); return [x / l, y / l]; };
  // the same two edges carried back along their straight fall, for a traced line that leaves them earlier
  const back = k => { const o = []; for (let j = Math.round(TIP_EXT / STEP_S); j >= 1; j--) { const s = S[i0].s - j * STEP_S; if (s >= 0) o.push(pt(s, C.p + C.q * s + k * wAt(s) / 2)); } return o; };
  return { apex, half: Math.atan(-W.q / 2), missing, left, right, backL: back(1), backR: back(-1), dl: dir(C.q + W.q / 2), dr: dir(C.q - W.q / 2) };
}

// The way an edge leaves a corner at X: pts are its points going away from the corner. A quadratic is fitted to
// them (x and y against the distance along) over the longest of LEAVE px it keeps to within LEAVE_RMS (LEAVE_MAX at
// worst), and its direction at the corner is the answer (unit); null if none does. The quadratic is made to pass
// through the corner itself where that costs it nothing (within LEAVE_PIN of the free one's rms): the corner then
// steadies the direction. Where it does cost, the corner is a little off the edge's own curve, and holding the
// curve to it would tilt it.
export function leaveDir(X, pts, skip = LEAVE_SKIP, rms = LEAVE_RMS, max = LEAVE_MAX) {
  const U = []; let u = 0, prev = X;
  for (const q of pts) { u += Math.hypot(q[0] - prev[0], q[1] - prev[1]); prev = q; if (u > LEAVE[0]) break; if (u >= skip) U.push([u, q[0] - X[0], q[1] - X[1]]); }
  const solve3 = (A, r) => { const M = A.map((row, i) => [...row, r[i]]);
    for (let c = 0; c < 3; c++) { let p = c; for (let i = c + 1; i < 3; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i; [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let i = 0; i < 3; i++) if (i !== c) { const f = M[i][c] / M[c][c]; for (let k = c; k < 4; k++) M[i][k] -= f * M[c][k]; } }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]]; };
  for (const reach of LEAVE) {
    const V = U.filter(q => q[0] <= reach); if (V.length < 6 || V[V.length - 1][0] < Math.min(reach, 4)) continue;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (const [t, x, y] of V) { const t2 = t * t; s0++; s1 += t; s2 += t2; s3 += t2 * t; s4 += t2 * t2; x0 += x; x1 += t * x; x2 += t2 * x; y0 += y; y1 += t * y; y2 += t2 * y; }
    const err = (ax, bx, cx, ay, by, cy) => { let sum = 0, worst = 0; for (const [t, x, y] of V) { const g = Math.hypot(x - ax - bx * t - cx * t * t, y - ay - by * t - cy * t * t); sum += g * g; if (g > worst) worst = g; } return [Math.sqrt(sum / V.length), worst]; };
    const A = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]], fx = solve3(A, [x0, x1, x2]), fy = solve3(A, [y0, y1, y2]); if (!fx || !fy) continue;
    const free = err(fx[0], fx[1], fx[2], fy[0], fy[1], fy[2]); if (free[0] > rms || free[1] > max) continue;
    let bx = fx[1], by = fy[1];
    const det = s2 * s4 - s3 * s3;
    if (Math.abs(det) > 1e-9) { const px = (x1 * s4 - x2 * s3) / det, qx = (x2 * s2 - x1 * s3) / det, py = (y1 * s4 - y2 * s3) / det, qy = (y2 * s2 - y1 * s3) / det, pin = err(0, px, qx, 0, py, qy);
      if (pin[0] <= free[0] * LEAVE_PIN + 0.005 && pin[1] <= max) { bx = px; by = py; } }
    const l = Math.hypot(bx, by); if (l > 1e-9) return [bx / l, by / l];
  }
  return null;
}

function sharpen(e, colors, img) {
  const ring = e.a < 0, m = e.pts.length / 2, P = []; for (let i = 0; i < m; i++) P.push([e.pts[2 * i], e.pts[2 * i + 1]]);
  if (m < 16) return null;
  const at = i => P[((i % m) + m) % m], dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  // the dot TURN_SPAN px along from i, walking by d (+1 / -1); null where an open line ends first
  const along = (i, d) => { let s = 0; for (let j = i; ; j += d) { if (!ring && (j + d < 0 || j + d >= m)) return null; s += dist(at(j), at(j + d)); if (s >= TURN_SPAN) return at(j + d); if (Math.abs(j - i) > m) return null; } };
  const turn = new Float64Array(m);
  for (let i = 0; i < m; i++) { const a = along(i, -1), b = along(i, 1); if (!a || !b) continue;
    const ux = P[i][0] - a[0], uy = P[i][1] - a[1], vx = b[0] - P[i][0], vy = b[1] - P[i][1]; turn[i] = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) / DEG; }
  // the sharpest dot of each bend
  const cand = [];
  for (let i = 0; i < m; i++) { if (turn[i] < TURN_MIN) continue; let top = true, s = 0;
    for (const d of [-1, 1]) { s = 0; for (let j = i; top; j += d) { if (!ring && (j + d < 0 || j + d >= m)) break; s += dist(at(j), at(j + d)); if (s > TURN_SPAN) break; const t = turn[(((j + d) % m) + m) % m]; if (t > turn[i] || (t === turn[i] && d < 0)) top = false; } }
    if (top) cand.push(i); }
  if (!cand.length) return null;
  const gone = new Uint8Array(m), put = new Map(), isCand = new Uint8Array(m); let made = 0; for (const i of cand) isCand[i] = 1;
  // One bend, from dot i (where its first edge arrives) to dot i2 (where its second leaves): the same dot, or the
  // two ends of a flat cap the map put across a thin tip. Returns whether a corner was made of it.
  const bend = (i, i2) => {
    // each edge as points leaving the bend, as far as the next bend (half way round a loop at most)
    const walk = d => { const st = d < 0 ? i : i2, o = [at(st)]; let s = 0; for (let j = st; o.length < (ring ? m / 2 : m); j += d) { if (!ring && (j + d < 0 || j + d >= m)) break; s += dist(at(j), at(j + d)); o.push(at(j + d)); if (isCand[(((j + d) % m) + m) % m]) { o.cut = true; break; } }
      if (o.cut) for (let g = 0; g < FAR_PX && o.length > 2; ) { g += dist(o[o.length - 1], o[o.length - 2]); o.pop(); }
      return o; };
    const back = walk(-1), fwd = walk(1); if (back.length < 6 || fwd.length < 6) return false;
    const S1 = outward(at(i), back), S2 = outward(at(i2), fwd);
    const wide = (s, o) => { for (const [u, x, y] of s) { if (u > WEDGE_MAX) break; let d = Infinity; for (const q of o) { if (q[0] > 2 * u + WEDGE_PX) break; const g = Math.hypot(q[1] - x, q[2] - y); if (g < d) d = g; } if (d >= WEDGE_PX) return u; } return WEDGE_MAX; };
    const k1 = Math.max(cleanFrom(S1), wide(S1, S2)), k2 = Math.max(cleanFrom(S2), wide(S2, S1)), f1 = nearFit(S1, k1, !!back.cut), f2 = nearFit(S2, k2, !!fwd.cut); if (!f1 || !f2) return false;
    const angle = (p, q) => Math.acos(Math.max(-1, Math.min(1, (p[0] * q[0] + p[1] * q[1]) / ((Math.hypot(p[0], p[1]) || 1) * (Math.hypot(q[0], q[1]) || 1))))) / DEG;
    // each edge carried on past where its clean dots start (u falls toward the bend)
    const ext = (f, k) => { const o = [], E = k + WEDGE_MAX + 6; for (let t = 0; t <= E + 1e-9; t += STEP) o.push([f.u - t, f.at(f.u - t)]); return o; };
    const q1 = ext(f1, k1), q2 = ext(f2, k2); let X = null;
    for (let a = 1; a < q1.length && !X; a++) { const [ax, ay] = q1[a - 1][1], rx = q1[a][1][0] - ax, ry = q1[a][1][1] - ay;
      for (let b = 1; b < q2.length; b++) { const [cx, cy] = q2[b - 1][1], sx = q2[b][1][0] - cx, sy = q2[b][1][1] - cy, den = rx * sy - ry * sx; if (Math.abs(den) < 1e-14) continue;
        const t = ((cx - ax) * sy - (cy - ay) * sx) / den, w = ((cx - ax) * ry - (cy - ay) * rx) / den; if (t < 0 || t >= 1 || w < 0 || w >= 1) continue;
        X = { p: [ax + t * rx, ay + t * ry], u1: q1[a - 1][0] - t * STEP, u2: q2[b - 1][0] - w * STEP }; break; } }
    // edges that close without meeting where they are carried on (curved ones, toward a cusp) are still a tip: it is
    // looked for along the line between them
    if (!X && angle(f1.T, f2.T) >= TIP_DEG) return false;
    // the corner's angle: between the two edges as they leave it
    const d1 = X ? f1.d(X.u1) : [-f1.T[0], -f1.T[1]], d2 = X ? f2.d(X.u2) : [-f2.T[0], -f2.T[1]], ang = angle(d1, d2);
    if (X && (180 - ang < CORNER_MIN || ang < 2)) return false;
    // drawn sharp, or rounded: how close the traced dots come to it
    const span = (d, k) => { const st = d < 0 ? i : i2; let s = 0, j = st; for (; ; j += d) { if (!ring && (j + d < 0 || j + d >= m)) return null; s += dist(at(j), at(j + d)); if (s > k + 0.1) return j + d; if (Math.abs(j - i) > m / 2) return null; } };
    const jb = span(-1, k1), jf = span(1, k2); if (jb === null || jf === null) return false;
    let near = Infinity; if (X) for (let j = jb; j <= jf; j++) { const d = dist(at(j), X.p); if (d < near) near = d; }
    // a rounding of radius r passes r (1 / sin(half the angle) - 1) inside where its edges meet: the dots of a corner
    // drawn sharp come as near as a rounding of ROUND_PX would, or nearer. At an acute corner that still allows a
    // wide rounding, and a sharp corner's dots come much nearer than it: the blend cuts it only where it is about half
    // a pixel wide (BLUR_CUT / tan(half the angle) inside), and the dots are read to within READ_PX of that. (A
    // rounded wing tip on the airplane, 68 degrees, passes 1.1 to 1.3 px inside at 1.5x and 2x; no corner drawn sharp
    // in the test drawings passes more than 0.4 px further inside than the blend cuts.)
    const half = ang / 2 * DEG, un = v => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
    let hard = near <= ROUND_PX * (1 / Math.sin(half) - 1) && near <= BLUR_CUT / Math.tan(half) + READ_PX, mid = null, x = -1, from = jb, to = jf, dirs = [un(d1), un(d2)];
    const tip = ang < TIP_DEG || !X;
    if (tip) {   // a tip: read from the pixels
      const A = f1.at(f1.u), B = f2.at(f2.u), bm = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], ax = X ? X.p[0] - bm[0] : f1.T[0] + f2.T[0], ay = X ? X.p[1] - bm[1] : f1.T[1] + f2.T[1], al0 = Math.hypot(ax, ay) || 1, a = [ax / al0, ay / al0], al = X ? al0 : Math.hypot(A[0] - B[0], A[1] - B[1]);   // edges that do not meet: read from as far on as the base is wide, and on from there
      // read on until the point is found: a tip's edges are curves, and carried on as they leave its base they may
      // meet well short of where they really close, or not meet at all. The reading itself says when the point lies
      // further on; it goes no further than the line that outlines the tip
      let len = al + TIP_BACK + TIP_PAST, T = null; const most = e.len + TIP_BACK;
      for (;;) { T = tipRead([bm[0] - a[0] * TIP_BACK, bm[1] - a[1] * TIP_BACK], a, Math.min(len, most), colors(e.left), colors(e.right), img, bm);
        if (!T || !T.far || len >= most) break; len = Math.max(T.far, len * 1.25); }
      if (T && T.far) T = null;
      if (!T || T.missing > TIP_ROUND * TIP_ROUND * (1 / Math.tan(T.half) - (Math.PI / 2 - T.half))) return false;
      // its two edges as read, joined to the traced line where they start: which is which by the side the line comes in on
      const nearest = (q, d) => { let best = null, s = 0; for (let j = d < 0 ? i : i2; ; j += d) { if (!ring && (j < 0 || j >= m)) break; const g = dist(at(j), q); if (!best || g < best.g) best = { g, j }; if (!ring && (j + d < 0 || j + d >= m)) break; s += dist(at(j), at(j + d)); if (Math.abs(j - i) > m / 2) break; } return best; };
      const join = (L, R) => { const bl = nearest(L[0], -1), br = nearest(R[0], -1), sw = br.g < bl.g, first = sw ? R : L, last = sw ? L : R, nb = sw ? br : bl, nf = nearest(last[0], 1);
        return { sw, first, last, nb, nf, ok: nb.g <= TIP_JOIN && nf.g <= TIP_JOIN && nb.j <= i && nf.j >= i2 && nb.j !== nf.j }; };
      let J = join(T.left, T.right); if (!J.ok) J = join([...T.backL, ...T.left], [...T.backR, ...T.right]);   // the traced line may leave the tip's edges before where they were read from
      if (!J.ok) return false;
      const { sw, first, last, nb, nf } = J;
      hard = true; from = nb.j; to = nf.j; mid = [...first, T.apex, ...last.slice().reverse()]; x = first.length; dirs = sw ? [T.dr, T.dl] : [T.dl, T.dr];
    }
    if (!hard) return false;
    let clash = false; for (let j = from + 1; j < to; j++) if (gone[((j % m) + m) % m]) clash = true;
    if (clash) return false;
    if (!mid) {   // the dots between the two clean starts: replaced by the first edge up to the corner, then the second from it
      mid = []; for (let u = f1.u - 0.25; u > X.u1 + 0.1; u -= 0.25) mid.push(f1.at(u)); x = mid.length; mid.push(X.p);
      const tail = []; for (let u = f2.u - 0.25; u > X.u2 + 0.1; u -= 0.25) tail.push(f2.at(u)); mid.push(...tail.reverse());
    }
    for (let j = from + 1; j < to; j++) gone[((j % m) + m) % m] = 1;
    // a tip's edges as read reach this far from its point either way: past it the traced dots carry on
    const reach = (a, b, d) => { let g = 0; for (let j = a; j !== b; j += d) g += dist(mid[j], mid[j + d]); return g; };
    put.set(((from % m) + m) % m, { mid, x, dirs, past: tip ? [reach(x, 0, -1), reach(x, mid.length - 1, 1)] : null }); made++; return true;
  };
  // two bends within CAP_PX of each other may be one tip, capped: tried as one first, each on its own if that is no corner
  const done = new Set();
  if (cand.length > 1) cand.forEach((i, c) => { const last = c === cand.length - 1; if (last && (!ring || cand.length < 3)) return; const i2 = last ? cand[0] + m : cand[c + 1]; if (done.has(i)) return;
    let g = 0; for (let j = i; j < i2 && g <= CAP_PX; j++) g += dist(at(j), at(j + 1)); if (g <= CAP_PX && bend(i, i2)) { done.add(i); done.add(((i2 % m) + m) % m); } });
  for (const i of cand) if (!done.has(i)) bend(i, i);
  if (!made) return null;
  const out = [], corner = [];
  for (let i = 0; i < m; i++) { if (!gone[i]) out.push(P[i]); const g = put.get(i); if (g) { corner.push([out.length + g.x, g.dirs, g.past]); out.push(...g.mid); } }
  corner.sort((a, b) => a[0] - b[0]);
  // the way each edge leaves its corner, read again over more of it now that the corner is known; up to the next corner
  const N = out.length, isC = new Set(corner.map(c => c[0]));
  for (const c of corner) [-1, 1].forEach((d, q) => { const pts = []; for (let j = c[0] + d, g = 0; g < N; j += d, g++) { if (!ring && (j < 0 || j >= N)) break; const k = ((j % N) + N) % N; pts.push(out[k]); if (isC.has(k)) break; }
    // (a tip's edges as read are short, and may not join the traced dots smoothly: its way is read from the dots past them
    // first. Those lie on a quarter-pixel grid, so they keep to a curve less closely than a read edge does)
    const v = (c[2] && leaveDir(out[c[0]], pts, c[2][q] + LEAVE_SKIP, LEAVE_DOTS[0], LEAVE_DOTS[1])) || leaveDir(out[c[0]], pts); if (v) c[1][q] = v; });
  return { pts: out, at: corner.map(c => c[0]), dirs: corner.map(c => c[1]) };
}
