// Outline preparation: from a traced pixel border to what the fitter needs.
//   resample / smooth  - evenly spaced samples (STEP px apart), lightly smoothed, rounded to 0.01 px
//   corners            - where the outline turns sharply
//   lines              - straight strokes between two bends
//   ellipse            - a circle or ellipse matching the whole outline
//   candidates         - sample indices where a point may sit
//   junctions          - corners as crossings of their two sides, sharp or rounded as measured
//   shapeNoise         - edge roughness of one outline (the noise floor is the median over shapes)
// Every function is pure: closed outlines as two Float64Arrays (x, y), no repeated end sample.
// The arithmetic follows the Python reference (reference/vector_tracer/core.py) step by step so that the
// rounded results agree exactly.
import { rint, npRound, pyRound, hypot, cube, npSum, npMean, npMedian, linspace, mod, fdiv } from './num.js';
import { fitEllipse } from './trace/ellipse.js';

export const STEP = 0.5;          // sample spacing, source px
export const CORNER_ANGLE = 50;   // turn in degrees that counts as a sharp corner
// bends: find corners at bends too (see bends()); false gives the corners of the Python reference exactly (tests)
export const PREP = { bends: true };
const unit = (x, y) => { const n = hypot(x, y); return n > 1e-12 ? [x / n, y / n] : [x, y]; };

// ---------------------------------------------------------------- resample, smooth
// pts: Float64Array of x,y interleaved (a closed polygon). Samples every STEP along it, from the first point.
export function resample(pts) {
  const m = pts.length / 2, cx = new Float64Array(m + 1), cy = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) { cx[i] = pts[2 * i]; cy[i] = pts[2 * i + 1]; }
  cx[m] = cx[0]; cy[m] = cy[0];
  const d = new Float64Array(m + 1);
  for (let i = 1; i <= m; i++) d[i] = d[i - 1] + hypot(cx[i] - cx[i - 1], cy[i] - cy[i - 1]);
  const cnt = Math.max(0, Math.ceil(d[m] / STEP)), x = new Float64Array(cnt), y = new Float64Array(cnt);
  const sx = slopes(d, cx), sy = slopes(d, cy);
  let j = 0;
  for (let k = 0; k < cnt; k++) {
    const s = k * STEP;
    while (j < m - 1 && d[j + 1] <= s) j++;
    x[k] = interp1(s, d, cx, sx, j, m); y[k] = interp1(s, d, cy, sy, j, m);
  }
  return { x, y };
}
function slopes(d, f) { const n = d.length, o = new Float64Array(n - 1); for (let i = 0; i < n - 1; i++) o[i] = (f[i + 1] - f[i]) / (d[i + 1] - d[i]); return o; }
// numpy.interp at one point, given the bracketing index j (d[j] <= s < d[j + 1])
function interp1(s, d, f, sl, j, m) {
  if (s >= d[m]) return f[m];
  if (d[j] === s) return f[j];
  return sl[j] * (s - d[j]) + f[j];
}

const SMOOTH_SIG = 0.6 / STEP;
// exp(-t^2 / (2 sig^2)) for t = 0..4 at the default sigma, as glibc's exp gives them (V8's Math.exp differs in
// the last bit for two of them, and smoothed samples often sit exactly on a rounding tie)
const SMOOTH_TAPS = [1.0, 0.7066482778577162, 0.24935220877729622, 0.04393693362340741, 0.0038659201394728076];
// Gaussian smoothing along a closed outline (numpy.convolve with wrap-around padding, summed in order)
export function smooth(p, sig = SMOOTH_SIG) {
  const r = Math.trunc(3 * sig) + 1, w = new Float64Array(2 * r + 1);
  for (let t = -r; t <= r; t++) w[t + r] = sig === SMOOTH_SIG ? SMOOTH_TAPS[Math.abs(t)] : Math.exp(-(t * t) / (2 * (sig * sig)));
  const ws = npSum(w); for (let i = 0; i < w.length; i++) w[i] /= ws;
  const n = p.x.length, x = new Float64Array(n), y = new Float64Array(n), L = w.length;
  for (let i = 0; i < n; i++) {
    let ax = 0, ay = 0;
    for (let k = 0; k < L; k++) { const q = mod(i - r + k, n); ax += p.x[q] * w[L - 1 - k]; ay += p.y[q] * w[L - 1 - k]; }
    x[i] = ax; y[i] = ay;
  }
  return { x, y };
}
export function round2(p) { return { x: p.x.map(v => npRound(v, 2)), y: p.y.map(v => npRound(v, 2)) }; }

// ---------------------------------------------------------------- corners
const RAD2DEG = 180 / Math.PI;
export function corners(p, cang = CORNER_ANGLE) {
  const n = p.x.length, k = Math.max(2, Math.trunc(1.5 / STEP)), ang = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = mod(i - k, n), b = mod(i + k, n);
    const v1x = p.x[i] - p.x[a], v1y = p.y[i] - p.y[a], v2x = p.x[b] - p.x[i], v2y = p.y[b] - p.y[i];
    ang[i] = Math.abs(Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y)) * RAD2DEG;
  }
  const cor = [];
  for (let i = 0; i < n; i++) if (ang[i] >= cang && ang[i] >= ang[mod(i - 1, n)] && ang[i] >= ang[mod(i + 1, n)]) cor.push(i);
  const order = cor.map((i, q) => [i, q]).sort((A, B) => (ang[B[0]] - ang[A[0]]) || (A[1] - B[1])).map(e => e[0]);
  const keep = [];
  for (const i of order) if (keep.every(j => Math.min(mod(i - j, n), mod(j - i, n)) > k)) keep.push(i);
  return keep.sort((a, b) => a - b);
}

// ---------------------------------------------------------------- straight runs
const LINE_TOL = 0.3, LINE_MIN = 4.0, LINE_EDGE = 0.15;
export function lines(p, cor) {
  const n = p.x.length;
  if (n * STEP < 3 * LINE_MIN) return [];
  const N3 = 3 * n, PX = i => p.x[i % n], PY = i => p.y[i % n];   // P = vstack([p, p, p]); index i + n is sample i
  // Python slice P[s:e] bounds (s, e may run past the ends)
  const dev = (i, L) => {
    let s = i + n, e = i + n + L + 1;
    if (s < 0) s += N3; if (e < 0) e += N3; s = Math.min(Math.max(s, 0), N3); e = Math.min(Math.max(e, 0), N3);
    if (e <= s) return NaN;
    const ax = PX(s), ay = PY(s), vx = PX(e - 1) - ax, vy = PY(e - 1) - ay, ln = hypot(vx, vy);
    if (ln < 1e-9) return 9.0;
    let mx = 0; for (let q = s; q < e; q++) { const v = Math.abs((PX(q) - ax) * vy - (PY(q) - ay) * vx); if (v > mx) mx = v; }
    return mx / ln;
  };
  const lmin = Math.trunc(LINE_MIN / STEP), lmax = fdiv(n, 2), reach = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (!(dev(i, lmin) < LINE_TOL)) continue;
    let lo = lmin, hi = lmax;
    while (lo < hi) { const mid = fdiv(lo + hi + 1, 2); if (dev(i, mid) < LINE_TOL) lo = mid; else hi = mid - 1; }
    reach[i] = lo;
  }
  const used = new Uint8Array(n), out = [];
  const order = Array.from(reach.keys()).sort((a, b) => (reach[b] - reach[a]) || (a - b));
  const anyUsed = (a, len) => { for (let o = 0; o <= len; o++) if (used[mod(a + o, n)]) return true; return false; };
  for (const i of order) {
    const L = reach[i];
    if (L < lmin) break;
    if (anyUsed(i, L)) continue;
    const e = Math.max(Math.trunc(3 / STEP), Math.trunc(0.15 * L));
    const m0 = i + Math.trunc(0.15 * L), m1 = i + Math.trunc(0.85 * L), cnt = m1 - m0 + 1;
    let cx = 0, cy = 0; for (let q = m0; q <= m1; q++) { cx += PX(q + n); cy += PY(q + n); } cx /= cnt; cy /= cnt;
    let [dx, dy] = principal(m0, m1, cx, cy, PX, PY, n);
    if (dx * (PX(m1 + n) - PX(m0 + n)) + dy * (PY(m1 + n) - PY(m0 + n)) < 0) { dx = -dx; dy = -dy; }
    const off = k => Math.abs((PX(k + n) - cx) * dy - (PY(k + n) - cy) * dx);
    let a = m0, b = m1;
    while (a > i - e && off(a - 1) < LINE_EDGE) a--;
    while (b < i + L + e && off(b + 1) < LINE_EDGE) b++;
    if ((b - a) * STEP < LINE_MIN || anyUsed(a, b - a)) continue;
    const Lt = b - a, s0 = dev(a, Lt), side = Math.min(dev(a - fdiv(Lt, 2), Lt), dev(a + Lt - fdiv(Lt, 2), Lt));
    if (side < LINE_TOL || s0 > 0.4 * side) continue;
    for (let o = 0; o <= b - a; o++) used[mod(a + o, n)] = 1;
    out.push([mod(a, n), mod(b, n), pyRound(dx, 5), pyRound(dy, 5)]);
  }
  for (const ln of out) for (const j of [0, 1]) for (const c of cor) if (Math.min(mod(ln[j] - c, n), mod(c - ln[j], n)) <= 1) ln[j] = c;
  return out.filter(l => l[0] !== l[1]).sort((A, B) => A[0] - B[0] || A[1] - B[1] || A[2] - B[2] || A[3] - B[3]);
}
// first right singular vector of the centred samples m0..m1 (the direction of most spread): the top
// eigenvector of their 2 x 2 scatter matrix, from whichever of its two forms is better conditioned, so an
// axis-aligned run gets a cross component as tiny as numpy's SVD gives it (an angle through cos/sin would
// leave 6e-17, which tips the 0.15 px trim test on long runs whose samples sit exactly 0.15 px off)
function principal(m0, m1, cx, cy, PX, PY, n) {
  let a = 0, b = 0, c = 0;
  for (let q = m0; q <= m1; q++) { const x = PX(q + n) - cx, y = PY(q + n) - cy; a += x * x; b += x * y; c += y * y; }
  const l1 = (a + c) / 2 + hypot((a - c) / 2, b);
  let vx = b, vy = l1 - a, wx = l1 - c, wy = b;
  if (hypot(wx, wy) > hypot(vx, vy)) { vx = wx; vy = wy; }
  const L = hypot(vx, vy);
  return L > 0 ? [vx / L, vy / L] : [1, 0];
}

