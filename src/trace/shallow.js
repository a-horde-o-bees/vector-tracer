// Curves that cross at a shallow angle. Near such a crossing the wedge between the two curves is under a pixel or two
// wide for some way, so its pixels are all blends and the map loses it: instead of one crossing it shows two meeting
// points several pixels either side of it, each at the blunt tip of a wedge, joined by one line that stands for
// both curves. Where the curves cross twice a little apart, the whole lens between the crossings is lost and the
// line between runs along one curve or wanders between the two.
//
// The curves themselves are well known from further out. Each of the four lines leaving the two meeting points is
// read from where its dots are clean, for as long as it runs smoothly (crossings.js sideFit): that gives the point
// and direction at which its curve enters the gap. Across the gap each curve is one cubic leaving those points in
// those directions, and what is left free (how far each handle reaches) is chosen so that the picture the two curves
// make, with the four colors around them, is closest to the pixels there. The map is then rebuilt from where the
// two curves cross:
//
//   one crossing   - the wedges at the two ends have different colors (the curves change sides). The two meeting
//                    points and the line between become one crossing, and the four lines are carried on along
//                    their curves to it.
//   two crossings  - the wedges have the same color and the pixels between the curves show another. The line
//                    between is replaced by the two curves' own stretches between the crossings, and the lens they
//                    enclose is a new region, its color worked out from the pixels it covers.
//
// Only the dots within the blend are replaced, by points of the curves; every other dot stays as traced.
// (crossings.js reads the lines at one meeting point; this file rebuilds what lies between two)
import { outward, cleanFrom, sideFit } from './crossings.js';
import { UP } from './planar.js';
import { MERGE } from './regions.js';

export const MERGED_LEN = 64;     // the line between the two meeting points is no longer than this (px)
export const SHALLOW_DEG = 70;    // the two lines leaving each end (besides the line between) are within this of each other
export const WEDGE_PX = 2, WEDGE_MAX = 10;   // a wedge's sides are read from where it is this wide (that far out at most)
export const THIN_PX = 3;         // a lens is never wider than this (wider, and the map would have found it)
export const APART_PX = 5;        // the two curves are never further apart than this across the gap
export const LENS_MIN_PX = 0.5;   // a lens is at least this wide at its widest
export const BAND_PX = 3;         // pixels within this of the curves are the ones their picture is compared with
const LONG = 60, DEG = Math.PI / 180, EXT = 12, SUB = 4;
const elen = p => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; };
const flat = p => { const o = new Float64Array(2 * p.length); p.forEach((q, i) => { o[2 * i] = q[0]; o[2 * i + 1] = q[1]; }); return o; };
const dbez = (c, t) => { const m = 1 - t, a = 3 * m * m, b = 6 * m * t, d = 3 * t * t, x = a * (c[1][0] - c[0][0]) + b * (c[2][0] - c[1][0]) + d * (c[3][0] - c[2][0]), y = a * (c[1][1] - c[0][1]) + b * (c[2][1] - c[1][1]) + d * (c[3][1] - c[2][1]), l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const bez = (c, t) => { const m = 1 - t, a = m * m * m, b = 3 * m * m * t, d = 3 * m * t * t, e = t * t * t; return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]]; };

