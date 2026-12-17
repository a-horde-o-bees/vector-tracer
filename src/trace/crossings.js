// Lines that run on through a meeting point. Where two curves of a drawing cross (a wing's edge over a body's
// outline) or one ends on another, the map has a meeting point, and each curve is cut there into lines that are
// fitted one by one. A curve that carries on through should come out of the meeting point in one piece: the same
// direction on both sides, and the meeting point on the curve itself.
//
// The pixels at a meeting point blend three or four colors, so the traced edges are bent for a pixel or two around
// it and their directions there cannot be trusted. Each side is read further out instead: a straight line, or else a
// quadratic, in arc length through its samples from SKIP px out to REACH (less where the line turns a corner sooner,
// see readOf), carried back to the point. Two lines continue each other when those directions are opposite within
// THROUGH_DEG; a corner is far outside that (47 degrees and up on the bee, against 0 to 15 for curves that carry
// on). A fit across both sides together gives the shared direction and where the curve passes the point.
//
//   pairUp     - which of the lines at a meeting point continue each other
//   crossingAt - two meeting points a short line apart that are one crossing smeared out (the blend split it):
//                merged when the four lines leaving them pair up into two curves that cross
//   bridge     - a curve that runs on through two meeting points a short line apart (one line leaves it at each,
//                as where a wing's edge and a body's edge both end on an outline a pixel or two apart): the short
//                line is too short to be read itself, so the lines either side of it are read and fitted together
//   onThrough  - a line too short to be read (BRIDGE_LEN or less, ending on another meeting point) read on through
//                that point along the line there that carries on in its direction
//   sideFit    - a side read for as long as it runs smoothly (all of it if it does), by distance to the curve (fitCurve),
//                from where its dots are clean (cleanFrom): what src/trace/shallow.js carries across a gap
//   placeAt    - the meeting point moved onto the curves that run through it: where two cross, where one line ends
//                on the one curve that runs through (that line carried on to it), or else the nearest point of it
export const SKIP = 2;            // px next to a meeting point left out: the blend bends the traced edge there
export const REACH = 12;          // px of each line read past that, for the way it leaves the point (and at least this either side of a gap)
export const REACHES = [REACH, 8, 6]; // read out to the first of these the line keeps smooth over
export const FIT_PX = 0.3;        // ... within this of a straight line or quadratic (a pixel staircase strays about 0.2)
export const MIN_SPAN = 3;        // a side needs this much (px) between SKIP and REACH to be read at all
export const THROUGH_DEG = 20;    // sides whose directions are opposite within this continue each other
export const CROSS_LEN = 4;       // a line no longer than this (px) between two meeting points may be one crossing
export const CROSS_DEG = 20;      // two curves crossing at less than this are not taken as a crossing
export const MOVE_PX = 2;         // a meeting point is moved onto its curves by no more than this
export const BRIDGE_LEN = 10;     // a line no longer than this (px) is read on through, or bridged by its curve
const DEG = Math.PI / 180;

const unit = (x, y) => { const l = Math.hypot(x, y); return l > 1e-12 ? [x / l, y / l] : [1, 0]; };

// How far a side is read, longest first: all there is of it (avail px), then each time two thirds of the last, down
// to least. A side is read over the longest of these it keeps to one simple curve over, so how far is set by the
// side itself, where it bends or ends, and not by a distance in pixels; least is as little as can still say which
// way a side goes through the noise of its pixels (that is in pixels: the noise is).
export function reachesOf(avail, least) { const o = []; for (let r = avail; r > least; r /= 1.5) o.push(r); o.push(least); return o; }
const extent = (S, skip) => S.length ? S[S.length - 1][0] - skip : 0;