// ---------------------------------------------------------------- circles and ellipses
const ELL_TOL = 0.4;
const DEG2RAD_NP = Math.PI / 180;
export function ellipse(p, cor, lns) {
  const n = p.x.length;
  if (cor.length || lns.length || n < 24) return null;
  const f = fitEllipse(p.x, p.y);
  let { cx, cy, w: d1, h: d2, angle: ang } = f;
  let a = d1 / 2, b = d2 / 2;
  if (![cx, cy, a, b, ang].every(Number.isFinite) || Math.min(a, b) < 2.5) return null;
  const th = ang * DEG2RAD_NP, c = Math.cos(th), s_ = Math.sin(th), dist = new Float64Array(n);
  let mx = 0;
  for (let i = 0; i < n; i++) {
    const dx = p.x[i] - cx, dy = p.y[i] - cy, ux = dx * c + dy * s_, uy = -dx * s_ + dy * c;
    const qa = ux / a, qb = uy / b, rho = Math.sqrt(qa * qa + qb * qb), r = hypot(ux, uy);
    dist[i] = Math.abs(r - r / Math.max(rho, 1e-9)); if (dist[i] > mx) mx = dist[i];
  }
  if (mx > ELL_TOL) return null;
  if (Math.abs(a - b) <= 0.3) { a = b = (a + b) / 2; ang = 0.0; }
  const r2 = v => pyRound(v, 2);
  cx = r2(cx); cy = r2(cy); a = r2(a); b = r2(b); ang = r2(ang);
  const t = ang * (Math.PI / 180);
  const sq = dist.map(v => v * v);
  return { cx, cy, rx: a, ry: b, rot: ang, circle: a === b,
    x1: r2(cx + a * Math.cos(t)), y1: r2(cy + a * Math.sin(t)), x2: r2(cx - a * Math.cos(t)), y2: r2(cy - a * Math.sin(t)),
    rms: pyRound(Math.sqrt(npMean(sq)), 3), mx: pyRound(mx, 3) };
}

// ---------------------------------------------------------------- candidates
export function candidates(p, cor, lns) {
  const n = p.x.length, w = 6, detail = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = mod(i - w, n), b = mod(i + w, n);
    const ax = p.x[i] - p.x[a], ay = p.y[i] - p.y[a], bx = p.x[b] - p.x[i], by = p.y[b] - p.y[i];
    detail[i] = (ax * bx + ay * by) < 0.9781476 * (hypot(ax, ay) * hypot(bx, by)) ? 1 : 0;
  }
  const G = Math.trunc(Math.min(16, Math.max(4, 2 * rint(n * STEP / 400))));
  const out = new Set(); let i = 0;
  while (i < n) { out.add(i); i += detail[i] ? 2 : G; }
  const w2 = 16, cr = new Float64Array(n), bend = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = mod(i - w2, n), b = mod(i + w2, n);
    const ax = p.x[i] - p.x[a], ay = p.y[i] - p.y[a], bx = p.x[b] - p.x[i], by = p.y[b] - p.y[i];
    cr[i] = ax * by - ay * bx; bend[i] = Math.abs(cr[i]) > 0.1045 * (hypot(ax, ay) * hypot(bx, by)) ? 1 : 0;
  }
  for (let i = 0; i < n; i++) if (cr[mod(i - 1, n)] * cr[i] < 0 && bend[mod(i - w2, n)] && bend[mod(i + w2, n)]) out.add(i);
  const keep = new Set(cor); for (const l of lns) { keep.add(l[0]); keep.add(l[1]); }
  const res = new Set();
  for (const q of out) { let ok = true; for (const c of keep) if (Math.min(mod(q - c, n), mod(c - q, n)) <= 1) { ok = false; break; } if (ok) res.add(q); }
  for (const c of keep) res.add(c);
  if (res.size < 4) for (const q of [0, fdiv(n, 4), fdiv(n, 2), fdiv(3 * n, 4)]) res.add(q);
  return [...res].sort((a, b) => a - b);
}