// edges: [{ id, a, b, pts (Float64Array, x y interleaved, from a to b), left, right, len }], vertices: [[x, y]],
// members: per vertex, where the meeting points merged into it lay; regs: the regions ({ color, area, ... });
// cols: the palette (premultiplied RGBA); img: { rgba, W, H, x0, y0 (the crop the coordinates are in), L, LW } (the
// label map, updated where a lens is added). Changes all of them in place. Returns Map(vertex -> [{ a, b, t }]): at
// each crossing it made, the two pairs of line ends ([edge, atA]) that continue each other and the direction (unit)
// each curve travels there, from a's line into b's.
export function resolveShallow(edges, vertices, members, regs, cols, img) {
  const endsAt = vertices.map(() => []);
  edges.forEach((e, k) => { if (e.a < 0) return; endsAt[e.a].push([k, true]); endsAt[e.b].push([k, false]); });
  const ptsFrom = ([k, atA]) => { const p = edges[k].pts, m = p.length / 2, o = []; for (let q = 0; q < m; q++) { const i = atA ? q : m - 1 - q; o.push([p[2 * i], p[2 * i + 1]]); } return o; };
  const setFrom = ([k, atA], list) => { const e = edges[k]; e.pts = flat(atA ? list : list.slice().reverse()); e.len = elen(list); };
  const dead = new Set(), deadV = new Set(), made = [];   // made: [vertex, [[end, end, t], [end, end, t]]], ends as [edge object, atA]
  const ref = x => [edges[x[0]], x[1]];
  let nextId = edges.reduce((m, e) => Math.max(m, e.id), -1) + 1, n = 0;
  const cand = edges.map((e, k) => k).filter(k => { const e = edges[k]; return e.a >= 0 && e.a !== e.b && e.len <= MERGED_LEN; }).sort((i, j) => edges[i].len - edges[j].len || i - j);
  for (const k of cand) {
    const m = edges[k]; if (dead.has(k)) continue;
    const V1 = m.a, V2 = m.b, L = m.left, R = m.right;
    if (endsAt[V1].length !== 3 || endsAt[V2].length !== 3 || L < 0 || R < 0) continue;
    const o1 = endsAt[V1].filter(x => x[0] !== k), o2 = endsAt[V2].filter(x => x[0] !== k);
    if (o1.length !== 2 || o2.length !== 2 || [...o1, ...o2].some(x => edges[x[0]].a === edges[x[0]].b) || o1.some(x => o2.some(y => y[0] === x[0]))) continue;
    // at each end: the line with L beside it, the line with R beside it, and the wedge W between them
    const pick = o => {
      const has = (x, r) => edges[x[0]].left === r || edges[x[0]].right === r, oth = (x, r) => edges[x[0]].left === r ? edges[x[0]].right : edges[x[0]].left;
      const l = o.find(x => has(x, L) && !has(x, R)), r = o.find(x => has(x, R) && !has(x, L)); if (!l || !r || l === r) return null;
      const w = oth(l, L); return w >= 0 && w === oth(r, R) && w !== L && w !== R ? { l, r, w } : null;
    };
    const e1 = pick(o1), e2 = pick(o2); if (!e1 || !e2) continue;
    // how shallow each end is, then each side read from where its wedge is WEDGE_PX wide
    const samples = (x, v) => outward(vertices[v], ptsFrom(x), [], LONG);
    const open = (l, r, v) => { const a = samples(l, v), b = samples(r, v), fa = sideFit(a, cleanFrom(a)), fb = sideFit(b, cleanFrom(b)); if (!fa || !fb) return null;
      const t = Math.acos(Math.max(-1, Math.min(1, fa.T[0] * fb.T[0] + fa.T[1] * fb.T[1]))) / DEG; if (t > SHALLOW_DEG) return null;
      const skip = Math.min(WEDGE_MAX, WEDGE_PX / Math.tan(Math.max(t, 5) * DEG)), read = s => { const q = Math.max(cleanFrom(s), skip), f = sideFit(s, q); return f && { ...f, skip: q }; };
      const fl = read(a), fr = read(b); return fl && fr ? { l: fl, r: fr } : null; };
    const s1 = open(e1.l, e1.r, V1), s2 = s1 && open(e2.l, e2.r, V2); if (!s2) continue;
    const odd = regs[e1.w].color !== regs[e2.w].color;
    // curve A leaves V1 along the line beside L, curve B along the line beside R; past one crossing they have changed sides
    const a2 = odd ? e2.r : e2.l, b2 = odd ? e2.l : e2.r, fa2 = odd ? s2.r : s2.l, fb2 = odd ? s2.l : s2.r;
    if ([[e1.l, s1.l], [e1.r, s1.r], [a2, fa2], [b2, fb2]].some(([x, f]) => edges[x[0]].len <= f.skip + 1)) continue;
    const P = picture(s1.l, fa2, s1.r, fb2, cols[regs[L].color], cols[regs[R].color], cols[regs[e1.w].color], odd ? cols[regs[e2.w].color] : null, img);
    if (!P) continue;
    const { A, B, X } = P;
    if (X.length !== (odd ? 1 : 2)) continue;
    // thin all the way: the curves keep close to each other across the gap
    const bp = []; for (let i = 0; i <= 200; i++) bp.push(bez(B, i / 200));
    const toB = p => { let b = Infinity; for (const q of bp) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < b) b = d; } return b; };
    let apart = 0, lensW = 0;
    for (let i = 0; i <= 200; i++) { const t = i / 200, d = toB(bez(A, t)); if (d > apart) apart = d; if (!odd && t > X[0].ta && t < X[1].ta && d > lensW) lensW = d; }
    if (apart > APART_PX || lensW > THIN_PX) continue;
    // a line carried on to its new end: the curve from the crossing (t = tx) to where the line's clean dots start
    // (t = 0 at the V1 end of the cubic, 1 at the V2 end), then those dots
    const relay = (x, f, C, tx, first) => {
      const t1 = first ? 0 : 1, len = Math.max(elen([0, 1, 2, 3, 4].map(i => bez(C, tx + (t1 - tx) * i / 4))), 0.25), nn = Math.ceil(len / 0.25), out = [];
      for (let i = 0; i <= nn; i++) out.push(bez(C, tx + (t1 - tx) * i / nn));
      const pts = ptsFrom(x); let s = 0; for (let i = 0; i < pts.length; i++) { if (i) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); if (s > f.skip + 0.1) out.push(pts[i]); }
      return out;
    };
    const pin = (x, p) => { const e = edges[x[0]], j = x[1] ? 0 : e.pts.length - 2; e.pts[j] = p[0]; e.pts[j + 1] = p[1]; };
    if (odd) {
      const { ta, tb, p } = X[0];
      setFrom(e1.l, relay(e1.l, s1.l, A, ta, true)); setFrom(a2, relay(a2, fa2, A, ta, false));
      setFrom(e1.r, relay(e1.r, s1.r, B, tb, true)); setFrom(b2, relay(b2, fb2, B, tb, false));
      for (const x of [e1.l, a2, e1.r, b2]) pin(x, p);   // the four lines start at exactly the same point
      for (const x of o2) { const e = edges[x[0]]; if (x[1]) e.a = V1; else e.b = V1; }
      vertices[V1] = p; members[V1] = [p]; endsAt[V1] = [...o1, ...o2]; endsAt[V2] = []; deadV.add(V2); dead.add(k); n++;
      made.push([V1, [[ref(e1.l), ref(a2), dbez(A, ta)], [ref(e1.r), ref(b2), dbez(B, tb)]]]);
      continue;
    }
    // two crossings: the lens between them
    if (lensW < LENS_MIN_PX) continue;
    const [X1, X2] = X, part = (C, t0, t1) => { const len = Math.max(elen([0, 1, 2, 3, 4].map(i => bez(C, t0 + (t1 - t0) * i / 4))), 0.5), nn = Math.ceil(len / 0.25), o = []; for (let i = 0; i <= nn; i++) o.push(bez(C, t0 + (t1 - t0) * i / nn)); return o; };
    const pa = part(A, X1.ta, X2.ta), pb = part(B, X1.tb, X2.tb);
    pa[0] = pb[0] = X1.p; pa[pa.length - 1] = pb[pb.length - 1] = X2.p;
    const poly = [...pa, ...pb.slice(1, -1).reverse()];
    // the lens color: the one the picture asked for, as a palette color (a new one if none is near)
    const cz = P.Z.map(v => Math.max(0, Math.min(255, v))), dist = c => Math.hypot(cz[0] - c[0], cz[1] - c[1], cz[2] - c[2], cz[3] - c[3]);
    if ([cols[regs[L].color], cols[regs[R].color], cols[regs[e1.w].color]].some(c => dist(c) < MERGE)) continue;
    let color = -1, bd = MERGE; cols.forEach((c, q) => { const d = dist(c); if (d < bd) { bd = d; color = q; } });
    if (color < 0) { color = cols.length; cols.push(cz); }
    setFrom(e1.l, relay(e1.l, s1.l, A, X1.ta, true)); setFrom(e1.r, relay(e1.r, s1.r, B, X1.tb, true));
    setFrom(a2, relay(a2, fa2, A, X2.ta, false)); setFrom(b2, relay(b2, fb2, B, X2.tb, false));
    pin(e1.l, X1.p); pin(e1.r, X1.p); pin(a2, X2.p); pin(b2, X2.p);
    // between the crossings curve A has R beside it and curve B has L: the lens lies between them
    const id = regs.length; regs.push({ color, area: paint(poly, id, img), background: false, clear: false });
    const ka = edges.length; edges.push({ id: nextId++, a: V1, b: V2, pts: flat(pa), left: id, right: R, len: elen(pa) });
    const kb = edges.length; edges.push({ id: nextId++, a: V1, b: V2, pts: flat(pb), left: L, right: id, len: elen(pb) });
    vertices[V1] = X1.p; vertices[V2] = X2.p; members[V1] = [X1.p]; members[V2] = [X2.p];
    endsAt[V1] = [...o1, [ka, true], [kb, true]]; endsAt[V2] = [...o2, [ka, false], [kb, false]]; dead.add(k); n++;
    made.push([V1, [[ref(e1.l), [edges[ka], true], dbez(A, X1.ta)], [ref(e1.r), [edges[kb], true], dbez(B, X1.tb)]]]);
    made.push([V2, [[[edges[ka], false], ref(a2), dbez(A, X2.ta)], [[edges[kb], false], ref(b2), dbez(B, X2.tb)]]]);
  }
  const out = new Map(); if (!n) return out;
  // drop the replaced lines and the meeting points that went
  const vmap = new Map(); let nv = 0;
  for (let v = 0; v < vertices.length; v++) if (!deadV.has(v)) { vmap.set(v, nv); vertices[nv] = vertices[v]; members[nv] = members[v]; nv++; }
  vertices.length = nv; members.length = nv;
  let ne = 0;
  for (let k = 0; k < edges.length; k++) if (!dead.has(k)) { const e = edges[k]; if (e.a >= 0) { e.a = vmap.get(e.a); e.b = vmap.get(e.b); } edges[ne++] = e; }
  edges.length = ne;
  const idx = new Map(edges.map((e, i) => [e, i])), end = ([e, atA]) => [idx.get(e), atA];
  for (const [v, pairs] of made) out.set(vmap.get(v), pairs.map(([a, b, t]) => ({ a: end(a), b: end(b), t })));
  return out;
}