// A line leaving a meeting point at c, as samples [s, x, y] every 0.25 px out to reach (all of it unless given), s measured from c (along it).
// pts: [[x, y], ...] starting at (or next to) the meeting point. The line's far end is a meeting point too (or the
// line closes on itself), so the last SKIP px of it are left out as well.
// blend: for a meeting point merged from several that lay apart, where they lay: the blend spreads around each of
// them, so samples within SKIP of any are left out too.
export function outward(c, pts, blend = [], reach = Infinity) {
  let total = Math.hypot(pts[0][0] - c[0], pts[0][1] - c[1]);
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const out = [], stop = Math.min(reach, total - SKIP); let s = Math.hypot(pts[0][0] - c[0], pts[0][1] - c[1]);
  out.push([s, pts[0][0], pts[0][1]]);
  for (let i = 1; i < pts.length && s <= stop; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 0.25));
    for (let j = 1; j <= n; j++) { const t = j / n; if (s + t * L <= stop) out.push([s + t * L, a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
    s += L;
  }
  return blend.length > 1 ? out.filter(([, x, y], i) => i === 0 || blend.every(b => Math.hypot(x - b[0], y - b[1]) >= SKIP)) : out;
}

// Least squares x(s), y(s) = c0 + c1 s + c2 s^2.
// deg 1: a straight line (c2 = 0).
function quad(S, deg = 2) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (const [s, x, y] of S) { const f = [1, s, deg > 1 ? s * s : 0]; for (let i = 0; i < 3; i++) { bx[i] += f[i] * x; by[i] += f[i] * y; for (let j = 0; j < 3; j++) A[i][j] += f[i] * f[j]; } }
  if (deg < 2) A[2][2] = 1;
  const solve = b => {
    const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < 3; c++) {
      let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; }
    }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
  };
  const cx = solve(bx), cy = solve(by);
  return cx && cy ? { cx, cy } : null;
}
// Least squares x(u), y(u) of degree deg (1 to 3) through samples [u, x, y]. Returns { at(u), d(u) (derivative) }.
export function polyfit(S, deg) {
  let lo = Infinity, hi = -Infinity; for (const [u] of S) { if (u < lo) lo = u; if (u > hi) hi = u; }
  const mid = (lo + hi) / 2, half = Math.max((hi - lo) / 2, 1e-9), n = deg + 1;
  const A = Array.from({ length: n }, () => new Array(n).fill(0)), bx = new Array(n).fill(0), by = new Array(n).fill(0), f = new Array(n);
  for (const [u, x, y] of S) { const t = (u - mid) / half; f[0] = 1; for (let i = 1; i < n; i++) f[i] = f[i - 1] * t;
    for (let i = 0; i < n; i++) { bx[i] += f[i] * x; by[i] += f[i] * y; for (let j = 0; j < n; j++) A[i][j] += f[i] * f[j]; } }
  const M = A.map((r, i) => [...r, bx[i], by[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) { const g = M[r][c] / M[c][c]; for (let k = c; k < n + 2; k++) M[r][k] -= g * M[c][k]; }
  }
  const cx = M.map((r, i) => r[n] / r[i]), cy = M.map((r, i) => r[n + 1] / r[i]);
  const ev = (c, t) => { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * t + c[i]; return v; };
  const dv = (c, t) => { let v = 0; for (let i = n - 1; i >= 1; i--) v = v * t + i * c[i]; return v / half; };
  return { at: u => { const t = (u - mid) / half; return [ev(cx, t), ev(cy, t)]; }, d: u => { const t = (u - mid) / half; return [dv(cx, t), dv(cy, t)]; } };
}
const worst = (f, U) => { let m = 0; for (const [u, x, y] of U) { const p = f.at(u), e = Math.hypot(p[0] - x, p[1] - y); if (e > m) m = e; } return m; };
// a long stretch of clean dots lies about 0.13 px (rms) off its true curve and now and then 0.5 px, so a long fit is
// held to its rms, with a looser hold on the worst dot
export const FIT_RMS = 0.17, FIT_WORST = 0.6;
const fits = (f, U) => { let m = 0, q = 0; for (const [u, x, y] of U) { const p = f.at(u), e = Math.hypot(p[0] - x, p[1] - y); if (e > m) m = e; q += e * e; } return m <= FIT_WORST && Math.sqrt(q / U.length) <= FIT_RMS; };

const rmsOf = (f, U) => { let q = 0; for (const [u, x, y] of U) { const p = f.at(u); q += (p[0] - x) * (p[0] - x) + (p[1] - y) * (p[1] - y); } return Math.sqrt(q / U.length); };
export const SPAN_GAPS = 4;    // a curve across a gap is read up to this many gap lengths either side (REACH at least)
export const SAME_RMS = 1.1;   // a simpler curve is taken when its rms is within this of the cubic's

// polyfit, then each sample slid to the nearest point of the curve and the curve fitted again (REFIT times), so the
// fit is by distance to the curve and not by where a sample lies along its pixel staircase (41% longer on a diagonal
// than its true length). S is changed in place (its u's). Returns the fit, or null.
export const REFIT = 6;
export function fitCurve(S, deg) {
  let f = polyfit(S, deg);
  for (let it = 0; f && it < REFIT; it++) {
    for (const q of S) { const p = f.at(q[0]), d = f.d(q[0]), dd = d[0] * d[0] + d[1] * d[1]; if (dd < 1e-12) continue;
      q[0] += Math.max(-2, Math.min(2, ((q[1] - p[0]) * d[0] + (q[2] - p[1]) * d[1]) / dd)); }
    f = polyfit(S, deg);
  }
  return f;
}

// Where the clean part of a side starts (px along it from the meeting point): past the blend, which at a shallow
// meeting reaches further than SKIP (the lost tip of the wedge between two curves is capped off across it). The
// first of CLEAN from which the next CLEAN_RUN px keep to a straight line or quadratic; SKIP if none does (the line
// turns a corner there, or is short).
export const CLEAN = [SKIP, 3, 4, 5, 6, 8], CLEAN_RUN = 10;
export function cleanFrom(S) {
  for (const k of CLEAN) {
    const U = S.filter(([s]) => s >= k && s <= k + CLEAN_RUN); if (U.length < 8 || U[U.length - 1][0] - U[0][0] < MIN_SPAN + 2) break;
    for (const deg of [1, 2]) { const f = polyfit(U, deg); if (f && worst(f, U) <= FIT_PX) return k; }
  }
  return SKIP;
}

// A side read for as long as it runs smoothly: from skip px out to the longest reach (reachesOf) over which a curve of
// degree 1, 2 or 3 fits (FIT_RMS, FIT_WORST). Returns { P, T (where the clean dots start, and the direction there,
// unit, pointing back toward the meeting point), at, d, u (the curve and its parameter at P; it grows outward, about
// a px per px), deg, reach } or null.
export const LEAST = 8;
export function sideFit(S, skip = SKIP) {
  let lastN = -1;
  for (const r of reachesOf(extent(S, skip), LEAST)) {
    const U = S.filter(([s]) => s >= skip && s <= skip + r); if (U.length < 8 || U[U.length - 1][0] - U[0][0] < MIN_SPAN + 2) return null;
    if (U.length === lastN) continue; lastN = U.length;   // the side is shorter than the last reach
    for (const deg of [1, 2, 3]) { const V = U.map(q => q.slice()), f = fitCurve(V, deg); if (!f || !fits(f, V)) continue;
      const u = V[0][0], d = f.d(u), l = Math.hypot(d[0], d[1]) || 1; return { P: f.at(u), T: [-d[0] / l, -d[1] / l], at: f.at, d: f.d, u, deg, reach: r }; }
  }
  return null;
}

// A side read close in, to be carried on a few px past its clean dots (to a corner): from skip px out to REACH (8
// if that does not fit), as a straight line, or a quadratic where that is closer to the dots. A longer read or a
// cubic would follow the dots as well and point worse at the near end, where a bend further along tilts it.
// (Still a distance in pixels: read over all of the side, as sideFit is, a fit that keeps close to the dots on the
// whole can still point a few degrees off at the near end, and the corner moves with it. See docs/NOTES.md.)
// short: the side is all there is between two corners; what there is of it (SHORT_SPAN px at least) is read as a
// straight line when it is too short for more. Returns as sideFit does, or null.
export const SHORT_SPAN = 1.5;
export const NEAR_REACHES = [REACH, 8];
export function nearFit(S, skip = SKIP, short = false) {
  for (const r of NEAR_REACHES) {
    const U = S.filter(([s]) => s >= skip && s <= skip + r), span = U.length ? U[U.length - 1][0] - U[0][0] : 0, full = U.length >= 8 && span >= MIN_SPAN + 2;
    if (!full && !(short && U.length >= 6 && span >= SHORT_SPAN)) return null;
    const tries = (full ? [1, 2] : [1]).map(deg => { const V = U.map(q => q.slice()), f = fitCurve(V, deg); return f && { f, V, deg, rms: rmsOf(f, V) }; }), top = tries[tries.length - 1];
    if (!top || !fits(top.f, top.V)) continue;
    const t = tries[0] && fits(tries[0].f, tries[0].V) && tries[0].rms <= top.rms * SAME_RMS + 0.005 ? tries[0] : top;
    const u = t.V[0][0], d = t.f.d(u), l = Math.hypot(d[0], d[1]) || 1; return { P: t.f.at(u), T: [-d[0] / l, -d[1] / l], at: t.f.at, d: t.f.d, u, deg: t.deg, reach: r };
  }
  return null;
}

// One curve through the clean dots either side of a gap: S1 and S2 are the two sides (as from `outward`, each
// measured from its own meeting point), read from skip1 and skip2 px out to the longest reach (reachesOf) over which one
// curve of degree 1, 2 or 3 fits both together (FIT_RMS, FIT_WORST). The gap itself has no dots: the curve is held
// by what lies either side of it. Returns { at, d (the curve and its derivative), u1, u2 (its parameter where each
// side's clean dots start; it runs from side 1 to side 2, about a px per px), deg, reach } or null.
export function spanFit(S1, skip1, S2, skip2) {
  const part = (S, skip, r) => S.filter(([s]) => s >= skip && s <= skip + r), ok = U => U.length >= 8 && U[U.length - 1][0] - U[0][0] >= MIN_SPAN + 2;
  // no further out than the gap asks for: a few px of gap is held well by 12 px either side, and a longer read only
  // lets bends further along tilt the curve where it matters
  const first = part(S1, skip1, 8)[0], second = part(S2, skip2, 8)[0]; if (!first || !second) return null;
  const most = Math.max(REACH, SPAN_GAPS * Math.hypot(second[1] - first[1], second[2] - first[2]));
  let lastN = -1;
  for (const r of reachesOf(Math.min(most, Math.max(extent(S1, skip1), extent(S2, skip2))), LEAST)) {
    const U1 = part(S1, skip1, r), U2 = part(S2, skip2, r); if (!ok(U1) || !ok(U2)) return null;
    if (U1.length + U2.length === lastN) continue; lastN = U1.length + U2.length;
    const G = Math.hypot(U2[0][1] - U1[0][1], U2[0][2] - U1[0][2]);
    // the simplest curve that is as close to the dots as a cubic is (a straight line can pass FIT_RMS over a gentle
    // bend and still point a few degrees off where it matters, at the gap)
    const tries = [1, 2, 3].map(deg => { const V = [...U1.map(([s, x, y]) => [skip1 - s, x, y]), ...U2.map(([s, x, y]) => [G + s - skip2, x, y])], f = fitCurve(V, deg); return f && { f, V, deg, rms: rmsOf(f, V) }; });
    const top = tries[2]; if (!top || !fits(top.f, top.V)) continue;
    const pick = tries.find(t => t && fits(t.f, t.V) && t.rms <= top.rms * SAME_RMS + 0.005);
    return { at: pick.f.at, d: pick.f.d, u1: pick.V[0][0], u2: pick.V[U1.length][0], deg: pick.deg, reach: r };
  }
  return null;
}

// How a side is read: past the blend (SKIP px, or S.skip where the side's clean start was found further out: see
// cleanFrom), out to the first of REACHES over which a straight line, or failing that a quadratic, keeps within
// FIT_PX of every sample (a corner further out would tilt the fit). Returns { U, q } (the
// samples and the fit, x(s), y(s) = c0 + c1 s + c2 s^2) or null if too little of the side is past the blend.
function readOf(S) {
  let last = null; const skip = S.skip ?? SKIP;
  for (const r of REACHES) {
    const U = S.filter(([s]) => s >= skip && s <= skip - SKIP + r); if (U.length < 4 || U[U.length - 1][0] - U[0][0] < MIN_SPAN) break;
    for (const deg of [1, 2]) {
      const q = quad(U, deg); if (!q) continue; last = { U, q };
      if (U.every(([s, x, y]) => Math.hypot(q.cx[0] + s * (q.cx[1] + s * q.cx[2]) - x, q.cy[0] + s * (q.cy[1] + s * q.cy[2]) - y) <= FIT_PX)) return last;
    }
  }
  return last;
}
const read = S => { const R = readOf(S); return R && R.U; };

// A side as a curve: at(s), s measured from the meeting point (its fit read past the blend, carried back to the
// point), or null if it cannot be read.
export function sideCurve(S) {
  const R = readOf(S); if (!R) return null; const { cx, cy } = R.q;
  return { at: s => [cx[0] + s * (cx[1] + s * cx[2]), cy[0] + s * (cy[1] + s * cy[2])] };
}

// A short line pts (from its own meeting point to the far one) read on past the far meeting point: conts are the
// other lines leaving that point (point lists starting there). The one whose direction is closest to the short
// line's chord, within THROUGH_DEG, is joined on, leaving out the blend (SKIP px) around the far point (and around
// blend, the points merged into it). Returns pts as they are when no line carries on.
export function onThrough(pts, conts, blend = []) {
  const a = pts[0], b = pts[pts.length - 1], ch = unit(b[0] - a[0], b[1] - a[1]); let best = null, bo = THROUGH_DEG;
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return pts;
  for (const c of conts) {
    const d = sideDir(outward(b, c)); if (!d) continue;
    const off = Math.acos(Math.max(-1, Math.min(1, d[0] * ch[0] + d[1] * ch[1]))) / DEG; if (off <= bo) { bo = off; best = c; }
  }
  if (!best) return pts;
  const far = p => [b, ...blend].every(q => Math.hypot(p[0] - q[0], p[1] - q[1]) > SKIP);
  return [...pts.filter((p, i) => i === 0 || far(p)), ...best.filter(far)];
}

// The direction a side leaves the meeting point in (unit, outward), or null if too little of it is past the blend.
export function sideDir(S) {
  const R = readOf(S); return R ? unit(R.q.cx[1], R.q.cy[1]) : null;
}

// The curve through two sides (a in, b out): its direction at the point (unit, along b) and the curve itself.
export function across(a, b) {
  const A = read(a), B = read(b); if (!A || !B) return null;
  const q = quad([...A.map(([s, x, y]) => [-s, x, y]), ...B]);
  if (!q) return null;
  return { t: unit(q.cx[1], q.cy[1]), at: s => [q.cx[0] + s * (q.cx[1] + s * q.cx[2]), q.cy[0] + s * (q.cy[1] + s * q.cy[2])] };
}

// A curve through a short line of length L between two meeting points: side1 leaves the first point (away from the
// line), side2 the second, both as from `outward`. Returns null unless the two sides are opposite within THROUGH_DEG;
// else { off, t0, t1, at }: t0 and t1 the directions (unit, from the first point toward the second) at each point,
// at(s) the curve with s = 0 at the first point and s = L at the second.
export function bridge(side1, side2, L) {
  const off = offOpposite(sideDir(side1), sideDir(side2)); if (off > THROUGH_DEG) return null;
  const q = quad([...read(side1).map(([s, x, y]) => [-s, x, y]), ...read(side2).map(([s, x, y]) => [L + s, x, y])]);
  if (!q) return null;
  const tan = s => unit(q.cx[1] + 2 * s * q.cx[2], q.cy[1] + 2 * s * q.cy[2]);
  return { off, t0: tan(0), t1: tan(L), at: s => [q.cx[0] + s * (q.cx[1] + s * q.cx[2]), q.cy[0] + s * (q.cy[1] + s * q.cy[2])] };
}

// How far two sides are from continuing each other: degrees off opposite, or Infinity if either cannot be read.
export function offOpposite(da, db) {
  if (!da || !db) return Infinity;
  return Math.acos(Math.max(-1, Math.min(1, -(da[0] * db[0] + da[1] * db[1])))) / DEG;
}

// sides: [samples] for each line leaving one meeting point. Returns { pairs: [[i, j, off]], read: [bool] }: the
// lines that continue each other, closest to opposite first, each line in one pair at most.
export function pairUp(sides) {
  const dirs = sides.map(sideDir), cand = [];
  for (let i = 0; i < sides.length; i++) for (let j = i + 1; j < sides.length; j++) {
    const off = offOpposite(dirs[i], dirs[j]); if (off <= THROUGH_DEG) cand.push([i, j, off]);
  }
  cand.sort((p, q) => p[2] - q[2] || p[0] - q[0] || p[1] - q[1]);
  const taken = new Set(), pairs = [];
  for (const [i, j, off] of cand) { if (taken.has(i) || taken.has(j)) continue; taken.add(i); taken.add(j); pairs.push([i, j, off]); }
  return { pairs, read: dirs.map(Boolean) };
}

// Two meeting points c1, c2 joined by a short line, each with two other lines (a1, b1 at c1; a2, b2 at c2, as
// point lists leaving them). They are one crossing if the four lines, each read past its own blend, pair up into two curves
// (one line from each point in each) that cross at CROSS_DEG or more. Returns the pairing [[x1, x2], [y1, y2]]
// (indices 0/1 into [a1, b1] and [a2, b2]) or null.
export function crossingAt(c1, c2, ends1, ends2) {
  const d1 = ends1.map(p => sideDir(outward(c1, p))), d2 = ends2.map(p => sideDir(outward(c2, p)));
  let best = null;
  for (const [x, y] of [[0, 1], [1, 0]]) {
    const o1 = offOpposite(d1[0], d2[x]), o2 = offOpposite(d1[1], d2[y]);
    if (o1 > THROUGH_DEG || o2 > THROUGH_DEG) continue;
    const t1 = unit(d2[x][0] - d1[0][0], d2[x][1] - d1[0][1]), t2 = unit(d2[y][0] - d1[1][0], d2[y][1] - d1[1][1]);
    const cross = Math.asin(Math.min(1, Math.abs(t1[0] * t2[1] - t1[1] * t2[0]))) / DEG;
    if (cross < CROSS_DEG) continue;
    if (!best || o1 + o2 < best.off) best = { off: o1 + o2, pairs: [[0, x], [1, y]] };
  }
  return best && best.pairs;
}

// Where a meeting point at c belongs, given the curves through it (from `across`, s = 0 near c): where the first
// two cross, or with one, its nearest point to c. Returns c itself if that is more than max (MOVE_PX) away.
export function placeAt(c, curves, max = MOVE_PX) {
  let p = null;
  if (curves.length >= 2) {
    // Newton on f(s, u) = A(s) - B(u) from (0, 0)
    const A = curves[0].at, B = curves[1].at, h = 1e-4; let s = 0, u = 0;
    for (let it = 0; it < 20; it++) {
      const a = A(s), b = B(u), fx = a[0] - b[0], fy = a[1] - b[1];
      const as = A(s + h), bu = B(u + h), j11 = (as[0] - a[0]) / h, j21 = (as[1] - a[1]) / h, j12 = -(bu[0] - b[0]) / h, j22 = -(bu[1] - b[1]) / h;
      const det = j11 * j22 - j12 * j21; if (Math.abs(det) < 1e-9) break;
      const ds = (fx * j22 - fy * j12) / det, du = (j11 * fy - j21 * fx) / det; s -= ds; u -= du;
      if (Math.abs(ds) + Math.abs(du) < 1e-7) break;
    }
    p = A(s);
  } else if (curves.length === 1) {
    const A = curves[0].at; let s = 0;
    for (let it = 0; it < 20; it++) {   // minimise |A(s) - c|^2
      const a = A(s), a1 = A(s + 1e-4), a0 = A(s - 1e-4), d1 = [(a1[0] - a0[0]) / 2e-4, (a1[1] - a0[1]) / 2e-4], d2 = [(a1[0] - 2 * a[0] + a0[0]) / 1e-8, (a1[1] - 2 * a[1] + a0[1]) / 1e-8];
      const g = (a[0] - c[0]) * d1[0] + (a[1] - c[1]) * d1[1], H = d1[0] * d1[0] + d1[1] * d1[1] + (a[0] - c[0]) * d2[0] + (a[1] - c[1]) * d2[1];
      if (Math.abs(H) < 1e-12) break; const ds = g / H; s -= ds; if (Math.abs(ds) < 1e-7) break;
    }
    p = A(s);
  }
  if (!p || !Number.isFinite(p[0]) || Math.hypot(p[0] - c[0], p[1] - c[1]) > max) return c;
  return p;
}