// ---------------------------------------------------------------- one cubic with fixed end tangents (numpy arithmetic)
// q: {x, y} arrays (an open run of samples). Returns [cubic (8 numbers), squared error, largest shift px].
function bezPts(c, t) {   // _bez for an array of t: x, y arrays
  const m = t.length, x = new Float64Array(m), y = new Float64Array(m);
  for (let k = 0; k < m; k++) {
    const tt = t[k], mt = 1 - tt, A = cube(mt), B = 3 * (mt * mt) * tt, C = 3 * mt * (tt * tt), D = cube(tt);
    x[k] = A * c[0] + B * c[2] + C * c[4] + D * c[6]; y[k] = A * c[1] + B * c[3] + C * c[5] + D * c[7];
  }
  return [x, y];
}
function chord(qx, qy) {
  const m = qx.length, d = new Float64Array(m);
  for (let k = 1; k < m; k++) d[k] = d[k - 1] + hypot(qx[k] - qx[k - 1], qy[k] - qy[k - 1]);
  const L = d[m - 1]; for (let k = 0; k < m; k++) d[k] /= L;
  return d;
}
function gen(qx, qy, u, t1, t2) {
  const m = qx.length, a1 = new Float64Array(2 * m), a2 = new Float64Array(2 * m);
  for (let k = 0; k < m; k++) {
    const uk = u[k], omu = 1 - uk, b1 = 3 * (omu * omu) * uk, b2 = 3 * omu * (uk * uk);
    a1[2 * k] = t1[0] * b1; a1[2 * k + 1] = t1[1] * b1; a2[2 * k] = t2[0] * b2; a2[2 * k + 1] = t2[1] * b2;
  }
  const P0 = [qx[0], qy[0]], P3 = [qx[m - 1], qy[m - 1]];
  const [bx, by] = bezPts([P0[0], P0[1], P0[0], P0[1], P3[0], P3[1], P3[0], P3[1]], u);
  const tmp = new Float64Array(2 * m); for (let k = 0; k < m; k++) { tmp[2 * k] = qx[k] - bx[k]; tmp[2 * k + 1] = qy[k] - by[k]; }
  const prod = (A, B) => { const o = new Float64Array(2 * m); for (let i = 0; i < 2 * m; i++) o[i] = A[i] * B[i]; return npSum(o); };
  const c00 = prod(a1, a1), c01 = prod(a1, a2), c11 = prod(a2, a2), x0 = prod(a1, tmp), x1 = prod(a2, tmp);
  const det = c00 * c11 - c01 * c01, seg = hypot(P3[0] - P0[0], P3[1] - P0[1]);
  let al1, al2;
  if (Math.abs(det) > 1e-12) { al1 = (x0 * c11 - x1 * c01) / det; al2 = (c00 * x1 - c01 * x0) / det; } else al1 = al2 = seg / 3;
  if (al1 < 1e-6 * seg || al2 < 1e-6 * seg || al1 > 2 * seg || al2 > 2 * seg) al1 = al2 = seg / 3;
  return [P0[0], P0[1], P0[0] + t1[0] * al1, P0[1] + t1[1] * al1, P3[0] + t2[0] * al2, P3[1] + t2[1] * al2, P3[0], P3[1]];
}
function reparam(c, qx, qy, u) {
  const m = u.length, nu = new Float64Array(m), [bx, by] = bezPts(c, u);
  for (let k = 0; k < m; k++) {
    const t = u[k], mt = 1 - t;
    const dx = bx[k] - qx[k], dy = by[k] - qy[k];
    const e1 = 3 * (mt * mt), e2 = 6 * mt * t, e3 = 3 * (t * t);
    const d1x = e1 * (c[2] - c[0]) + e2 * (c[4] - c[2]) + e3 * (c[6] - c[4]), d1y = e1 * (c[3] - c[1]) + e2 * (c[5] - c[3]) + e3 * (c[7] - c[5]);
    const f1 = 6 * (1 - t), f2 = 6 * t;
    const d2x = f1 * (c[4] - 2 * c[2] + c[0]) + f2 * (c[6] - 2 * c[4] + c[2]), d2y = f1 * (c[5] - 2 * c[3] + c[1]) + f2 * (c[7] - 2 * c[5] + c[3]);
    const num = dx * d1x + dy * d1y, den = (d1x * d1x + dx * d2x) + (d1y * d1y + dy * d2y);
    const v = Math.abs(den) > 1e-12 ? t - num / den : t;
    nu[k] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return nu;
}
const LS48 = linspace(0, 1, 48);
export function fitSq(qx, qy, t1, t2, iters = 6) {
  const m = qx.length;
  if (m < 3) { const d = hypot(qx[m - 1] - qx[0], qy[m - 1] - qy[0]) / 3;
    return [[qx[0], qy[0], qx[0] + t1[0] * d, qy[0] + t1[1] * d, qx[m - 1] + t2[0] * d, qy[m - 1] + t2[1] * d, qx[m - 1], qy[m - 1]], 0, 0]; }
  let u = chord(qx, qy), c = gen(qx, qy, u, t1, t2);
  for (let it = 0; it < iters; it++) { u = reparam(c, qx, qy, u); c = gen(qx, qy, u, t1, t2); }
  const [bx, by] = bezPts(c, u), e = new Float64Array(m); let emax = 0;
  for (let k = 0; k < m; k++) { e[k] = hypot(bx[k] - qx[k], by[k] - qy[k]); if (e[k] > emax) emax = e[k]; }
  const [cx, cy] = bezPts(c, LS48), step = Math.max(1, fdiv(m, 400)), back = new Float64Array(48); let bmax = 0;
  for (let s = 0; s < 48; s++) {
    let best = Infinity; for (let k = 0; k < m; k += step) { const dx = cx[s] - qx[k], dy = cy[s] - qy[k], v = dx * dx + dy * dy; if (v < best) best = v; }
    back[s] = Math.max(Math.sqrt(best) - (step > 1 ? step * STEP : 0), 0); if (back[s] > bmax) bmax = back[s];
  }
  const seglen = new Float64Array(47); for (let s = 0; s < 47; s++) seglen[s] = hypot(cx[s + 1] - cx[s], cy[s + 1] - cy[s]);
  const L = npSum(seglen);
  const e2 = e.map(v => v * v), b2 = back.map(v => v * v);
  return [c, npSum(e2) * STEP + npSum(b2) * L / 48, Math.max(emax, bmax)];
}

// ---------------------------------------------------------------- noise
export const KT = Math.max(2, Math.trunc(1.5 / STEP));
const WIN = 32;
export function tangents(p, w) {
  const n = p.x.length, tx = new Float64Array(n), ty = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = mod(i - w, n), b = mod(i + w, n), [ux, uy] = unit(p.x[b] - p.x[a], p.y[b] - p.y[a]); tx[i] = ux; ty[i] = uy; }
  return [tx, ty];
}
export function shapeNoise(p) {
  const n = p.x.length;
  if (n < 3 * WIN) return null;
  const [tx, ty] = tangents(p, KT), v = [];
  for (let a = 0; a + WIN <= n; a += WIN) {
    const qx = new Float64Array(WIN + 1), qy = new Float64Array(WIN + 1);
    for (let o = 0; o <= WIN; o++) { qx[o] = p.x[(a + o) % n]; qy[o] = p.y[(a + o) % n]; }
    const b = (a + WIN) % n;
    v.push(Math.sqrt(fitSq(qx, qy, [tx[a], ty[a]], [-tx[b], -ty[b]])[1] / (WIN * STEP)));
  }
  return npMedian(v);
}
export function noiseFloor(outlines) {
  const v = outlines.map(shapeNoise).filter(x => x !== null);
  return v.length ? npMedian(v) : 0.15;
}

// ---------------------------------------------------------------- bends
// Places where the outline turns a lot over a short stretch while the outline on both sides of the stretch is
// much straighter: a corner, sharp or rounded, between two straight runs, a run and a curve, or two curves, at
// any size. Checked at several scales (the stretch is 2s samples long, each side 2s samples): the turn across the
// stretch must be at least BEND_TURN degrees and the turn across each side at most BEND_SIDE of it. BEND_TURN is 20
// (it was 35, which left the owl's wing meeting its head, two curves at 25 degrees, unfound at every size but the
// smallest); junctions() keeps a corner found with bends when its sides cross at that turn or more. Along a plain
// curve (a circle, a gently varying arc) the sides turn about as much as the stretch, so nothing is found; the
// round end of a stroke is found, but its sides never cross and junctions() drops it.
// Smaller scales are taken first; a larger stretch that overlaps a bend already found is not one bend but
// several (the two corners of a short cap), so it is skipped. The wider the rounding, the straighter the sides
// must be: past a mean radius of BEND_RS px the allowed side turn shrinks in proportion (a rounded corner between
// nearly straight sides is still a corner; the tighter ends of an oval or a squarish counter are not), and a
// stretch whose rounding is over rmax px is part of a curve, whatever its sides do (its rounding: its mean radius once
// the 2 BEND_H samples over which the chords spread even a sharp turn are left out; with them a 25 degree corner
// could not be told from a curve on a picture of 300 px, where rmax is 7.5). rmax belongs to the drawing
// (roundingPx: a share of its size). BEND_RS stays in px: below it the sides are a few px long and their turn is
// read no better than that, so they are allowed more (taken in proportion to rmax it gave the cat's nose a corner where
// the bulb meets the neck on one side only).
// Returns [{ m, s, turn, side }] sorted by m: m is where half the turn is done, s the half-length of the stretch in
// samples, side the larger side turn as a fraction of the turn. Measured on the cat, the bee and the synthetic
// images.
const BEND_TURN = 20, BEND_SIDE = 0.35, BEND_ROOM = 0.6, BEND_RES = 2.5, BEND_SCALES = [3, 4, 6, 8, 11, 15], BEND_H = 2, BEND_RS = 3.5;
export const BEND_R = 12;   // rmax when none is given (the tests, the reference): the largest rounding (radius, px) that is still a corner
// The largest corner rounding as the page sets it: a share of the drawing, in % of its longer side (2.5: 10 px on a
// 400 px picture, 12.8 on 512), so the same drawing has the same corners at any size. A limit in pixels made a 10 px
// rounding a corner at one size and a curve at twice the size.
export const ROUNDING = 2.5;
export const roundingPx = (pct, w, h) => pct / 100 * Math.max(w, h);
// scales for a wider rmax: a stretch must be able to hold the whole rounding of a right angle (about 1.6 rmax samples
// each side), so larger ones are added, only when rmax is over the default (at the default nothing changes)
const BEND_MORE = [20, 27, 36, 48, 64, 85], BEND_S = 15;   // a bend found at these wider scales may hold a straight run shorter than itself (a flat in a wide rounding)
export function bendScales(rmax = BEND_R) {
  const out = BEND_SCALES.slice(); if (!(rmax > BEND_R)) return out;
  for (const s of BEND_MORE) { if (out[out.length - 1] >= 1.6 * rmax) break; out.push(s); }
  return out;
}
export function bends(p, open = false, rmax = BEND_R) {
  const n = p.x.length, out = [];
  if (n < 24) return out;
  const cl = i => Math.min(Math.max(i, 0), n - 1), ix = open ? cl : (i => mod(i, n));
  const th = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = ix(k - BEND_H), b = ix(k + BEND_H);
    let t = Math.atan2(p.y[b] - p.y[a], p.x[b] - p.x[a]) * RAD2DEG;
    if (k) { while (t - th[k - 1] > 180) t -= 360; while (t - th[k - 1] < -180) t += 360; }
    th[k] = t;
  }
  let total = 0;
  if (!open) { let w = th[0] - th[n - 1]; while (w > 180) w -= 360; while (w < -180) w += 360; total = th[n - 1] - th[0] + w; }
  const Th = k => open ? th[k] : th[mod(k, n)] + total * Math.floor(k / n);
  const taken = [];   // [m, s]
  const near = (m, s) => taken.some(([q, sq]) => (open ? Math.abs(m - q) : Math.min(mod(m - q, n), mod(q - m, n))) < s + sq);
  for (const s of bendScales(rmax)) {
    const L = 2 * s;
    if (open ? n < 2 * (s + L) + 2 * BEND_H + 3 : 2 * (s + L) > fdiv(n, 2)) break;
    const lo = open ? s + L + BEND_H : 0, hi = open ? n - 1 - s - L - BEND_H : n - 1, cand = [];
    for (let i = lo; i <= hi; i++) {
      const T = Th(i + s) - Th(i - s), aT = Math.abs(T);
      const R = 2 * s * STEP / (aT * DEG);   // the stretch's mean radius, px
      // (read with chords 2 BEND_H samples long, a sharp turn is spread over that much of the stretch: what is left
      // is the rounding)
      if (aT < BEND_TURN || Math.max(0, s - BEND_H) * 2 * STEP / (aT * DEG) > rmax) continue;
      const side = Math.max(Math.abs(Th(i - s) - Th(i - s - L)), Math.abs(Th(i + s + L) - Th(i + s)));
      if (side > BEND_SIDE * Math.min(1, BEND_RS / R) * aT) continue;
      cand.push([aT - side, i, T, side / aT]);
    }
    cand.sort((A, B) => B[0] - A[0] || A[1] - B[1]);
    for (const [, i, T, q] of cand) {
      const half = Th(i - s) + T / 2; let m = i + s;
      for (let k = i - s; k <= i + s; k++) if ((T > 0 ? Th(k) : -Th(k)) >= (T > 0 ? half : -half)) { m = k; break; }
      m = open ? m : mod(m, n);
      if (near(m, s)) continue;
      taken.push([m, s]); out.push({ m, s, turn: T, side: q });
    }
  }
  return out.sort((A, B) => A.m - B.m);
}

