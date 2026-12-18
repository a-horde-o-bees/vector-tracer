// The fitter: for each shape, its best fit, and the best outline with any other count on demand.
// The piece fit, candidates, corners as crossings and refinement came unchanged from the original explorer page
// (whose arithmetic was verified identical to the Python reference, reference/vector_tracer/core.py ShapeFit); do
// not change their arithmetic. The best-fit rule and how the table of pieces is built changed (see buildGen):
// the table now only holds pieces within the tolerance, so fitting does a fraction of the work it did.
//
// A shape is built from one entry of the trace's shapes list (see src/trace/trace.js):
//   const s = new Shape(i, raw, noise); s.build(); s.scanBest(); s.place(); s.curves()
// build() can also be run in slices: for (const _ of s.buildGen()) ...
export const STEP = 0.5;
export const KT = Math.max(2, Math.floor(1.5 / STEP));
export const SETTLE = 2.5;
export const LINE_TOL = 0.3;      // a piece may be a straight line if the outline stays within this of it, px
export const KLIM = 300;          // most points considered for one shape
export const PRUNE = 40;          // a single piece further off than PRUNE x noise is never used (the widest cutoff for counts below best fit)
export const POLISH = [1, -1, 2, -2];   // sample steps tried when nudging a point off the candidate grid
export const ESCALATE = 1.15;     // when no outline gets within the tolerance, it is raised by this factor until one does
export const CEIL = 5;            // counts below best fit go down to the fewest points whose RMS error is within CEIL x noise (the old slider's start)

let QX = new Float64Array(16), QY = new Float64Array(16), U = new Float64Array(16);
function ensure(m) { if (QX.length < m) { QX = new Float64Array(m * 2); QY = new Float64Array(m * 2); U = new Float64Array(m * 2); } }
function bezAt(c, u) { const mu = 1 - u, a = mu * mu * mu, b = 3 * mu * mu * u, d = 3 * mu * u * u, e = u * u * u;
  return [a * c[0] + b * c[2] + d * c[4] + e * c[6], a * c[1] + b * c[3] + d * c[5] + e * c[7]]; }
function gen(m, t1x, t1y, t2x, t2y) {
  const p0x = QX[0], p0y = QY[0], p3x = QX[m - 1], p3y = QY[m - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let k = 0; k < m; k++) {
    const u = U[k], mu = 1 - u, b1 = 3 * mu * mu * u, b2 = 3 * mu * u * u;
    const a1x = t1x * b1, a1y = t1y * b1, a2x = t2x * b2, a2y = t2y * b2;
    c00 += a1x * a1x + a1y * a1y; c01 += a1x * a2x + a1y * a2y; c11 += a2x * a2x + a2y * a2y;
    const w0 = mu * mu * mu + b1, w1 = b2 + u * u * u;
    const tx = QX[k] - (w0 * p0x + w1 * p3x), ty = QY[k] - (w0 * p0y + w1 * p3y);
    x0 += a1x * tx + a1y * ty; x1 += a2x * tx + a2y * ty;
  }
  const det = c00 * c11 - c01 * c01, seg = Math.hypot(p3x - p0x, p3y - p0y);
  let al1, al2;
  if (Math.abs(det) > 1e-12) { al1 = (x0 * c11 - x1 * c01) / det; al2 = (c00 * x1 - c01 * x0) / det; } else al1 = al2 = seg / 3;
  if (al1 < 1e-6 * seg || al2 < 1e-6 * seg || al1 > 2 * seg || al2 > 2 * seg) al1 = al2 = seg / 3;
  return [p0x, p0y, p0x + t1x * al1, p0y + t1y * al1, p3x + t2x * al2, p3y + t2y * al2, p3x, p3y];
}
function reparam(c, m) {
  for (let k = 0; k < m; k++) {
    const u = U[k], mu = 1 - u;
    const [bx, by] = bezAt(c, u);
    const d1x = 3 * mu * mu * (c[2] - c[0]) + 6 * mu * u * (c[4] - c[2]) + 3 * u * u * (c[6] - c[4]);
    const d1y = 3 * mu * mu * (c[3] - c[1]) + 6 * mu * u * (c[5] - c[3]) + 3 * u * u * (c[7] - c[5]);
    const d2x = 6 * mu * (c[4] - 2 * c[2] + c[0]) + 6 * u * (c[6] - 2 * c[4] + c[2]);
    const d2y = 6 * mu * (c[5] - 2 * c[3] + c[1]) + 6 * u * (c[7] - 2 * c[5] + c[3]);
    const dx = bx - QX[k], dy = by - QY[k];
    const num = dx * d1x + dy * d1y, den = d1x * d1x + d1y * d1y + dx * d2x + dy * d2y;
    const nu = Math.abs(den) > 1e-12 ? u - num / den : u;
    U[k] = nu < 0 ? 0 : nu > 1 ? 1 : nu;
  }
}
// one cubic with fixed end tangents: E = squared edge shift summed along the outline, px = largest shift
export function fitQ(m, t1x, t1y, t2x, t2y) {
  if (m < 3) { const d = Math.hypot(QX[m - 1] - QX[0], QY[m - 1] - QY[0]) / 3;
    return { c: [QX[0], QY[0], QX[0] + t1x * d, QY[0] + t1y * d, QX[m - 1] + t2x * d, QY[m - 1] + t2y * d, QX[m - 1], QY[m - 1]], E: 0, px: 0 }; }
  U[0] = 0; for (let k = 1; k < m; k++) U[k] = U[k - 1] + Math.hypot(QX[k] - QX[k - 1], QY[k] - QY[k - 1]);
  const tot = U[m - 1] || 1; for (let k = 0; k < m; k++) U[k] /= tot;
  let c = gen(m, t1x, t1y, t2x, t2y);
  for (let it = 0; it < 6; it++) { reparam(c, m); c = gen(m, t1x, t1y, t2x, t2y); }
  let sq = 0, px = 0;
  for (let k = 0; k < m; k++) { const [bx, by] = bezAt(c, U[k]); const e2 = (bx - QX[k]) ** 2 + (by - QY[k]) ** 2; sq += e2; if (e2 > px) px = e2; }
  px = Math.sqrt(px);
  // and back: a curve that loops away between outline samples is penalised too
  const step = Math.max(1, Math.floor(m / 400)), slack = step > 1 ? step * STEP : 0;
  let bsq = 0, L = 0, px0 = bezAt(c, 0);
  for (let s = 0; s < 48; s++) {
    const pt = bezAt(c, s / 47); if (s) L += Math.hypot(pt[0] - px0[0], pt[1] - px0[1]); px0 = pt;
    let best = Infinity; for (let k = 0; k < m; k += step) { const d = (pt[0] - QX[k]) ** 2 + (pt[1] - QY[k]) ** 2; if (d < best) best = d; }
    const e = Math.max(Math.sqrt(best) - slack, 0); bsq += e * e; if (e > px) px = e;
  }
  return { c, E: sq * STEP + bsq * L / 48, px };
}