// The two curves across the gap. a1, a2: curve A's sides (from sideFit) at the first and second meeting point, b1,
// b2: curve B's. cL, cR: the colors left and right of both curves; cW: between them where A is on the left; cZ:
// between them where B is on the left (null: not known, the picture's best color is worked out and returned as Z).
// Each curve is a cubic from its side's P along T to the other side's; the four handle lengths are searched for the
// picture closest to the pixels within BAND_PX (SUB x SUB samples a pixel, each colored by which side of each curve
// it lies on). Returns { A, B (control points), X: [{ ta, tb, p }] (where they cross, in order), Z } or null.
function picture(a1, a2, b1, b2, cL, cR, cW, cZ, img) {
  const { rgba, W, H, x0, y0 } = img;
  const dA = Math.hypot(a2.P[0] - a1.P[0], a2.P[1] - a1.P[1]), dB = Math.hypot(b2.P[0] - b1.P[0], b2.P[1] - b1.P[1]);
  if (dA < 1 || dB < 1) return null;
  const ctrl = (s1, s2, h1, h2) => [s1.P, [s1.P[0] + h1 * s1.T[0], s1.P[1] + h1 * s1.T[1]], [s2.P[0] + h2 * s2.T[0], s2.P[1] + h2 * s2.T[1]], s2.P];
  const NB = Math.max(8, Math.ceil(Math.max(dA, dB) / 0.5));
  // the whole curve as points: the first side (coming in), the cubic, the second side (going out)
  const line = (s1, s2, C) => { const o = [];
    for (let i = EXT; i >= 1; i--) o.push(s1.at(s1.u + i * 0.5)); for (let i = 0; i <= NB; i++) o.push(bez(C, i / NB)); for (let i = 1; i <= EXT; i++) o.push(s2.at(s2.u + i * 0.5)); return o; };
  // the pixels to compare: those near the curves as they start out
  let h = [dA / 3, dA / 3, dB / 3, dB / 3];
  const A0 = line(a1, a2, ctrl(a1, a2, h[0], h[1])).slice(EXT, EXT + NB + 1), B0 = line(b1, b2, ctrl(b1, b2, h[2], h[3])).slice(EXT, EXT + NB + 1);
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const [x, y] of [...A0, ...B0]) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  const px = [];   // [x, y, premultiplied r, g, b, a]
  for (let y = Math.floor(by0 - BAND_PX); y <= Math.floor(by1 + BAND_PX); y++) for (let x = Math.floor(bx0 - BAND_PX); x <= Math.floor(bx1 + BAND_PX); x++) {
    if (x + x0 < 0 || y + y0 < 0 || x + x0 >= W || y + y0 >= H) continue;
    let near = false; for (const q of [...A0, ...B0]) if (Math.hypot(q[0] - x - 0.5, q[1] - y - 0.5) <= BAND_PX) { near = true; break; }
    if (!near) continue;
    const q = ((y + y0) * W + x + x0) * 4, a = rgba[q + 3]; px.push([x, y, rgba[q] * a / 255, rgba[q + 1] * a / 255, rgba[q + 2] * a / 255, a]);
  }
  if (px.length < 4) return null;
  const NS = px.length * SUB * SUB, ia = new Int32Array(NS).fill(-1), ib = new Int32Array(NS).fill(-1);
  // which side of a curve a sample is on (true: right, walking along it), from the point of the curve nearest it;
  // the search starts where it ended for this sample last time
  const right = (P, x, y, memo, i) => {
    let lo = 0, hi = P.length - 1; if (memo[i] >= 0) { lo = Math.max(0, memo[i] - 8); hi = Math.min(P.length - 1, memo[i] + 8); }
    let j = lo, b = Infinity; for (let q = lo; q <= hi; q++) { const d = (P[q][0] - x) * (P[q][0] - x) + (P[q][1] - y) * (P[q][1] - y); if (d < b) { b = d; j = q; } }
    if (memo[i] >= 0 && (j === lo && lo > 0 || j === hi && hi < P.length - 1)) { memo[i] = -1; return right(P, x, y, memo, i); }
    memo[i] = j; const p = P[Math.max(j - 1, 0)], q = P[Math.min(j + 1, P.length - 1)];
    return (q[0] - p[0]) * (y - P[j][1]) - (q[1] - p[1]) * (x - P[j][0]) > 0;
  };
  const cost = hh => {
    const PA = line(a1, a2, ctrl(a1, a2, hh[0], hh[1])), PB = line(b1, b2, ctrl(b1, b2, hh[2], hh[3]));
    let e = 0, zz = 0; const zr = [0, 0, 0, 0];
    for (let k = 0; k < px.length; k++) {
      let l = 0, r = 0, w = 0, z = 0;
      for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) { const q = (k * SUB + j) * SUB + i, x = px[k][0] + (i + 0.5) / SUB, y = px[k][1] + (j + 0.5) / SUB;
        const ra = right(PA, x, y, ia, q), rb = right(PB, x, y, ib, q); if (ra && rb) r++; else if (!ra && !rb) l++; else if (ra) w++; else z++; }
      const s = 1 / (SUB * SUB); l *= s; r *= s; w *= s; z *= s;
      for (let c = 0; c < 4; c++) { const d = px[k][2 + c] - l * cL[c] - r * cR[c] - w * cW[c] - (cZ ? z * cZ[c] : 0); e += d * d; if (!cZ) zr[c] += z * d; }
      zz += z * z;
    }
    if (!cZ && zz > 1e-9) for (let c = 0; c < 4; c++) e -= zr[c] * zr[c] / zz;   // with the best color for Z
    return { e, Z: cZ || (zz > 1e-9 ? zr.map(v => v / zz) : null), zz };
  };
  // pattern search over the four handle lengths
  const lim = [dA, dA, dB, dB]; let best = cost(h), step = Math.max(dA, dB) / 6;
  for (let evals = 0; step > 0.05 && evals < 400;) {
    let moved = false;
    for (let i = 0; i < 4; i++) for (const sg of [1, -1]) {
      const t = h.slice(); t[i] = Math.max(0.02 * lim[i], Math.min(1.5 * lim[i], t[i] + sg * step)); if (t[i] === h[i]) continue;
      const c = cost(t); evals++; if (c.e < best.e - 1e-9) { best = c; h = t; moved = true; }
    }
    if (!moved) step /= 2;
  }
  if (!cZ && (!best.Z || best.zz < 1)) return null;
  const A = ctrl(a1, a2, h[0], h[1]), B = ctrl(b1, b2, h[2], h[3]);
  // where the two cubics cross
  const N = Math.max(40, Math.ceil(Math.max(dA, dB) / 0.1)), qa = [], qb = [], X = [];
  for (let i = 0; i <= N; i++) { qa.push(bez(A, i / N)); qb.push(bez(B, i / N)); }
  for (let i = 1; i <= N; i++) { const [ax, ay] = qa[i - 1], rx = qa[i][0] - ax, ry = qa[i][1] - ay;
    for (let j = 1; j <= N; j++) { const [cx, cy] = qb[j - 1], sx = qb[j][0] - cx, sy = qb[j][1] - cy, den = rx * sy - ry * sx; if (Math.abs(den) < 1e-14) continue;
      const t = ((cx - ax) * sy - (cy - ay) * sx) / den, w = ((cx - ax) * ry - (cy - ay) * rx) / den;
      if (t >= 0 && t < 1 && w >= 0 && w < 1) X.push({ ta: (i - 1 + t) / N, tb: (j - 1 + w) / N, p: [ax + t * rx, ay + t * ry] }); } }
  return { A, B, X, Z: best.Z };
}

const inside = (poly, x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };

// Give the label map's samples inside poly to region id. Returns the area (source px).
function paint(poly, id, img) {
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity; for (const [x, y] of poly) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  const { L, LW, x0, y0 } = img, LH = L.length / LW; let n = 0;
  for (let sy = Math.max(0, Math.floor((by0 + y0) * UP)); sy <= Math.min(LH - 1, Math.ceil((by1 + y0) * UP)); sy++) for (let sx = Math.max(0, Math.floor((bx0 + x0) * UP)); sx <= Math.min(LW - 1, Math.ceil((bx1 + x0) * UP)); sx++)
    if (inside(poly, (sx + 0.5) / UP - x0, (sy + 0.5) / UP - y0)) { L[sy * LW + sx] = id; n++; }
  return n / UP / UP;
}