// ---------------------------------------------------------------- corners as crossings
const BLUNT = 1.3, SHARP = 1.3, JUNC_TURN = 25.0, JUNC_GAP = 60.0;
const blunt = phi => Math.min(1.5, Math.max(0.5, BLUNT * Math.tan(phi / 2) ** 0.7));
// Sharp or rounded. The reference: a rounding no wider than the picture's own blur makes (SHARP * blunt(phi) px, more
// at a sharper tip) is a sharp corner. With bends, judged by how far the rounding lies from the sharp corner instead of
// by its radius: a rounding of radius r cuts the corner by r (1 / sin(phi / 2) - 1), and when that is within SHARP_NOISE
// edge noise of what the blur alone cuts, the picture cannot tell the two apart and the corner is sharp. At a shallow
// turn the radius is hardly read at all (a 37 degree turn rounded by 4 px lies 0.24 px off the sharp corner), so it
// grew with the size of the picture and the same corner was sharp at one size and rounded at the next.
const SHARP_NOISE = 2;
const isSharp = (r, phi, noise, withBends) => {
  const r0 = SHARP * blunt(phi); if (!withBends) return r <= r0;
  return (r - r0) * (1 / Math.sin(phi / 2) - 1) <= SHARP_NOISE * noise;
};
const DEG = Math.PI / 180;

// one side of a corner as y = k0 + k1 x + k2 x^2 in its own frame; x grows toward the corner
class Side {
  static fromLine(o, d, end, length) {
    const S = new Side(); S.o = [o[0], o[1]]; S.ex = unit(d[0], d[1]); S.k = [0, 0, 0]; S.ey = [-S.ex[1], S.ex[0]];
    S.x1 = (end[0] - S.o[0]) * S.ex[0] + (end[1] - S.o[1]) * S.ex[1]; S.res = 0; S.length = length; S.line = true; return S;
  }
  static fromPts(qx, qy) {   // q ordered from far to near; the last sample is the origin
    const S = new Side(), m = qx.length;
    S.o = [qx[m - 1], qy[m - 1]]; S.ex = unit(qx[m - 1] - qx[0], qy[m - 1] - qy[0]); S.ey = [-S.ex[1], S.ex[0]];
    const x = new Float64Array(m), y = new Float64Array(m);
    for (let i = 0; i < m; i++) { const dx = qx[i] - S.o[0], dy = qy[i] - S.o[1]; x[i] = dx * S.ex[0] + dy * S.ex[1]; y[i] = dx * S.ey[0] + dy * S.ey[1]; }
    const deg = m >= 12 ? 2 : 1, co = polyfit(x, y, deg);
    S.k = [co[deg], co[deg - 1], deg === 2 ? co[0] : 0];
    const r = new Float64Array(m); for (let i = 0; i < m; i++) { let v = 0; for (const c of co) v = v * x[i] + c; r[i] = (v - y[i]) * (v - y[i]); }
    S.x1 = 0; S.res = Math.sqrt(npMean(r)); S.length = (m - 1) * STEP; S.line = false; return S;
  }
  y(x) { return this.k[0] + this.k[1] * x + this.k[2] * x * x; }
  at(x) { const y = this.y(x); return [this.o[0] + x * this.ex[0] + y * this.ey[0], this.o[1] + x * this.ex[1] + y * this.ey[1]]; }
  dir(x) { const s = this.k[1] + 2 * this.k[2] * x; return unit(this.ex[0] + s * this.ey[0], this.ex[1] + s * this.ey[1]); }
  xy(px, py) { const dx = px - this.o[0], dy = py - this.o[1]; return [dx * this.ex[0] + dy * this.ex[1], dx * this.ey[0] + dy * this.ey[1]]; }
}

// least squares polynomial (numpy.polyfit): columns scaled to unit length, solved by Householder QR
export function polyfit(x, y, deg) {
  const m = x.length, nc = deg + 1, A = [];
  for (let j = 0; j < nc; j++) { const e = deg - j, col = new Float64Array(m); for (let i = 0; i < m; i++) col[i] = e === 0 ? 1 : e === 1 ? x[i] : x[i] * x[i]; A.push(col); }
  const scale = A.map(col => Math.sqrt(npSum(col.map(v => v * v))));
  A.forEach((col, j) => { for (let i = 0; i < m; i++) col[i] /= scale[j]; });
  const c = lstsq(A, Float64Array.from(y));
  return c.map((v, j) => v / scale[j]);
}
function lstsq(cols, b) {   // min |A c - b|, A given by columns; Householder QR
  const n = cols.length, m = b.length, A = cols.map(c => Float64Array.from(c)), rhs = Float64Array.from(b);
  for (let j = 0; j < n; j++) {
    let nrm = 0; for (let i = j; i < m; i++) nrm = hypot(nrm, A[j][i]);
    if (nrm === 0) continue;
    if (A[j][j] > 0) nrm = -nrm;
    for (let i = j; i < m; i++) A[j][i] /= -nrm;
    A[j][j] += 1;
    for (let k = j + 1; k < n; k++) { let s = 0; for (let i = j; i < m; i++) s += A[j][i] * A[k][i]; s = -s / A[j][j]; for (let i = j; i < m; i++) A[k][i] += s * A[j][i]; }
    { let s = 0; for (let i = j; i < m; i++) s += A[j][i] * rhs[i]; s = -s / A[j][j]; for (let i = j; i < m; i++) rhs[i] += s * A[j][i]; }
    A[j][j] = nrm;   // diagonal of R (the Householder vector's head is no longer needed)
  }
  const c = new Float64Array(n);
  for (let j = n - 1; j >= 0; j--) { let s = rhs[j]; for (let k = j + 1; k < n; k++) s -= A[k][j] * c[k]; c[j] = s / A[j][j]; }
  return c;
}