export class Shape {
  constructor(i, raw, noise) {
    this.i = i; this.noise = noise; this.raw = raw; this.settle = SETTLE; const n = this.n = raw.p.length / 2;   // settle: the fit tolerance, x noise (a setting in the page)
    this.x = new Float64Array(n); this.y = new Float64Array(n);
    for (let k = 0; k < n; k++) { this.x[k] = raw.p[2 * k] / 100; this.y[k] = raw.p[2 * k + 1] / 100; }
    this.x0 = Float64Array.from(this.x); this.y0 = Float64Array.from(this.y);   // as traced; prep() puts sharp corners back on their sides in x, y
    this.corners0 = raw.c; this.junc = raw.j || []; this.cst = this.junc.map(j => !!j.s);   // how each corner is drawn: true = sharp. Starts as measured
    this.corners = new Set(raw.c); this.pins = new Set(); this.k = 0; this.off = 0;   // off: points added to (or taken from) the best fit by the user
    this.perimeter = n * STEP;
    this.parent = raw.parent; this.fill = null; this.kids = []; this.depth = 0;
    this.z = raw.z || 0; this.ell = raw.ell || null; this.useEll = !!this.ell; this.lines = raw.lines || []; this.cand = raw.cand || []; this.built = false; this.auto = raw.hidden || ''; this.hidden = !!this.auto; this.why = this.auto;
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity, area = 0;
    for (let k = 0; k < n; k++) { const x = this.x[k], y = this.y[k]; minx = Math.min(minx, x); miny = Math.min(miny, y); maxx = Math.max(maxx, x); maxy = Math.max(maxy, y);
      const j = (k + 1) % n; area += x * this.y[j] - this.x[j] * y; }
    this.bbox = [minx, miny, maxx, maxy]; this.area = Math.abs(area) / 2;
  }
  unit(dx, dy) { const l = Math.hypot(dx, dy); return l > 1e-12 ? [dx / l, dy / l] : [dx, dy]; }
  load(a, b) { const n = this.n, L = ((b - a + n) % n) || n, m = L + 1; ensure(m);
    for (let k = 0; k < m; k++) { const j = (a + k) % n; QX[k] = this.x[j]; QY[k] = this.y[j]; }
    const A = this.model.get(a), B = this.model.get(b); if (A) { QX[0] = A[0]; QY[0] = A[1]; } if (B) { QX[m - 1] = B[0]; QY[m - 1] = B[1]; }   // model points sit on their side, not on the sample
    return m; }
  lineFit(m) {   // a straight line over the loaded samples: error is the outline's distance from the chord
    const x0 = QX[0], y0 = QY[0], vx = QX[m - 1] - x0, vy = QY[m - 1] - y0, ln = Math.hypot(vx, vy); let sq = 0, px = 0;
    for (let k = 0; k < m; k++) { const e = Math.abs((QX[k] - x0) * vy - (QY[k] - y0) * vx) / ln; sq += e * e; if (e > px) px = e; }
    return { c: [x0, y0, x0 + vx / 3, y0 + vy / 3, x0 + 2 * vx / 3, y0 + 2 * vy / 3, QX[m - 1], QY[m - 1]], E: sq * STEP, px, line: true };
  }
  inRun(a, b) { const n = this.n; for (const [ra, L, s, Le, extra] of this.runs) {
      if (!(((a - ra + n) % n <= L || extra.has(a)) && ((b - ra + n) % n <= L || extra.has(b)))) continue;
      const oa = (a - s + n) % n, ob = (b - s + n) % n; if (oa < ob && ob <= Le) return true; } return false; }
  // the piece from sample a to sample b: a straight line where that fits at least as well as a curve
  seg(a, b) {
    const m = this.load(a, b); if (this.inRun(a, b)) return this.lineFit(m);
    const T = this.tout, U_ = this.tin, f = fitQ(m, T[2 * a], T[2 * a + 1], -U_[2 * b], -U_[2 * b + 1]), L = this.lineFit(m);
    return L.px <= LINE_TOL && L.E <= f.E ? L : f;
  }
  // For each count k, the best outline with k points is found from scratch:
  //   candidates (from the tracer): places a point may sit
  //   table: the error of one piece between each pair of candidates, until pieces get hopeless
  //   solve: dynamic programming over those errors gives the best k points for every k at once
  prep() {
    const n = this.n, x = this.x, y = this.y; x.set(this.x0); y.set(this.y0); this.fixed = new Set(this.pins);   // only pins are forced
    const cand = new Set(this.cand), corner = this.corners = new Set(this.corners0), md = v => ((v % n) + n) % n;
    const between = (a, b) => { const o = []; for (let q = 1, L = (b - a + n) % n; q < L; q++) o.push((a + q) % n); return o; };
    // Corners are crossings of their two sides, each drawn one of two ways (the user's choice, not the fit's):
    //   sharp   - one point at the crossing; the rounded-off samples are put back on the sides
    //   rounded - a fillet between a point on each side, chosen from a few offered along it
    // Model points take position and handle directions from the sides, not from the traced samples.
    const model = this.model = new Map(), apex = this.apex = new Set(), must = this.must = new Set(), pre = {}, post = {}; let role = new Map(), pts = 0;
    const push = (o, k, v) => { (o[k] = o[k] || []).push(...v); };
    const la = new Set(this.junc.map(j => j.la)), lb = new Set(this.junc.map(j => j.lb));
    this.lines.forEach(([a, b], k) => { if (la.has(k) && lb.has(k)) for (const i of between(a, b)) cand.delete(i); });   // a stroke between two corners is one piece
    this.junc.forEach((j, jid) => {
      const m = j.m, ka = j.ka, kb = j.kb, sharp = !!this.cst[jid], A = [], B = [];
      if (j.c >= 0) corner.delete(j.c);
      for (let o = 0; o < j.sa.length / 2; o++) A.push(md(m - ka - o)); for (let o = 0; o < j.sb.length / 2; o++) B.push(md(m + kb + o));
      if (j.la >= 0 && (A[0] - this.lines[j.la][1] + n) % n < Math.floor(n / 2)) for (const i of between(md(this.lines[j.la][1] - 1), A[0])) cand.delete(i);
      if (j.lb >= 0 && (this.lines[j.lb][0] - B[0] + n) % n < Math.floor(n / 2)) for (const i of between(B[0], md(this.lines[j.lb][0] + 1))) cand.delete(i);
      const inner = between(A[0], B[0]);
      if (sharp) {
        for (let o = 0; o < j.zp.length / 2; o++) { const i = md(m - ka + 1 + o); x[i] = j.zp[2 * o] / 100; y[i] = j.zp[2 * o + 1] / 100; }
        for (const i of inner) cand.delete(i); cand.add(m); must.add(m); corner.add(m); apex.add(m);
        model.set(m, [j.x / 100, j.y / 100, j.u[0], j.u[1], j.v[0], j.v[1]]);
        if (j.la >= 0) push(post, j.la, [m]); if (j.lb >= 0) push(pre, j.lb, [m]);
      } else {
        for (const i of A) cand.delete(i); for (const i of B) cand.delete(i);
        if (j.one) for (const i of inner) cand.delete(i);          // the fillet is one piece
        for (const i of inner) if (cand.has(i)) role.set(i, [jid, 'I']);
        for (const [I, S, Dr, tag] of [[A, j.sa, j.da, 'A'], [B, j.sb, j.db, 'B']]) I.forEach((i, o) => {
          model.set(i, [S[2 * o] / 100, S[2 * o + 1] / 100, Dr[2 * o], Dr[2 * o + 1], Dr[2 * o], Dr[2 * o + 1]]); if (o % 2 === 0) { cand.add(i); role.set(i, [jid, tag]); } });
        if (j.la >= 0) push(post, j.la, A); if (j.lb >= 0) push(pre, j.lb, B);
      }
      pts += sharp ? 1 : 2;
    });
    role = this.role = new Map([...role].filter(([i]) => cand.has(i)));
    const firstA = this.firstA = [], lastB = this.lastB = [];   // the offered points nearest the corner on the arriving side, furthest on the leaving side
    for (const [i, [jid, tag]] of role) { const m = this.junc[jid].m;
      if (tag === 'A' && (firstA[jid] === undefined || (m - i + n) % n < (m - firstA[jid] + n) % n)) firstA[jid] = i;
      if (tag === 'B' && (lastB[jid] === undefined || (i - m + n) % n > (lastB[jid] - m + n) % n)) lastB[jid] = i; }
    const tin = this.tin = new Float64Array(2 * n), tout = this.tout = new Float64Array(2 * n), set = (A, i, d) => { A[2 * i] = d[0]; A[2 * i + 1] = d[1]; };
    for (let i = 0; i < n; i++) { const a = (i - KT + n) % n, b = (i + KT) % n, d = this.unit(x[b] - x[a], y[b] - y[a]); set(tin, i, d); set(tout, i, d); }
    for (const c of corner) { const a = (c - KT + n) % n, b = (c + KT) % n; set(tin, c, this.unit(x[c] - x[a], y[c] - y[a])); set(tout, c, this.unit(x[b] - x[c], y[b] - y[c])); }
    this.runs = [];
    this.lines.forEach(([a, b, dx, dy], k) => { const L = (b - a + n) % n, d = [dx, dy];   // along a straight stroke, handles follow the stroke
      for (let o = 0; o <= L; o++) { const q = (a + o) % n; if (o < L) set(tout, q, d); if (o > 0) set(tin, q, d); }
      if (!corner.has(a)) set(tin, a, d); if (!corner.has(b)) set(tout, b, d);
      // the stroke reaches on to the corners at its ends: a piece between any two points on it is a line
      const out = e => (e - a + n) % n > L; let s0 = 0, e1 = L;
      for (const e of pre[k] || []) if (out(e)) s0 = Math.max(s0, (a - e + n) % n);
      for (const e of post[k] || []) if (out(e)) e1 = Math.max(e1, (e - a + n) % n);
      this.runs.push([a, L, md(a - s0), s0 + e1, new Set([...(pre[k] || []), ...(post[k] || [])])]); });
    for (const [i, v] of model) { tin[2 * i] = v[2]; tin[2 * i + 1] = v[3]; tout[2 * i] = v[4]; tout[2 * i + 1] = v[5]; }
    const ord = new Set(); for (const c of this.pins) if (!apex.has(c)) ord.add(c); for (const c of corner) if (!apex.has(c)) ord.add(c);
    this.struct = ord.size + pts;      // one per corner drawn sharp, two per corner drawn rounded, plus pins
    this.zone = new Set();             // samples a point may not be nudged into or out of
    for (const j of this.junc) { const nA = j.sa.length / 2, nB = j.sb.length / 2, a = md(j.m - j.ka - nA + 1); for (let o = 0; o < j.ka + nA + j.kb + nB - 1; o++) this.zone.add((a + o) % n); }
    this.cs = [...new Set([...cand, ...this.pins])].sort((a, b) => a - b); this.N = this.cs.length;
    this.fx = new Set(); this.cs.forEach((c, i) => { if (this.fixed.has(c) || must.has(c)) this.fx.add(i); });
    this.ref = {}; this.scanned = false; this.built = false; this.prog = 0;
  }
  // ---- fitting: a table of pieces, then dynamic programming over it
  // Best fit is the fewest points for which no piece misses the outline by more than the tolerance (this.settle,
  // SETTLE unless set, x the noise floor), never fewer than the structural points; among outlines with that count, the one with the least
  // total error. If no outline gets under the tolerance, it is raised in ESCALATE steps until one does (tolUsed).
  // The table only holds pieces within the tolerance, so a piece that misses by more is never fitted twice and
  // most are never fitted at all: a row stops after three pieces in a row over it. Counts above best fit come from
  // the same table (more layers of the programme). Counts below it need worse pieces: deepenGen(k) widens the
  // cutoff until k is reachable (up to PRUNE x noise), only when asked.
  //
  // Every piece fitted is kept in memo (key a * n + b -> [E, px]) for as long as its inputs stay the same: a refit
  // after a corner or pin change, a wider table, or a fit done in a worker all reuse them, with identical numbers.
  begin() {
    const old = this.snap; this.prep();
    if (!this.memo) this.memo = new Map(); else if (old) this.memo = this.validMemo(old);
    this.snap = this.snapshot(); this.ver = (this.ver || 0) + 1;
  }
  piece(a, b) { const key = a * this.n + b; let v = this.memo.get(key); if (v === undefined) { const f = this.seg(a, b); v = [f.E, f.px]; this.memo.set(key, v); } return v; }
  *table(cut) {
    const far = Shape.FAR * cut, N = this.N, cs = this.cs, role = this.role, open = !!this.open; this.TE = []; this.TP = [];
    const rows = open ? N - 1 : N;
    for (let a = 0; a < rows; a++) { const E = [], P = []; let bad = 0; const ra = role.get(cs[a]);
      for (let sp = 1; open ? a + sp < N : sp < N; sp++) { const j = open ? a + sp : (a + sp) % N, rj = role.get(cs[j]);
        const own = !!rj && !!ra && ra[0] === rj[0] && (ra[1] === 'A' || ra[1] === 'I');   // this piece set out from that corner's arriving side
        if (rj && rj[1] === 'I' && !own) { E.push(Infinity); P.push(Infinity); continue; }    // a point inside a fillet is reached only from the side it leaves
        const [e, px] = this.piece(cs[a], cs[j]); E.push(px <= cut ? e : Infinity); P.push(px);
        if (px > far) { if (++bad >= Shape.LOOK) break; } else bad = 0;
        if (this.fx.has(j)) break;       // a piece may end at a pin or a sharp corner, never pass one
        if (rj && ((rj[1] === 'A' && !own && cs[j] === this.firstA[rj[0]]) || (own && cs[j] === this.lastB[rj[0]]))) break; }   // a rounded corner: stop on its arriving side, then one fillet to its leaving side
      this.TE.push(E); this.TP.push(P); this.prog = (a + 1) / rows; if (!(a & 7)) yield; }
    this.cut = cut;
  }
  *buildGen() {
    this.begin(); this.sol = {}; this.floor = false; this.lowered = false;
    let tol = this.settle * this.noise;
    let ok = false;
    for (;;) { yield* this.table(tol); if ((ok = this.solve(tol)) || tol >= PRUNE * this.noise) break; tol = Math.min(tol * ESCALATE, PRUNE * this.noise); }
    // nothing within the widest cutoff (a piece that must reach a corner placed far off the outline, as where the
    // two sides of a thin wedge cross a long way past its tip): the least-error outline, however far off
    if (!ok) { tol = Infinity; yield* this.table(tol); this.solve(tol); }
    this.tolUsed = tol; this.analyse(); this.cache = null; this.built = true;
  }
  build() { for (const _ of this.buildGen()); }
  // the outline's dynamic programme from one start: layers k = 1, 2, ... of the least error to reach each candidate
  dp(s) { const N = this.N, z = new Float64Array(N + 1).fill(Infinity); z[0] = 0; return { s, prev: z, bks: [null], Es: [Infinity] }; }
  layer(D) {
    const N = this.N, open = !!this.open, end = open ? N - 1 : N, s = D.s, prev = D.prev, k = D.Es.length;
    const cur = new Float64Array(N + 1).fill(Infinity), bk = new Int32Array(N + 1).fill(-1);
    for (let i = k - 1; i < end; i++) { const b = prev[i]; if (b === Infinity) continue; const te = this.TE[open ? i : (s + i) % N]; if (!te) continue; const lim = Math.min(te.length, end - i);
      for (let sp = 1; sp <= lim; sp++) { const v = b + te[sp - 1]; if (v < cur[i + sp]) { cur[i + sp] = v; bk[i + sp] = i; } } }
    D.bks.push(bk); D.Es.push(cur[end]); D.prev = cur; return cur[end];
  }
  walk(D, k) {   // the nodes of D's least-error outline with k pieces (closed: one per piece; open: both ends too)
    const N = this.N, open = !!this.open, cs = this.cs; let j = open ? N - 1 : N, px = 0; const nodes = open ? [cs[N - 1]] : [];
    for (let kk = k; kk >= 1; kk--) { const i = D.bks[kk][j], a = open ? i : (D.s + i) % N; nodes.push(cs[a]); px = Math.max(px, this.TP[a][j - i - 1]); j = i; }
    return [nodes.sort((a, b) => a - b), px];
  }
  starts() {
    const N = this.N, cs = this.cs;
    if (this.open) return [0];
    if (this.fx.size) return [Math.min(...this.fx)];
    if (this.firstA.some(v => v !== undefined)) {   // every outline holds a point on the arriving side of each rounded corner: try each for one corner
      const by = []; for (const [c, [jid, tag]] of [...this.role].sort((a, b) => a[0] - b[0])) if (tag === 'A') (by[jid] = by[jid] || []).push(cs.indexOf(c));
      let pick = null; for (const v of by) if (v && (!pick || v.length < pick.length)) pick = v; return pick.slice().sort((a, b) => a - b); }
    let first = 0; if (this.runs.length) { const q = cs.indexOf(this.runs[0][0]); if (q >= 0) first = q; }
    return [...new Set([first, Math.floor(N / 4), Math.floor(N / 2), Math.floor(3 * N / 4)])];
  }
  klim() { return Math.max(1, Math.min(this.open ? this.N - 1 : this.N, KLIM)); }
  lowest() { return Math.max(this.struct, this.open ? 1 : 3); }   // fewer points than this are never offered
  // best fit and the counts above it, at one tolerance (the table's cutoff). False if no outline gets under it.
  solve(tol) {
    const klim = this.klim(), kneed = Math.min(klim, Math.max(this.struct + 2, 6)), starts = this.starts(), sol = {};
    let first = null, K = null;
    const keep = (D, k) => { const E = D.Es[k]; if (E === Infinity || (sol[k] && !(E < sol[k].E))) return; const [nodes, px] = this.walk(D, k); sol[k] = { E, px, nodes, cut: tol }; };
    const D0 = this.dp(starts[0]);
    for (let k = 1; k <= klim; k++) {
      const E = this.layer(D0);
      if (first === null && E < Infinity) first = k;
      if (first !== null && k >= Math.max(kneed, first)) {   // enough: as close as the image allows, or adding points stopped helping
        if (Math.sqrt(Math.max(E, 0) / this.perimeter) <= 0.9 * this.noise || (k - 8 >= 1 && D0.Es[k - 8] < Infinity && E > 0.97 * D0.Es[k - 4]) || k === klim) { K = k; break; } }
      if (k === klim) K = k;
    }
    if (first === null) return false;
    for (let k = first; k <= K; k++) keep(D0, k);
    for (const s of starts.slice(1)) { const D = this.dp(s); for (let k = 1; k <= K; k++) { this.layer(D); if (k >= first) keep(D, k); } }
    this.sol = sol; const ks = Object.keys(sol).map(Number); this.kmin = Math.min(...ks);
    let top = this.kmin; while (sol[top + 1]) top++; this.kmax = top; return true;
  }
  // counts below best fit, on demand: widen the cutoff until k is reachable (or PRUNE x noise is reached)
  *deepenGen(k) {
    const lim = PRUNE * this.noise; let cut = this.cut;
    while (!this.sol[k] && cut < lim) {
      cut = Math.min(cut * 2, lim); yield* this.table(cut);
      const starts = this.starts();
      for (const s of starts) { const D = this.dp(s); for (let q = 1; q < this.kmin; q++) { this.layer(D); const E = D.Es[q];
        if (q >= k && E < Infinity && (!this.sol[q] || E < this.sol[q].E) && q < this.kmin) { const [nodes, px] = this.walk(D, q); this.sol[q] = { E, px, nodes, cut, deep: true }; } } }
    }
    if (!this.sol[k]) this.floor = true;
    const ks = Object.keys(this.sol).map(Number); this.kmin = Math.min(...ks);
    this.ref = {}; this.cache = null; this.prog = 1;
  }
  deepen(k) { for (const _ of this.deepenGen(k)); }
  // every count below best fit down to the fewest points whose RMS error is within CEIL x noise (and never below the
  // structural points), worked out ahead of time so − is as quick as +. The page runs it in the background after the
  // best fits are shown. Counts below that are not offered (floor).
  *lowerGen() {
    const lim = PRUNE * this.noise, ceil = CEIL * this.noise, low = this.lowest(), rmsOf = q => Math.sqrt(Math.max(this.sol[q].E, 0) / this.perimeter);
    const least = () => Math.min(...Object.keys(this.sol).map(Number));
    let cut = this.cut; const from = least();
    while (cut < lim && least() > low && rmsOf(least()) <= ceil) {
      cut = Math.min(cut * 2, lim); yield* this.table(cut);
      const top = least();
      for (const s of this.starts()) { const D = this.dp(s); for (let q = 1; q < top; q++) { this.layer(D); const E = D.Es[q];
        if (q >= low && E < Infinity && (!this.sol[q] || E < this.sol[q].E)) { const [nodes, px] = this.walk(D, q); this.sol[q] = { E, px, nodes, cut, deep: true }; } } }
    }
    let klo = this.rec; while (klo - 1 >= low && this.sol[klo - 1] && rmsOf(klo - 1) <= ceil) klo--;
    for (const q of Object.keys(this.sol).map(Number)) if (q < klo) delete this.sol[q];
    this.kmin = klo; this.floor = true; this.lowered = true; this.prog = 1;
    for (const q of Object.keys(this.ref)) if (+q < from) delete this.ref[q];   // counts known before are unchanged
    if (this.k < from) this.cache = null;
  }
  lower() { for (const _ of this.lowerGen()); }
  // what a fit depends on, to tell which kept pieces are still valid after the next preparation
  snapshot() { return { x: Float64Array.from(this.x), y: Float64Array.from(this.y), tin: Float64Array.from(this.tin), tout: Float64Array.from(this.tout),
    model: new Map(this.model), runs: this.runs.map(r => JSON.stringify([r[0], r[1], r[2], r[3], [...r[4]].sort((a, b) => a - b)])), runsRaw: this.runs }; }
  validMemo(o) {
    const n = this.n, dirty = new Uint8Array(n), endDirty = new Uint8Array(n), x = this.x, y = this.y, tin = this.tin, tout = this.tout;
    for (let i = 0; i < n; i++) {
      if (x[i] !== o.x[i] || y[i] !== o.y[i] || tin[2 * i] !== o.tin[2 * i] || tin[2 * i + 1] !== o.tin[2 * i + 1] || tout[2 * i] !== o.tout[2 * i] || tout[2 * i + 1] !== o.tout[2 * i + 1]) { dirty[i] = 1; continue; }
      const A = this.model.get(i), B = o.model.get(i);
      if (!A !== !B || (A && A.some((v, q) => v !== B[q]))) dirty[i] = 1;
    }
    const now = this.runs.map(r => JSON.stringify([r[0], r[1], r[2], r[3], [...r[4]].sort((a, b) => a - b)]));
    const mark = r => { for (let q = 0; q <= r[3]; q++) endDirty[(r[2] + q) % n] = 1; for (let q = 0; q <= r[1]; q++) endDirty[(r[0] + q) % n] = 1; for (const e of r[4]) endDirty[e] = 1; };
    this.runs.forEach((r, k) => { if (!o.runs.includes(now[k])) mark(r); });
    o.runsRaw.forEach((r, k) => { if (!now.includes(o.runs[k])) mark(r); });
    const P = new Int32Array(n + 1); for (let i = 0; i < n; i++) P[i + 1] = P[i] + dirty[i];
    const out = new Map();
    for (const [key, v] of this.memo) { const a = Math.floor(key / n), b = key - a * n;
      if (endDirty[a] || endDirty[b] || (a <= b ? P[b + 1] - P[a] : P[n] - P[a] + P[b + 1]) > 0) continue; out.set(key, v); }
    return out;
  }
  // pieces as flat arrays, to send to or take from a worker
  memoOut(since) { const ks = [...this.memo.keys()].filter(k => !since || !since.has(k)), o = new Float64Array(3 * ks.length);
    ks.forEach((k, i) => { const v = this.memo.get(k); o[3 * i] = k; o[3 * i + 1] = v[0]; o[3 * i + 2] = v[1]; }); return o; }
  memoIn(arr) { if (!this.memo) this.memo = new Map(); for (let i = 0; i < arr.length; i += 3) this.memo.set(arr[i], [arr[i + 1], arr[i + 2]]); }
  kk(k) { return Math.min(Math.max(k, this.kmin), this.kmax); }
  rms(k) { return Math.sqrt(Math.max(this.sol[this.kk(k)].E, 0) / this.perimeter); }
  mx(k) { return this.sol[this.kk(k)].px; }
  // the best k points, each then nudged off the candidate grid where that lowers the error
  refine(k) {
    k = this.kk(k); if (this.ref[k]) return this.ref[k];
    const n = this.n, ns = this.sol[k].nodes.slice(), m = ns.length, has = new Set(ns), seg = [], cut = this.sol[k].cut ?? Infinity;
    for (let i = 0; i < m; i++) seg.push(this.seg(ns[i], ns[(i + 1) % m]));
    for (let pass = 0; pass < 2; pass++) { let moved = false;
      for (let i = 0; i < m; i++) { const v = ns[i]; if (this.fixed.has(v) || this.apex.has(v)) continue;
        const ip = (i - 1 + m) % m, a = ns[ip], b = ns[(i + 1) % m], gA = (v - a + n) % n, gB = (b - v + n) % n; let bestT = seg[ip].E + seg[i].E, best = null;
        for (const d of POLISH) { if (d > 0 ? gB - d < 2 : gA + d < 2) continue; const c = (v + d + n) % n; if (has.has(c) || this.apex.has(c) || this.model.has(c) !== this.model.has(v) || this.zone.has(c) !== this.zone.has(v)) continue;
          const f1 = this.seg(a, c), f2 = this.seg(c, b), tot = f1.E + f2.E; if (f1.px > cut || f2.px > cut) continue;   // a nudge never takes a piece past the tolerance
          if (tot < bestT * (1 - 1e-6) - 1e-9) { bestT = tot; best = [c, f1, f2]; } }
        if (best) { has.delete(v); has.add(best[0]); ns[i] = best[0]; seg[ip] = best[1]; seg[i] = best[2]; moved = true; } }
      if (!moved) break; }
    let E = 0, px = 0; const segs = [];
    for (let i = 0; i < m; i++) { const b = ns[(i + 1) % m], f = seg[i]; E += f.E; if (f.px > px) px = f.px;
      segs.push({ c: f.c, line: !!f.line, kind: this.corners.has(b) ? 'corner' : this.pins.has(b) ? 'pin' : 'smooth' }); }
    return (this.ref[k] = { segs, rms: Math.sqrt(Math.max(E, 0) / this.perimeter), px });
  }
  scanBest() { this.refine(this.rec); this.scanned = true; }
  // the count in use: the best fit plus the user's offset. Below what is known so far, want says how many points
  // were asked for (the page then deepens the table for them); kept within what this outline can take.
  place() { const t = this.rec + this.off; this.k = Math.min(Math.max(t, this.kmin), this.kmax);
    this.want = t < this.kmin && !this.floor && t >= this.lowest() ? t : null; this.cache = null; }
  analyse() {
    // best fit: the fewest points within the tolerance (solve), never fewer than the structural points
    const lo = Math.min(Math.max(this.kmin, this.lowest()), this.kmax); let f = lo; while (f < this.kmax && !this.sol[f]) f++;
    this.rec = f; this.kmin = lo;
  }
  npts() { return this.ell && this.useEll ? 2 : this.k; }
  curves() {
    if (this.cache && this.cache.k === this.k && this.cache.ell === (this.ell && this.useEll)) return this.cache;
    if (this.ell && this.useEll) {   // a circle or ellipse: two half arcs
      const e = this.ell, d = `M${e.x1} ${e.y1}A${e.rx} ${e.ry} ${e.rot} 1 0 ${e.x2} ${e.y2}A${e.rx} ${e.ry} ${e.rot} 1 0 ${e.x1} ${e.y1}Z`;
      const pt = (x, y) => ({ c: [0, 0, 0, 0, 0, 0, x, y], line: false, kind: 'smooth' });
      return (this.cache = { k: this.k, ell: true, segs: [pt(e.x2, e.y2), pt(e.x1, e.y1)], d, path: Shape.path(d), rms: e.rms, px: e.mx, match: null });
    }
    const R_ = this.refine(this.k), segs = R_.segs;
    const f2 = v => (Math.round(v * 100) / 100).toString();
    let d = `M${f2(segs[0].c[0])} ${f2(segs[0].c[1])}`;
    for (const s of segs) d += s.line ? `L${f2(s.c[6])} ${f2(s.c[7])}` : 'C' + [2, 3, 4, 5, 6, 7].map(j => f2(s.c[j])).join(' ');
    d += 'Z';
    return (this.cache = { k: this.k, ell: false, segs, d, path: Shape.path(d), rms: R_.rms, px: R_.px, match: null });
  }
}
// makes a drawing path from SVG path data (the page sets this to d => new Path2D(d))
Shape.path = () => null;
// pieces in a row past the cutoff after which a row of the table stops (test/measure/lookahead.mjs checks that
// looking further finds no piece within the tolerance that this misses, on the test images)
Shape.LOOK = 3;
Shape.FAR = 3;   // ...and a piece counts as past it only when it misses by more than FAR x the cutoff