// where the two sides, extended toward the corner, first cross: [point, x on A, x on B] or null
function cross(A, B, reach) {
  if (A.line && B.line) {
    const den = A.ex[0] * B.ex[1] - A.ex[1] * B.ex[0];
    if (Math.abs(den) < 1e-9) return null;
    const w0 = B.o[0] - A.o[0], w1 = B.o[1] - A.o[1], xa = (w0 * B.ex[1] - w1 * B.ex[0]) / den, xb = (w0 * A.ex[1] - w1 * A.ex[0]) / den;
    return [[A.o[0] + xa * A.ex[0], A.o[1] + xa * A.ex[1]], xa, xb];
  }
  const h = 0.05, m = Math.trunc((reach + 1) / h) + 1;
  const xa = new Float64Array(m), xb = new Float64Array(m), pa = [], pb = [];
  for (let i = 0; i < m; i++) { xa[i] = A.x1 - 1.0 + i * h; xb[i] = B.x1 - 1.0 + i * h; pa.push(A.at(xa[i])); pb.push(B.at(xb[i])); }
  let best = null, bestSum = Infinity;
  for (let i = 0; i < m - 1 && i < bestSum; i++) {
    const a0x = pa[i][0], a0y = pa[i][1], rx = pa[i + 1][0] - a0x, ry = pa[i + 1][1] - a0y;
    for (let j = 0; j < m - 1 && i + j < bestSum; j++) {
      const b0x = pb[j][0], b0y = pb[j][1], sx = pb[j + 1][0] - b0x, sy = pb[j + 1][1] - b0y;
      const den = rx * sy - ry * sx, wx = b0x - a0x, wy = b0y - a0y;
      const t = (wx * sy - wy * sx) / den, u = (wx * ry - wy * rx) / den;
      if (Math.abs(den) > 1e-12 && t >= 0 && t <= 1 && u >= 0 && u <= 1) { bestSum = i + j; best = [i, j, t, u, a0x, a0y, rx, ry]; }
    }
  }
  if (!best) return null;
  const [i, j, t, u, a0x, a0y, rx, ry] = best;
  return [[a0x + t * rx, a0y + t * ry], xa[i] + t * h, xb[j] + u * h];
}

// radius of the rounding between two sides: [radius, rms distance of the samples between the sides' ends]
function fillet(bx_, by_, ax_, ay_, A, xa, B, xb, X, u, v, phi, rmax, ca, cb) {
  const nb = bx_.length, na = ax_.length;
  const ax = new Float64Array(nb), da = new Float64Array(nb), bx = new Float64Array(na), db = new Float64Array(na);
  for (let i = 0; i < nb; i++) { const [x, y] = A.xy(bx_[i], by_[i]); ax[i] = x; da[i] = Math.abs(y - A.y(x)); }
  for (let i = 0; i < na; i++) { const [x, y] = B.xy(ax_[i], ay_[i]); bx[i] = x; db[i] = Math.abs(y - B.y(x)); }
  const bis = unit(v[0] - u[0], v[1] - u[1]), tn = Math.tan(phi / 2), sn = Math.sin(phi / 2), cnt = nb + na;
  const ea = new Float64Array(nb), eb = new Float64Array(na);
  const err = (r, core) => {
    const t = r / tn, Cx = X[0] + bis[0] * (r / sn), Cy = X[1] + bis[1] * (r / sn);
    for (let i = 0; i < nb; i++) ea[i] = ax[i] <= xa - t ? da[i] : Math.abs(hypot(bx_[i] - Cx, by_[i] - Cy) - r);
    for (let i = 0; i < na; i++) eb[i] = bx[i] <= xb - t ? db[i] : Math.abs(hypot(ax_[i] - Cx, ay_[i] - Cy) - r);
    if (core && ca + cb === 0) return Math.sqrt((npSum(ea.map(e => e * e)) + npSum(eb.map(e => e * e))) / cnt);   // the corner sits exactly at the runs' ends
    if (core) return Math.sqrt((npSum(ea.subarray(nb - ca).map(e => e * e)) + npSum(eb.subarray(0, cb).map(e => e * e))) / (ca + cb));
    return (npSum(ea.map(e => e * e)) + npSum(eb.map(e => e * e))) / cnt;
  };
  const rs = linspace(0, rmax, 81); let i = 0, bi = Infinity;
  rs.forEach((r, q) => { const e = err(r); if (e < bi) { bi = e; i = q; } });
  const fine = linspace(rs[Math.max(i - 1, 0)], rs[Math.min(i + 1, 80)], 41); let j = 0, bj = Infinity;
  fine.forEach((r, q) => { const e = err(r); if (e < bj) { bj = e; j = q; } });
  return [fine[j], err(fine[j], true)];
}

// Corners of one outline as crossings of their sides (see reference/vector_tracer/core.py junctions for the
// fields). Positions are rounded as the reference rounds them.
// open: the outline is an open stretch with fixed ends (no wrap-around): a corner whose sides or rounding would
// need samples past either end is left as a plain corner. Closed outlines (open = false) are unchanged.
// withBends (PREP.bends, on in use): also corners at bends (bends() above), with the acceptance below; a corner
// whose sides meet exactly at the ends of two straight runs (gap 0) is kept. Off, the corners are exactly the
// Python reference's (test/trace.test.mjs checks that).
export function junctions(p, cor, lns, noise, open = false, withBends = PREP.bends, rmax = BEND_R) {
  const n = p.x.length, out = [];
  if (n * STEP < 12) return out;
  let oob = false;
  const P = open ? (i => { if (i < 0 || i >= n) { oob = true; i = Math.min(Math.max(i, 0), n - 1); } return [p.x[i], p.y[i]]; }) : (i => [p.x[mod(i, n)], p.y[mod(i, n)]]);
  const ls = (a, b) => { const L = mod(b - a, n), lo = Math.trunc(0.15 * L), hi = Math.trunc(0.85 * L); let sx = 0, sy = 0;
    for (let o = lo; o <= hi; o++) { const [x, y] = P(a + o); sx += x; sy += y; } return [sx / (hi - lo + 1), sy / (hi - lo + 1)]; };
  const runs = lns.map(([a, b, dx, dy]) => [a, b, ls(a, b), [dx, dy]]);
  const spots = [], used = new Set(), corSet = new Set(cor);
  // bends (run to curve, curve to curve, rounded at any size; withBends) that are not a corner found the old way
  // and not inside a straight run: one in the gap between two runs is that pair's corner, the others corners of their own
  const dist = (a, b) => open ? Math.abs(a - b) : Math.min(mod(a - b, n), mod(b - a, n));
  const bnd = !withBends ? [] : bends(p, open, rmax).filter(({ m, s }) => !cor.some(c => dist(c, m) <= s + 3) &&
    !runs.some(([a, b]) => mod(m - a, n) > 2 && mod(m - a, n) < mod(b - a, n) - 2 && (s <= BEND_S || mod(b - a, n) > s))), bused = new Set();
  // a short straight run inside a bend found at a wide scale (only when rmax is over the default) is a flat in the
  // rounding, not a side: it does not pair with its neighbours and is not taken as a side
  const swallowed = new Set();
  for (const { m, s } of bnd) if (s > BEND_S) runs.forEach(([a, b], k) => { if (mod(b - a, n) < s && mod(a - (m - s), n) <= 2 * s && mod(b - (m - s), n) <= 2 * s) swallowed.add(k); });
  // a corner or a bend on its own: the runs that end or start right at it are its sides (null: one run on both sides)
  const corSpot = c => { const ra = runs.findIndex(r => mod(c - r[1], n) <= 6), rb = runs.findIndex(r => mod(r[0] - c, n) <= 6); return ra >= 0 && ra === rb ? null : [c, ra, rb]; };
  const bendSpot = ({ m, s }) => { const reach = Math.max(6, s + 2), ra = runs.findIndex((r, k) => !swallowed.has(k) && mod(m - r[1], n) <= reach), rb = runs.findIndex((r, k) => !swallowed.has(k) && mod(r[0] - m, n) <= reach);
    return ra >= 0 && ra === rb ? null : [m, ra, rb, true]; };
  if (runs.length >= 2) {
    for (let i = 0; i < runs.length; i++) {
      if (open && i === runs.length - 1) break;
      const j = (i + 1) % runs.length, b = runs[i][1], a2 = runs[j][0], gap = mod(a2 - b, n);
      if (swallowed.has(i) || swallowed.has(j)) continue;
      const dot = runs[i][3][0] * runs[j][3][0] + runs[i][3][1] * runs[j][3][1];
      const turn = Math.acos(Math.max(-1.0, Math.min(1.0, dot))) * RAD2DEG;
      if (turn < JUNC_TURN || gap * STEP > Math.min(JUNC_GAP, 0.25 * n * STEP)) continue;
      const inside = cor.filter(c => mod(c - b, n) <= gap), ib = bnd.filter(x => mod(x.m - b + x.s, n) <= gap + 2 * x.s);
      if (inside.length + ib.length > 1) continue;
      if (ib.length && gap > 4 * ib[0].s + 8) continue;   // a curve and then a bend: not one rounding between the runs
      let m = inside.length ? inside[0] : null;
      if (m === null) {
        const A = Side.fromLine(runs[i][2], runs[i][3], P(b), 0), B = Side.fromLine(runs[j][2], [-runs[j][3][0], -runs[j][3][1]], P(a2), 0), cr = cross(A, B, 0);
        if (cr === null) continue;
        let bd = Infinity;
        for (let o = 0; o <= gap; o++) { const q = mod(b + o, n), d = hypot(p.x[q] - cr[0][0], p.y[q] - cr[0][1]); if (d < bd) { bd = d; m = q; } }
      }
      // if the two runs do not make this corner after all (their lines do not cross at it), each corner and bend in the
      // gap gets its own try, as below, instead of being lost
      const own = withBends ? [...inside.map(c => corSpot(c)), ...ib.map(x => bendSpot(x))].filter(Boolean) : [];   // off: as the reference (it loses them)
      spots.push(ib.length ? [m, i, j, true, own] : [m, i, j, false, own]); for (const c of inside) used.add(c); for (const x of ib) bused.add(x);
    }
  }
  for (const c of cor) { if (used.has(c)) continue; const sp = corSpot(c); if (sp) spots.push(sp); }
  for (const x of bnd) {
    if (bused.has(x) || spots.some(sp => dist(sp[0], x.m) <= x.s + 3)) continue;
    const sp = bendSpot(x); if (sp) spots.push(sp);
  }
  const bendAt = new Set(spots.filter(sp => sp[3]).map(sp => sp[0]));
  const others = [...new Set([...cor, ...spots.map(s => s[0])])].sort((a, b) => a - b);
  spots.sort((A, B) => A[0] - B[0] || A[1] - B[1] || A[2] - B[2]);
  // spots that failed as a pair's corner hand their corners and bends on (queued after the others)
  let handed = false;
  const queue = spots.slice(), retry = sp => { for (const o of sp[4] || []) { queue.push(o); if (o[3]) bendAt.add(o[0]); handed = true; } };
  for (let qi = 0; qi < queue.length; qi++) {
    const sp = queue[qi], [m, ra, rb] = sp;
    const c0 = corSet.has(m) ? m : -1;
    const oth = others.filter(o => o !== m);
    const room = [oth.length ? Math.min(...oth.map(o => mod(m - o, n))) : n, oth.length ? Math.min(...oth.map(o => mod(o - m, n))) : n];
    if (open) { room[0] = Math.min(room[0], m); room[1] = Math.min(room[1], n - 1 - m); oob = false; }
    const side = (run, sgn, g) => {
      if (run >= 0) {
        const [a, b, cc, d] = runs[run];
        return Side.fromLine(cc, sgn < 0 ? d : [-d[0], -d[1]], P(sgn < 0 ? b : a), mod(b - a, n) * STEP);
      }
      const lim = Math.min(60, room[sgn < 0 ? 0 : 1] - g - 2, fdiv(n, 3)); let W = 10, best = null;
      while (W <= lim) {
        const qx = new Float64Array(W + 1), qy = new Float64Array(W + 1);
        for (let o = 0; o <= W; o++) { const [x, y] = P(m + sgn * (g + W - o)); qx[o] = x; qy[o] = y; }
        const s = Side.fromPts(qx, qy);
        if (best !== null && s.res > Math.max(1.5 * noise, 1.3 * best.res)) break;
        best = s; W += 6;
      }
      return best;
    };
    let g = 4, J = null;
    for (let iter = 0; iter < 4; iter++) {
      const A = side(ra, -1, g), B = side(rb, +1, g);
      if (A === null || B === null) { J = null; break; }
      let gA = ra >= 0 ? mod(m - runs[ra][1], n) : g, gB = rb >= 0 ? mod(runs[rb][0] - m, n) : g;
      // how far the sides are carried on past their ends to find where they cross: as far as the longer one is long
      // (carried further than that, a side says little about where it goes). The reference looks 12 px, whatever the
      // sizes: at a thin tip with a wide rounding the crossing lay just past that, so the corner was found on one of
      // the cat's inner ears and not on its mirror image, where a straight run happened to stand in for the side.
      const cr = cross(A, B, withBends ? Math.max(A.length, B.length) : 12.0);
      if (cr === null) { J = null; break; }
      const [X, xa, xb] = cr, u = A.dir(xa), bd = B.dir(xb), v = [-bd[0], -bd[1]];
      const phi = Math.acos(Math.max(-1.0, Math.min(1.0, -u[0] * v[0] + -u[1] * v[1])));
      if (phi < 3 * DEG || phi > (180 - (withBends ? BEND_TURN : JUNC_TURN)) * DEG || xa < A.x1 - 1 || xb < B.x1 - 1) { J = null; break; }
      const Z = Math.trunc(Math.min(Math.max(gA, gB) + 16, fdiv(n, 4)));
      let m2 = -1, bdist = Infinity;
      for (let o = -Math.max(gA, 6); o <= Math.max(gB, 6); o++) { const q = mod(m + o, n), d = hypot(p.x[q] - X[0], p.y[q] - X[1]); if (d < bdist) { bdist = d; m2 = q; } }
      // a tie keeps the sample it started from: at a right angle along the pixel grid the two samples either side of
      // the corner are equally near it, and moving to the other one leaves a side with less than no room (the corner
      // was then dropped, or kept, by the last bit of a float)
      if (withBends && hypot(p.x[m] - X[0], p.y[m] - X[1]) <= bdist + 1e-9) m2 = m;
      const sh = mod(m2 - m + fdiv(n, 2), n) - fdiv(n, 2); gA += sh; gB -= sh;
      if (gA < (withBends ? 0 : 1) || gB < (withBends ? 0 : 1)) { J = null; break; }
      const bx = new Float64Array(Z), by = new Float64Array(Z), afx = new Float64Array(Z), afy = new Float64Array(Z);
      for (let o = 0; o < Z; o++) { [bx[o], by[o]] = P(m2 - (Z - o)); [afx[o], afy[o]] = P(m2 + 1 + o); }
      const [r, res] = fillet(bx, by, afx, afy, A, xa, B, xb, X, u, v, phi, Z * STEP * Math.tan(phi / 2), Math.min(gA, Z), Math.min(gB, Z));
      const t = r / Math.tan(phi / 2);
      A.far = ra >= 0 ? fdiv(mod(m2 - runs[ra][0], n), 2) : gA + Math.trunc(A.length / STEP);
      B.far = rb >= 0 ? fdiv(mod(runs[rb][1] - m2, n), 2) : gB + Math.trunc(B.length / STEP);
      J = { X, u, v, r, res, t, phi, A, B, xa, xb, Z, m: m2 };
      const g2 = Math.trunc(Math.min(16, Math.max(4, Math.ceil(1.3 * t / STEP) + 1)));
      if ((ra >= 0 && rb >= 0) || g2 === g) break;
      g = g2;
    }
    if (J === null || oob) { retry(sp); continue; }
    const { A, B, X, r, t, Z, m: mm } = J;
    // acceptance. The reference's: the rounding takes at most half of either side, and the rounding fits a circle
    // within 1.75x noise. With bends: a corner found at a bend may take up to BEND_ROOM of the outline to the next
    // corner (a short cap between two rounded corners is mostly rounding), the fit may miss by 2.5x noise (a
    // crescent's tip), and a rounding wider than rmax px is a curve, not a corner, however it was found. A corner found
    // by its turn whose rounding is clearly not sharp is kept rounded even where the rounding is no circle (the fillet
    // is drawn from the dots), where it has no other try left: turned away, it would be drawn sharp (the airplane's
    // hooked wing tip at 1.5x)
    const len = Math.min(A.length, B.length);
    if (withBends ? r > rmax || t > (bendAt.has(m) ? Math.min(BEND_ROOM * Math.min(...room) * STEP, 2 * len) : 0.5 * len) || (J.res > Math.max(BEND_RES * noise, 0.1 * r) && (c0 < 0 || isSharp(r, J.phi, noise, true) || (sp[4] || []).length))
      : t > 0.5 * len || J.res > Math.max(1.75 * noise, 0.06 * r)) { retry(sp); continue; }
    // two straight runs with a rounding between them wider than the shorter run is long, where no sharp turn and
    // no bend was found: a curve that happens to hold a short straight piece, not a corner (the neck under the cat's
    // nose: a 36 degree turn with a 7.6 px rounding beside a 5.5 px run, on one side only)
    if (withBends && ra >= 0 && rb >= 0 && c0 < 0 && !bendAt.has(m) && r > len) { retry(sp); continue; }
    const tol = Math.max(0.15, noise), k0 = Math.max(1, Math.ceil(t / STEP) - 1), k1 = Math.ceil(1.5 * t / STEP) + 2, dv = [];
    for (const [S, xc, sgn] of [[A, J.xa, -1], [B, J.xb, 1]]) {
      const on = [];
      for (let o = 1; o <= Z; o++) { const q = mod(mm + sgn * o, n), [x, y] = S.xy(p.x[q], p.y[q]); on.push(Math.abs(y - S.y(x)) <= tol && x <= xc); }
      let k = on.length; for (let i = 0; i < on.length - 3; i++) if (on[i] && on[i + 1] && on[i + 2] && on[i + 3]) { k = i; break; }
      dv.push(Math.trunc(Math.min(Math.max(k + 1, k0), k1)));
    }
    const [kA, kB] = dv;
    const along = (S, xc, sgn, kk) => {
      const reach = Math.min(Math.trunc(Math.min(Math.max(rint(0.5 * t / STEP), 2), 8)), S.far - kk);
      if (reach < 0) return null;
      const pos = [], d = [];
      for (let o = 0; o <= reach; o++) {
        const q = mod(mm + sgn * (kk + o), n), x = Math.min(S.xy(p.x[q], p.y[q])[0], xc), at = S.at(x), dr = S.dir(x);
        pos.push([npRound(at[0], 2), npRound(at[1], 2)]); d.push([dr[0] * -sgn, dr[1] * -sgn]);
      }
      return [pos, d];
    };
    const sA = along(A, J.xa, -1, kA), sB = along(B, J.xb, 1, kB);
    if (sA === null || sB === null) { retry(sp); continue; }
    const [pa, da] = sA, [pb, db] = sB;
    const xa0 = A.xy(pa[0][0], pa[0][1])[0], xb0 = B.xy(pb[0][0], pb[0][1])[0], zp = [];
    for (let o = 1; o < kA; o++) zp.push(A.at(xa0 + (J.xa - xa0) * o / kA));
    zp.push(X);
    for (let o = 1; o < kB; o++) zp.push(B.at(J.xb + (xb0 - J.xb) * o / kB));
    const qx = new Float64Array(kA + kB + 1), qy = new Float64Array(kA + kB + 1);
    for (let o = 0; o <= kA + kB; o++) { const q = mod(mm - kA + o, n); qx[o] = p.x[q]; qy[o] = p.y[q]; }
    qx[0] = pa[0][0]; qy[0] = pa[0][1]; qx[kA + kB] = pb[0][0]; qy[kA + kB] = pb[0][1];
    if (oob) { retry(sp); continue; }
    const one = fitSq(qx, qy, da[0], [-db[0][0], -db[0][1]])[2] <= Math.max(0.3, 2 * noise);
    const r5 = w => [pyRound(w[0], 5), pyRound(w[1], 5)];
    out.push({ one, m: mm, x: pyRound(X[0], 2), y: pyRound(X[1], 2), u: r5(J.u), v: r5(J.v), r: pyRound(r, 2),
      sharp: isSharp(r, J.phi, noise, withBends), c: c0, la: ra, lb: rb, ka: kA, kb: kB,
      sa: pa, da: da.map(r5), sb: pb, db: db.map(r5), zp: zp.map(q => [npRound(q[0], 2), npRound(q[1], 2)]) });
  }
  if (handed) out.sort((a, b) => a.m - b.m);
  const bad = new Set();
  for (let i = 0; i < out.length; i++) {
    if (open && i === out.length - 1) break;
    const a = out[i], b = out[(i + 1) % out.length];
    if (out.length > 1 && mod(b.m - a.m, n) <= a.kb + a.sb.length + b.ka + b.sa.length) { bad.add(i); bad.add((i + 1) % out.length); }
  }
  return out.filter((_, i) => !bad.has(i));
}

// ---------------------------------------------------------------- one outline, end to end
// pts: border pixels (x, y interleaved) already in source px. Returns the prepared outline.
export function prepare(pts, cang = CORNER_ANGLE) {
  const p = round2(smooth(resample(pts)));
  const cor = corners(p, cang);
  const ell = ellipse(p, cor, []);
  const lns = ell ? [] : lines(p, cor);
  return { p, corners: cor, ell, lines: lns, cand: candidates(p, cor, lns) };
}

// ---------------------------------------------------------------- open stretches
// A stretch is part of an outline between two fixed ends (where three or more colors meet). The same steps as
// for a closed outline, without wrap-around: samples run from the first end to the last, smoothing keeps the
// ends where they are, and corners, straight runs and candidates are looked for between the ends only.

// samples evenly spaced along an open polyline (spacing as near STEP as fits a whole number), both ends exact
export function resampleOpen(pts) {
  const m = pts.length / 2, d = new Float64Array(m);
  for (let i = 1; i < m; i++) d[i] = d[i - 1] + hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
  const L = d[m - 1], cnt = Math.max(2, Math.round(L / STEP) + 1), h = L / (cnt - 1), x = new Float64Array(cnt), y = new Float64Array(cnt);
  let j = 0;
  for (let k = 0; k < cnt; k++) {
    const s = k === cnt - 1 ? L : k * h;
    while (j < m - 2 && d[j + 1] <= s) j++;
    const seg = d[j + 1] - d[j], t = seg > 0 ? Math.min(Math.max((s - d[j]) / seg, 0), 1) : 0;
    x[k] = pts[2 * j] + t * (pts[2 * j + 2] - pts[2 * j]); y[k] = pts[2 * j + 1] + t * (pts[2 * j + 3] - pts[2 * j + 1]);
  }
  x[0] = pts[0]; y[0] = pts[1]; x[cnt - 1] = pts[2 * m - 2]; y[cnt - 1] = pts[2 * m - 1];
  return { x, y };
}
// Gaussian smoothing along an open stretch: past each end the stretch is mirrored through the end point, so the
// ends stay put and a straight run stays straight up to them
export function smoothOpen(p, sig = SMOOTH_SIG) {
  const r = Math.trunc(3 * sig) + 1, w = new Float64Array(2 * r + 1);
  for (let t = -r; t <= r; t++) w[t + r] = sig === SMOOTH_SIG ? SMOOTH_TAPS[Math.abs(t)] : Math.exp(-(t * t) / (2 * (sig * sig)));
  const ws = npSum(w); for (let i = 0; i < w.length; i++) w[i] /= ws;
  const n = p.x.length, x = new Float64Array(n), y = new Float64Array(n), cl = i => Math.min(Math.max(i, 0), n - 1);
  const at = (a, q) => q < 0 ? 2 * a[0] - a[cl(-q)] : q > n - 1 ? 2 * a[n - 1] - a[cl(2 * (n - 1) - q)] : a[q];
  for (let i = 0; i < n; i++) { let ax = 0, ay = 0; for (let k = -r; k <= r; k++) { ax += at(p.x, i + k) * w[k + r]; ay += at(p.y, i + k) * w[k + r]; } x[i] = ax; y[i] = ay; }
  x[0] = p.x[0]; y[0] = p.y[0]; x[n - 1] = p.x[n - 1]; y[n - 1] = p.y[n - 1];
  return { x, y };
}
export function cornersOpen(p, cang = CORNER_ANGLE) {
  const n = p.x.length, k = Math.max(2, Math.trunc(1.5 / STEP)), ang = new Float64Array(n);
  for (let i = k; i < n - k; i++) {
    const v1x = p.x[i] - p.x[i - k], v1y = p.y[i] - p.y[i - k], v2x = p.x[i + k] - p.x[i], v2y = p.y[i + k] - p.y[i];
    ang[i] = Math.abs(Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y)) * RAD2DEG;
  }
  const cor = [];
  for (let i = k + 1; i < n - k - 1; i++) if (ang[i] >= cang && ang[i] >= ang[i - 1] && ang[i] >= ang[i + 1]) cor.push(i);
  const order = cor.slice().sort((A, B) => (ang[B] - ang[A]) || (A - B)), keep = [];
  for (const i of order) if (keep.every(j => Math.abs(i - j) > k)) keep.push(i);
  return keep.sort((a, b) => a - b);
}
export function linesOpen(p, cor) {
  const n = p.x.length;
  if (n * STEP < LINE_MIN) return [];
  const dev = (i, L) => {   // largest distance of samples i..i+L from their chord, over the part inside the stretch
    const s = Math.max(i, 0), e = Math.min(i + L, n - 1); if (e - s < 2) return NaN;
    const ax = p.x[s], ay = p.y[s], vx = p.x[e] - ax, vy = p.y[e] - ay, ln = hypot(vx, vy);
    if (ln < 1e-9) return 9.0;
    let mx = 0; for (let q = s; q <= e; q++) { const v = Math.abs((p.x[q] - ax) * vy - (p.y[q] - ay) * vx); if (v > mx) mx = v; }
    return mx / ln;
  };
  const lmin = Math.trunc(LINE_MIN / STEP), reach = new Int32Array(n);
  for (let i = 0; i + lmin < n; i++) {
    if (!(dev(i, lmin) < LINE_TOL)) continue;
    let lo = lmin, hi = n - 1 - i;
    while (lo < hi) { const mid = fdiv(lo + hi + 1, 2); if (dev(i, mid) < LINE_TOL) lo = mid; else hi = mid - 1; }
    reach[i] = lo;
  }
  const used = new Uint8Array(n), out = [];
  const order = Array.from(reach.keys()).sort((a, b) => (reach[b] - reach[a]) || (a - b));
  const anyUsed = (a, b) => { for (let q = a; q <= b; q++) if (used[q]) return true; return false; };
  for (const i of order) {
    const L = reach[i];
    if (L < lmin) break;
    if (anyUsed(i, i + L)) continue;
    const e = Math.max(Math.trunc(3 / STEP), Math.trunc(0.15 * L));
    const m0 = i + Math.trunc(0.15 * L), m1 = i + Math.trunc(0.85 * L), cnt = m1 - m0 + 1;
    let cx = 0, cy = 0; for (let q = m0; q <= m1; q++) { cx += p.x[q]; cy += p.y[q]; } cx /= cnt; cy /= cnt;
    let [dx, dy] = principal(m0 - n, m1 - n, cx, cy, q => p.x[q], q => p.y[q], n);
    if (dx * (p.x[m1] - p.x[m0]) + dy * (p.y[m1] - p.y[m0]) < 0) { dx = -dx; dy = -dy; }
    const off = k => Math.abs((p.x[k] - cx) * dy - (p.y[k] - cy) * dx);
    let a = m0, b = m1;
    while (a > Math.max(i - e, 0) && off(a - 1) < LINE_EDGE) a--;
    while (b < Math.min(i + L + e, n - 1) && off(b + 1) < LINE_EDGE) b++;
    if ((b - a) * STEP < LINE_MIN || anyUsed(a, b)) continue;
    // a stroke must bend away sharply at an end that is not an end of the stretch (the ends are meeting points)
    const Lt = b - a, s0 = dev(a, Lt), h = fdiv(Lt, 2), sides = [];
    if (a - h >= 0) sides.push(dev(a - h, Lt)); if (a + Lt - h + Lt <= n - 1) sides.push(dev(a + Lt - h, Lt));
    if (a > 1 && b < n - 2 && !sides.length) continue;
    const side = sides.length ? Math.min(...sides) : Infinity;
    if (side < LINE_TOL || s0 > 0.4 * side) continue;
    for (let q = a; q <= b; q++) used[q] = 1;
    out.push([a, b, pyRound(dx, 5), pyRound(dy, 5)]);
  }
  for (const ln of out) for (const j of [0, 1]) { for (const c of cor) if (Math.abs(ln[j] - c) <= 1) ln[j] = c; if (ln[j] <= 1) ln[j] = 0; if (ln[j] >= n - 2) ln[j] = n - 1; }
  return out.filter(l => l[0] < l[1]).sort((A, B) => A[0] - B[0] || A[1] - B[1]);
}
export function candidatesOpen(p, cor, lns) {
  const n = p.x.length, w = 6, detail = new Uint8Array(n), cl = i => Math.min(Math.max(i, 0), n - 1);
  for (let i = 0; i < n; i++) {
    const a = cl(i - w), b = cl(i + w);
    const ax = p.x[i] - p.x[a], ay = p.y[i] - p.y[a], bx = p.x[b] - p.x[i], by = p.y[b] - p.y[i];
    detail[i] = a < i && i < b && (ax * bx + ay * by) < 0.9781476 * (hypot(ax, ay) * hypot(bx, by)) ? 1 : 0;
  }
  const G = Math.trunc(Math.min(16, Math.max(4, 2 * rint(n * STEP / 400))));
  const out = new Set(); let i = 0;
  while (i < n) { out.add(i); i += detail[i] ? 2 : G; }
  const w2 = 16, cr = new Float64Array(n), bend = new Uint8Array(n);
  for (let i = w2; i < n - w2; i++) {
    const ax = p.x[i] - p.x[i - w2], ay = p.y[i] - p.y[i - w2], bx = p.x[i + w2] - p.x[i], by = p.y[i + w2] - p.y[i];
    cr[i] = ax * by - ay * bx; bend[i] = Math.abs(cr[i]) > 0.1045 * (hypot(ax, ay) * hypot(bx, by)) ? 1 : 0;
  }
  for (let i = 2 * w2 + 1; i < n - 2 * w2; i++) if (cr[i - 1] * cr[i] < 0 && bend[i - w2] && bend[i + w2]) out.add(i);
  const keep = new Set([0, n - 1, ...cor]); for (const l of lns) { keep.add(l[0]); keep.add(l[1]); }
  const res = new Set();
  for (const q of out) { let ok = true; for (const c of keep) if (Math.abs(q - c) <= 1) { ok = false; break; } if (ok) res.add(q); }
  for (const c of keep) res.add(c);
  return [...res].sort((a, b) => a - b);
}
// direction of travel at the start of samples (or, with end = true, leaving the last sample backwards): a
// quadratic fitted through the first few px, differentiated at the end. The end sample itself is left out of the
// fit (a meeting point merged from two can sit half a pixel off the lines through it), so it only anchors s = 0.
export function endDirection(p, end = false) {
  const n = p.x.length, m = Math.min(n - 1, 16, Math.max(6, Math.floor((n - 1) / 2))), q0 = m >= 8 ? 2 : 1, X = q => end ? p.x[n - 1 - q] : p.x[q], Y = q => end ? p.y[n - 1 - q] : p.y[q];
  if (m < 5) return unit(X(m) - X(0), Y(m) - Y(0));
  let s = 0; const S = [0]; for (let q = 1; q <= m; q++) { s += hypot(X(q) - X(q - 1), Y(q) - Y(q - 1)); S.push(s); }
  // least squares v(s) = a + b s + c s^2 over samples q0..m (the first px or so left out), for x and y: normal equations, 3 x 3
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (let q = q0; q <= m; q++) { const f = [1, S[q], S[q] * S[q]]; for (let i = 0; i < 3; i++) { bx[i] += f[i] * X(q); by[i] += f[i] * Y(q); for (let j = 0; j < 3; j++) A[i][j] += f[i] * f[j]; } }
  const solve = rhs => { const M = A.map((r, i) => [...r, rhs[i]]);
    for (let c = 0; c < 3; c++) { let piv = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r; [M[c], M[piv]] = [M[piv], M[c]];
      if (Math.abs(M[c][c]) < 1e-12) return null; for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; } }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]]; };
  const cx = solve(bx), cy = solve(by);
  if (!cx || !cy) return unit(X(m) - X(0), Y(m) - Y(0));
  return unit(cx[1], cy[1]);
}
// one open stretch, end to end: pts are the polyline (x, y interleaved, source px) from one fixed end to the other
export function prepareOpen(pts, cang = CORNER_ANGLE) {
  const p = round2(smoothOpen(resampleOpen(pts)));
  const cor = cornersOpen(p, cang), lns = linesOpen(p, cor);
  return { p, corners: cor, ell: null, lines: lns, cand: candidatesOpen(p, cor, lns), open: true };
}
