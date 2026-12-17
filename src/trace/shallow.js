// Curves that cross at a shallow angle. Near such a crossing the wedge between the two curves is under a pixel or two
// wide for some way, so its pixels are all blends and the map loses it: instead of one crossing it shows two meeting
// points several pixels either side of it, each at the blunt tip of a wedge, joined by one line that stands for
// both curves. Where the curves cross twice a little apart, the whole lens between the crossings is lost and the
// line between runs along one curve or wanders between the two.
//
// The lost edges are read straight from the pixels (strip.js): along the one line the map drew, each pixel is a mix
// of the color on the left, the color on the right and the thin strip's own, and how much of each lies across the
// line says where the strip's two edges are. That gives each curve its own dots through the wedge, to within a
// pixel or two of where the wedge closes, and through a lens. Each curve is then one fit through its dots on both
// sides of a crossing (crossings.js spanFit), and the crossing is where the two fits meet. Nothing is drawn and
// compared with the picture to place anything. The map is then rebuilt:
//
//   one crossing   - the wedges at the two ends have different colors (the curves change sides). The two meeting
//                    points and the line between become one crossing, and the four lines are carried on to it.
//   two crossings  - the wedges have the same color, and between them the strip closes and the pixels show another
//                    color: a lens. The line between is replaced by the lens's two edges, and the lens is a new
//                    region of that color.
//   a sliver       - a wedge at one end only: two edges that leave a meeting point close together. Its two edges
//                    are carried on to where it closes, and the meeting point is put there.
//
// Only the dots within the blend are replaced; every other dot stays as traced.
// (crossings.js reads the lines at one meeting point; this file rebuilds what lies between two)
import { outward, cleanFrom, sideFit, spanFit, sideDir, offOpposite, SKIP, THROUGH_DEG } from './crossings.js';
import { stripEdges, unmix, HALF } from './strip.js';
import { UP } from './planar.js';
import { MERGE } from './regions.js';

export const SHALLOW_DEG = 70;    // the two lines leaving each end (besides the line between) are within this of each other
export const WEDGE_PX = 2, WEDGE_MAX = 10;   // a line's own dots are clean from where its wedge is this wide (that far out at most)
export const OFF_MAX = 10;        // a strip is read where its pixels are within this of a mix of its three colors
export const W_END = 0.08;        // ... and it is at least this wide (px): under it the strip has closed
export const LENS_MIN_PX = 0.5;   // a lens is at least this wide at its widest
export const DEPART_MIN = 3;      // a strip at one end of a line is taken up when it can be read this far (px) from the meeting point
export const RISE = 0.1;           // ... and is read for as long as it keeps narrowing: to before it is this much (px) wider than it has been
export const CLOSE_NEAR = 4;      // a strip that stays open is run on to the far meeting point when its edges meet within this (px) of it
export const PRE = 64;             // dots of a line read first, to tell cheaply that it has no strip
export const NEAR_PX = 3;         // the two curves are fitted and crossed within this of the gap between their dots
const DEG = Math.PI / 180;
const chordDir = (p, q) => { const x = q[0] - p[0], y = q[1] - p[1], l = Math.hypot(x, y); return l > 1e-9 ? [x / l, y / l] : null; };
const elen = p => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; };
const flat = p => { const o = new Float64Array(2 * p.length); p.forEach((q, i) => { o[2 * i] = q[0]; o[2 * i + 1] = q[1]; }); return o; };
// points in order as samples [s, x, y], s the length along them from the first
const chain = pts => { const o = []; let s = 0; pts.forEach((p, i) => { if (i) s += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]); o.push([s, p[0], p[1]]); }); return o; };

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
  // A line leaving meeting point v, carried on as the curve it is part of: at each meeting point it comes to, on
  // along the line there that continues it (the one closest to opposite, within THROUGH_DEG), leaving out the blend
  // around that point, for as far as it goes on. So a curve is read whole, not only as far as the next crossing.
  const dirOut = (x, v) => sideDir(outward(vertices[v], ptsFrom(x), members[v]));
  const strand = (x, v) => {
    let pts = ptsFrom(x), cur = x, at = v; const seen = new Set([x[0]]);
    for (;;) {
      const e = edges[cur[0]], far = cur[1] ? e.b : e.a; if (far < 0 || far === at || endsAt[far].length < 3) break;
      // (a line too short to be read past the blend at both its ends goes the way of its chord)
      const near = cur[1] ? e.a : e.b, din = dirOut([cur[0], !cur[1]], far) || chordDir(vertices[far], vertices[near]); if (!din) break;
      let best = null, bo = THROUGH_DEG;
      for (const y of endsAt[far]) { if (seen.has(y[0]) || dead.has(y[0])) continue; const off = offOpposite(din, dirOut(y, far)); if (off <= bo) { bo = off; best = y; } }
      if (!best) break;
      const clear = p => [vertices[far], ...members[far]].every(q => Math.hypot(p[0] - q[0], p[1] - q[1]) > SKIP);
      pts = [...pts.filter((p, i) => i === 0 || clear(p)), ...ptsFrom(best).filter(clear)];
      seen.add(best[0]); at = far; cur = best;
    }
    return pts;
  };
  // at each end: the line with L beside it, the line with R beside it, and the wedge W between them
  const pick = (o, L, R) => {
    const has = (x, r) => edges[x[0]].left === r || edges[x[0]].right === r, oth = (x, r) => edges[x[0]].left === r ? edges[x[0]].right : edges[x[0]].left;
    const l = o.find(x => has(x, L) && !has(x, R)), r = o.find(x => has(x, R) && !has(x, L)); if (!l || !r || l === r) return null;
    const w = oth(l, L); return w >= 0 && w === oth(r, R) && w !== L && w !== R ? { l, r, w } : null;
  };
  // how shallow each end is, and where each of its two lines' own dots are clean: from where the other line is
  // WEDGE_PX away (nearer the tip the wedge has no flat pixel and its two edges are drawn toward each other)
  const sideMemo = new Map();   // each line end's side and its fit, kept until the map next changes
  const sideOf = (x, v) => { const key = x[0] * 2 + (x[1] ? 1 : 0); let q = sideMemo.get(key); if (!q) { const a = outward(vertices[v], strand(x, v)); q = { a, f: sideFit(a, cleanFrom(a)) }; sideMemo.set(key, q); } return q; };
  const open = (l, r, v) => { const A = sideOf(l, v), B = sideOf(r, v), a = A.a, b = B.a, fa = A.f, fb = B.f; if (!fa || !fb) return null;
    const t = Math.acos(Math.max(-1, Math.min(1, fa.T[0] * fb.T[0] + fa.T[1] * fb.T[1]))) / DEG; if (t > SHALLOW_DEG) return null;
    const wide = (s, o) => { for (const [u, x, y] of s) { if (u > WEDGE_MAX) break; let d = Infinity; for (const q of o) { if (q[0] > 2 * u + WEDGE_PX) break; const e = Math.hypot(q[1] - x, q[2] - y); if (e < d) d = e; } if (d >= WEDGE_PX) return u; } return WEDGE_MAX; };
    const side = (x, s, o) => { const skip = Math.max(cleanFrom(s), wide(s, o)), pts = ptsFrom(x), own = []; let d = 0;
      for (let i = 0; i < pts.length; i++) { if (i) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); if (d > skip + 0.1) own.push(pts[i]); }
      return { x, skip, own, far: s.filter(q => q[0] >= skip).map(q => [q[1], q[2]]) }; };   // own: the line's clean dots; far: those of its whole curve
    return { l: side(l, a, b), r: side(r, b, a) }; };
  let nextId = edges.reduce((m, e) => Math.max(m, e.id), -1) + 1, n = 0;
  const cand = edges.map((e, k) => k).filter(k => { const e = edges[k]; return e.a >= 0 && e.a !== e.b; }).sort((i, j) => edges[i].len - edges[j].len || i - j);
  for (const k of cand) {
    const m = edges[k]; if (dead.has(k)) continue;
    const V1 = m.a, V2 = m.b, L = m.left, R = m.right;
    if (endsAt[V1].length !== 3 || endsAt[V2].length !== 3 || L < 0 || R < 0) continue;
    const o1 = endsAt[V1].filter(x => x[0] !== k), o2 = endsAt[V2].filter(x => x[0] !== k);
    if (o1.length !== 2 || o2.length !== 2 || [...o1, ...o2].some(x => edges[x[0]].a === edges[x[0]].b) || o1.some(x => o2.some(y => y[0] === x[0]))) continue;
    const e1 = pick(o1, L, R), e2 = pick(o2, L, R); if (!e1 || !e2) continue;
    const s1 = open(e1.l, e1.r, V1), s2 = s1 && open(e2.l, e2.r, V2); if (!s2) continue;
    const odd = regs[e1.w].color !== regs[e2.w].color;
    if ([s1.l, s1.r, s2.l, s2.r].some(f => f.own.length < 2)) continue;
    // the wedge at each end, read from the pixels along the line between: its two edges for as far as it stays open
    const line = ptsFrom([k, true]), nl = line.length, cL = cols[regs[L].color], cR = cols[regs[R].color], cW1 = cols[regs[e1.w].color], cW2 = cols[regs[e2.w].color];
    const E1 = stripEdges(line, cL, cW1, cR, img), E2 = odd ? stripEdges(line, cL, cW2, cR, img) : E1, good = e => e.off <= OFF_MAX && e.w >= W_END;
    let i1 = -1, i2 = nl; while (i1 + 1 < nl && good(E1[i1 + 1])) i1++; while (i2 - 1 > i1 && good(E2[i2 - 1])) i2--;
    const run = (E, from, to, key) => { const o = []; for (let i = from; from <= to ? i <= to : i >= to; i += from <= to ? 1 : -1) o.push(E[i][key]); return o; };
    const w1 = key => i1 >= 0 ? run(E1, i1, 0, key) : [], w2 = key => i2 < nl ? run(E2, i2, nl - 1, key) : [];   // each going away from the middle
    // a line carried on to its new end p: the curve C from p out to the first of its dots, then those dots (the
    // wedge's edge as read, then the line's own clean ones). T: which way the curve leaves p along this line.
    const relay = (f, strip, C, u, sgn, p) => {
      const out = [p], T = C.d(u), tl = Math.hypot(T[0], T[1]) || 1, dots = [...strip, ...f.own].filter(q => ((q[0] - p[0]) * T[0] + (q[1] - p[1]) * T[1]) * sgn / tl > 0.3);
      if (dots.length) { const gap = Math.hypot(dots[0][0] - p[0], dots[0][1] - p[1]), nn = Math.ceil(gap / 0.25), ue = sgn > 0 ? C.u2 : C.u1;
        for (let i = 1; i < nn; i++) { const q = C.at(u + (ue - u) * i / nn); if (((dots[0][0] - q[0]) * T[0] + (dots[0][1] - q[1]) * T[1]) * sgn > 0) out.push(q); } }
      return [...out, ...dots];
    };
    const dirAt = (C, u) => { const d = C.d(u), l = Math.hypot(d[0], d[1]) || 1; return [d[0] / l, d[1] / l]; };
    if (odd) {
      // one crossing smeared out: the wedge at each end is read along the line from its own end, and the two readings
      // meet but for the blend at the crossing (SKIP px either side of it). Where they do not, the line between is an
      // edge of the drawing in its own right, however short or long it is
      let gap = 0; for (let i = Math.max(i1, 0) + 1; i <= Math.min(i2, nl - 1); i++) gap += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      if (gap > 2 * SKIP) continue;
      // curve A: the line beside L at the first end, the line beside R at the second; curve B the other two
      const X = cross([...w1('b'), ...s1.l.far], [...w2('a'), ...s2.r.far], [...w1('a'), ...s1.r.far], [...w2('b'), ...s2.l.far]); if (!X) continue;
      const { A, B, ua, ub, p } = X;
      setFrom(e1.l, relay(s1.l, w1('b'), A, ua, -1, p)); setFrom(e2.r, relay(s2.r, w2('a'), A, ua, 1, p));
      setFrom(e1.r, relay(s1.r, w1('a'), B, ub, -1, p)); setFrom(e2.l, relay(s2.l, w2('b'), B, ub, 1, p));
      for (const x of o2) { const e = edges[x[0]]; if (x[1]) e.a = V1; else e.b = V1; }
      vertices[V1] = p; members[V1] = [p]; endsAt[V1] = [...o1, ...o2]; endsAt[V2] = []; deadV.add(V2); dead.add(k); n++; sideMemo.clear();
      made.push([V1, [[ref(e1.l), ref(e2.r), dirAt(A, ua)], [ref(e1.r), ref(e2.l), dirAt(B, ub)]]]);
      continue;
    }
    // the same wedge color at both ends: between them the strip closes and another color shows (a lens), or it
    // does not close (one thin strip all the way, which is left as it is)
    if (i2 - i1 < 8) continue;
    // the lens color: that of the pixel along the middle least like any mix of the colors either side and the wedge's
    let cz = null, far = 0;
    for (let i = i1 + 1; i < i2; i++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const px = Math.floor(line[i][0] + img.x0) + dx, py = Math.floor(line[i][1] + img.y0) + dy; if (px < 0 || py < 0 || px >= img.W || py >= img.H) continue;
      const q = 4 * (py * img.W + px), al = img.rgba[q + 3], c = [img.rgba[q] * al / 255, img.rgba[q + 1] * al / 255, img.rgba[q + 2] * al / 255, al], d = unmix(c, cL, cW1, cR).off; if (d > far) { far = d; cz = c; }
    }
    if (!cz || far < MERGE / 2) continue;
    const dist = c => Math.hypot(cz[0] - c[0], cz[1] - c[1], cz[2] - c[2], cz[3] - c[3]);
    let color = -1, bd = MERGE; cols.forEach((c, q) => { const d = dist(c); if (d < bd) { bd = d; color = q; } });
    if (color >= 0) cz = cols[color];
    if ([regs[L].color, regs[R].color, regs[e1.w].color].includes(color)) continue;
    const E3 = stripEdges(line, cL, cz, cR, img); let j1 = -1, j2 = -1, wMax = 0;
    for (let i = i1 + 1, from = -1; i <= i2; i++) { const ok = i < i2 && good(E3[i]); if (ok && from < 0) from = i; if (!ok && from >= 0) { if (i - 1 - from > j2 - j1) { j1 = from; j2 = i - 1; } from = -1; } }
    if (j1 < 0) continue; for (let i = j1; i <= j2; i++) if (E3[i].w > wMax) wMax = E3[i].w;
    if (wMax < LENS_MIN_PX) continue;
    // curve A: beside L at both ends, and the lens's edge on the R side between; curve B the other way round
    const X1 = cross([...w1('b'), ...s1.l.far], run(E3, j1, j2, 'a'), [...w1('a'), ...s1.r.far], run(E3, j1, j2, 'b'));
    const X2 = X1 && cross(run(E3, j2, j1, 'a'), [...w2('b'), ...s2.l.far], run(E3, j2, j1, 'b'), [...w2('a'), ...s2.r.far]); if (!X2) continue;
    // the lens's two edges from the first crossing to the second: carried on from each crossing to the dots, and
    // those of the two that lie between
    const between = (key, C1, u1, C2, u2) => { const head = relay({ own: [] }, run(E3, j1, j2, key), C1, u1, 1, X1.p), tail = relay({ own: [] }, run(E3, j2, j1, key), C2, u2, -1, X2.p), T = C2.d(u2), cut = tail[tail.length - 1];
      const keep = head.filter((q, i) => i === 0 || !cut || tail.length < 2 || ((q[0] - X2.p[0]) * T[0] + (q[1] - X2.p[1]) * T[1]) < 0), end = tail.filter(q => !keep.includes(q)).reverse();
      const last = keep[keep.length - 1], rest = end.filter(q => q === X2.p || ((q[0] - last[0]) * T[0] + (q[1] - last[1]) * T[1]) > 0); return [...keep, ...rest]; };
    const pa = between('a', X1.A, X1.ua, X2.A, X2.ua), pb = between('b', X1.B, X1.ub, X2.B, X2.ub);
    if (pa[pa.length - 1] !== X2.p) pa.push(X2.p); if (pb[pb.length - 1] !== X2.p) pb.push(X2.p);
    const poly = [...pa, ...pb.slice(1, -1).reverse()];
    if (color < 0) { color = cols.length; cols.push(cz); }
    setFrom(e1.l, relay(s1.l, w1('b'), X1.A, X1.ua, -1, X1.p)); setFrom(e1.r, relay(s1.r, w1('a'), X1.B, X1.ub, -1, X1.p));
    setFrom(e2.l, relay(s2.l, w2('b'), X2.A, X2.ua, 1, X2.p)); setFrom(e2.r, relay(s2.r, w2('a'), X2.B, X2.ub, 1, X2.p));
    // between the crossings curve A has R beside it and curve B has L: the lens lies between them
    const id = regs.length; regs.push({ color, area: paint(poly, id, img), background: false, clear: false });
    const ka = edges.length; edges.push({ id: nextId++, a: V1, b: V2, pts: flat(pa), left: id, right: R, len: elen(pa) });
    const kb = edges.length; edges.push({ id: nextId++, a: V1, b: V2, pts: flat(pb), left: L, right: id, len: elen(pb) });
    vertices[V1] = X1.p; vertices[V2] = X2.p; members[V1] = [X1.p]; members[V2] = [X2.p];
    endsAt[V1] = [...o1, [ka, true], [kb, true]]; endsAt[V2] = [...o2, [ka, false], [kb, false]]; dead.add(k); n++; sideMemo.clear();
    made.push([V1, [[ref(e1.l), [edges[ka], true], dirAt(X1.A, X1.ua)], [ref(e1.r), [edges[kb], true], dirAt(X1.B, X1.ub)]]]);
    made.push([V2, [[[edges[ka], false], ref(e2.l), dirAt(X2.A, X2.ua)], [[edges[kb], false], ref(e2.r), dirAt(X2.B, X2.ub)]]]);
  }
  // One wedge, at one end of a line: two edges that leave a meeting point close together, with a strip of a third
  // color between them too thin for the map. The map closes the strip off where it is a pixel or two wide and
  // draws one line from there on. The strip's two edges are read from the pixels along that line for as far as it
  // stays open, and the two edges are carried on along them: to where the strip closes, which becomes the meeting
  // point, or, when it stays open all the way, to the meeting point at the line's far end, and the line goes.
  // The longest strips are taken up first: a meeting point drawn in the wrong place by one strip can look like the
  // start of another.
  //
  // Where more than three lines meet, the strip may have a line of the map on one side only: past the meeting point
  // its color lies between that line and another (`by`) that has neither of the colors of the line read along. Then
  // the strip's other edge is a line the map does not have.
  const sides = (o, L, R) => {
    if (o.length === 2) { const e = pick(o, L, R); return e ? [e] : []; }
    const has = (x, r) => edges[x[0]].left === r || edges[x[0]].right === r, oth = (x, r) => edges[x[0]].left === r ? edges[x[0]].right : edges[x[0]].left;
    const ls = o.filter(x => has(x, L) && !has(x, R)), rs = o.filter(x => has(x, R) && !has(x, L)); if (ls.length !== 1 || rs.length !== 1 || ls[0] === rs[0]) return [];
    const wl = oth(ls[0], L), wr = oth(rs[0], R); if (wl === wr) return [];
    const by = (x, w) => { const q = o.filter(y => y !== x && has(y, w)); return q.length === 1 && !has(q[0], L) && !has(q[0], R) ? q[0] : null; };
    return [wl >= 0 && wl !== R ? { l: ls[0], r: null, w: wl, by: by(ls[0], wl) } : null, wr >= 0 && wr !== L ? { l: null, r: rs[0], w: wr, by: by(rs[0], wr) } : null].filter(e => e && e.by);
  };
  const read = (v, mx) => {
    const k = mx[0], m = edges[k]; if (deadV.has(v) || endsAt[v].length < 3 || dead.has(k) || m.a === m.b || m.len < DEPART_MIN + SKIP) return null;
    const L = mx[1] ? m.left : m.right, R = mx[1] ? m.right : m.left; if (L < 0 || R < 0) return null;   // walking from v: L on the left
    const o = endsAt[v].filter(x => x[0] !== k); if (o.some(x => edges[x[0]].a === edges[x[0]].b || dead.has(x[0]))) return null;
    // the strip as read along a line's stations up to `upto`: where the reading starts and ends, whether the strip shut,
    // how far it ran, and whether the reading ended before `upto` (so more of the line would not change it).
    // It is read from the first station clear of whatever else is at the meeting point (within SKIP px), while it is
    // open and keeps narrowing: where it widens again, something else has come in beside it
    const walk = (line, E, upto) => {
      let i0 = 0; for (let d = 0; i0 < upto && E[i0].off > OFF_MAX; i0++) { if (i0) d += Math.hypot(line[i0][0] - line[i0 - 1][0], line[i0][1] - line[i0 - 1][1]); if (d > SKIP) break; }
      if (i0 >= upto) return { over: false }; if (E[i0].off > OFF_MAX) return { over: true, i1: -1 };
      let i1 = i0 - 1, lo = Infinity, iLo = -1, shut = false, over = false;
      while (i1 + 1 < upto) { const g = E[i1 + 1]; if (g.off > OFF_MAX) { over = true; break; } if (g.w < W_END) { shut = over = true; break; } if (g.w < lo) { lo = g.w; iLo = i1 + 1; } else if (g.w > lo + RISE) { over = true; break; } i1++; }
      if (!shut) i1 = iLo;
      let run = 0; for (let i = 1; i <= i1; i++) run += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      return { over, i0, i1, shut, run };
    };
    const line = ptsFrom(mx), nl = line.length; let best = null;
    for (const e of sides(o, L, R)) {
      const cL = cols[regs[L].color], cW = cols[regs[e.w].color], cR = cols[regs[R].color];
      // most meeting points have no strip: the start of the line says so (a station reads the same in a part of the
      // line that reaches 2 px past it), before anything is fitted
      const N = Math.min(nl, PRE); let safe = 0, E = null; while (safe < N && Math.hypot(line[N - 1][0] - line[safe][0], line[N - 1][1] - line[safe][1]) >= 2) safe++;
      if (N < nl && safe > 0) { const pre = walk(line, stripEdges(line.slice(0, N), cL, cW, cR, img), safe); if (pre.over && !(pre.i1 >= pre.i0 && pre.run >= DEPART_MIN)) continue; }
      else if (N === nl) { E = stripEdges(line, cL, cW, cR, img); const q = walk(line, E, nl); if (!(q.i1 >= q.i0 && q.run >= DEPART_MIN)) continue; }
      const sd = open(e.l || e.by, e.r || e.by, v); if (!sd || (e.l && sd.l.own.length < 2) || (e.r && sd.r.own.length < 2)) continue;
      if (!E) E = stripEdges(line, cL, cW, cR, img);
      const { i0, i1, shut, run } = walk(line, E, nl);
      if (i1 === undefined || i1 < i0) continue;
      if (run >= DEPART_MIN && (!best || run > best.run)) best = { v, mx, e, sd, line, E, i0, i1, run, shut };
    }
    return best;
  };
  const found = [];
  for (let v = 0; v < vertices.length; v++) if (endsAt[v].length >= 3) for (const mx of endsAt[v]) { const f = read(v, mx); if (f) found.push(f); }
  found.sort((p, q) => q.run - p.run || p.v - q.v);
  const usedE = new Set(), usedV = new Set();   // what has changed since the strips were read: one touching any of it is read again
  for (let f of found) {
    if (usedV.has(f.v) || [f.mx, f.e.l, f.e.r].some(x => x && usedE.has(x[0]))) { f = endsAt[f.v].some(x => x[0] === f.mx[0] && x[1] === f.mx[1]) ? read(f.v, f.mx) : null; if (!f) continue; }
    const { v, mx, e, sd, line, E, i0, i1, run, shut } = f, k = mx[0], m = edges[k], V2 = mx[1] ? m.b : m.a;
    const mid = i => [(E[i].a[0] + E[i].b[0]) / 2, (E[i].a[1] + E[i].b[1]) / 2];
    const left = m.len - run, edge = key => { const q = []; for (let i = i1; i >= i0; i--) q.push(E[i][key]); return q; };   // each from where the strip was last read, back to v
    // a line laid from its new end p: p, the strip's edge as read (leaving out what lies within a step of p), then its own clean dots
    const lay = (p, strip, own) => { const q = strip.filter(q => Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.3), o = [p];
      if (q.length) { const d = Math.hypot(q[0][0] - p[0], q[0][1] - p[1]), N = Math.floor(d / 0.25); for (let i = 1; i < N; i++) o.push([p[0] + (q[0][0] - p[0]) * i / N, p[1] + (q[0][1] - p[1]) * i / N]); }   // straight on to p from where the strip was last read
      return [...o, ...q, ...own]; };
    const take = () => { for (const x of [mx, e.l, e.r]) if (x) usedE.add(x[0]); usedV.add(v); n++; sideMemo.clear(); };
    if (!e.l || !e.r) {   // one line of the map only: the strip's other edge is a new line, from the meeting point to where the strip closes
      if (!shut || left <= SKIP + 1) continue;
      const T = mid(i1), rest = line.slice(i1 + 1).filter(q => Math.hypot(q[0] - T[0], q[1] - T[1]) > 0.3); if (rest.length < 2) continue;
      const x = e.r || e.l, V = vertices[v], vT = vertices.length, g = edges[x[0]], key = e.r ? 'a' : 'b';
      // the map's line passes the meeting point: of its own dots, those behind the point (not beside the stretch read) are kept,
      // and of the strip's edge, what was read with the color beyond it in view
      const j8 = Math.min(line.length - 1, 8), tl = Math.hypot(line[j8][0] - V[0], line[j8][1] - V[1]) || 1, t = [(line[j8][0] - V[0]) / tl, (line[j8][1] - V[1]) / tl];
      let own = (e.r ? sd.r : sd.l).own; for (let i = own.length - 1; i >= 0; i--) if ((own[i][0] - V[0]) * t[0] + (own[i][1] - V[1]) * t[1] > -0.5) { own = own.slice(i + 1); break; }
      const seen = []; for (let i = i1; i >= i0; i--) if (Math.hypot(E[i][key][0] - line[i][0], E[i][key][1] - line[i][1]) < HALF - 0.5) seen.push(E[i][key]);
      if (own.length < 2 || seen.length < 2) continue;
      const P = [V, ...E.slice(i0, i1 + 1).map(q => q[e.r ? 'b' : 'a']).filter(q => Math.hypot(q[0] - V[0], q[1] - V[1]) > 0.3 && Math.hypot(q[0] - T[0], q[1] - T[1]) > 0.3), T];
      setFrom(x, lay(T, seen, own)); setFrom(mx, [T, ...rest]);
      vertices.push(T); members.push([T]); if (x[1]) g.a = vT; else g.b = vT; if (mx[1]) m.a = vT; else m.b = vT;
      const L = mx[1] ? m.left : m.right, R = mx[1] ? m.right : m.left, kn = edges.length;
      edges.push({ id: nextId++, a: v, b: vT, pts: flat(P), left: e.r ? L : e.w, right: e.r ? e.w : R, len: elen(P) });
      endsAt[v] = [...endsAt[v].filter(y => y[0] !== k && y !== x), [kn, true]]; endsAt.push([mx, x, [kn, false]]); take(); continue;
    }
    if (shut && left > SKIP + 1) {   // the strip closes on the way: the meeting point belongs there
      const T = mid(i1), rest = line.slice(i1 + 1).filter(q => Math.hypot(q[0] - T[0], q[1] - T[1]) > 0.3); if (rest.length < 2) continue;
      setFrom(e.l, lay(T, edge('b'), sd.l.own)); setFrom(e.r, lay(T, edge('a'), sd.r.own)); setFrom(mx, [T, ...rest]);
      vertices[v] = T; members[v] = [T]; take(); continue;
    }
    // open as far as it can be read: it closes where its two edges meet when carried on. When that is at the far
    // meeting point, both edges run on to it and the line goes. The point itself is put where they meet when the
    // strip's color is on its far side too: then the two edges touch there, and that is all that places it. When
    // something else lies there (the strip runs on under it), the point stays where that puts it.
    if (V2 === v || deadV.has(V2)) continue;
    const was = vertices[V2], C = shut ? mid(i1) : closes(E, i1, line) ?? (left <= SKIP + 1 ? was : null);   // (read right up to the far meeting point: it closes there)
    if (!C || (left > SKIP + 1 && Math.hypot(C[0] - was[0], C[1] - was[1]) > CLOSE_NEAR)) continue;
    const L = mx[1] ? m.left : m.right, R = mx[1] ? m.right : m.left, o2 = endsAt[V2].filter(x => x[0] !== k), t2 = o2.length === 2 && pick(o2, L, R);
    let T = was;
    if (t2 && regs[t2.w].color === regs[e.w].color) {   // the two lines beyond pass through the point too: each as the straight line through its dots clear of the point
      const beyond = o2.map(y => { const P = []; let d = 0, q = null; for (const p of ptsFrom(y)) { if (Math.hypot(p[0] - was[0], p[1] - was[1]) <= CLOSE_NEAR) continue; if (q) d += Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > run / 3) break; P.push(p); q = p; } return P.length >= 8 ? lineOf(P) : null; }).filter(Boolean);
      const B = closes(E, i1, line, beyond); T = B && Math.hypot(B[0] - was[0], B[1] - was[1]) <= CLOSE_NEAR ? B : C;
    }
    const far = Math.hypot(T[0] - was[0], T[1] - was[1]);
    const blend = x => ptsFrom(x).length - (x === e.l ? sd.l : sd.r).own.length, bl = blend(e.l), br = blend(e.r), own = (x, b) => ptsFrom(x).slice(b);   // its clean dots, as the line is after its far end is moved
    // the other lines at that meeting point end where it has gone to (one of them may be the far end of an edge of the strip)
    for (const y of endsAt[V2]) { if (y[0] === k) continue; usedE.add(y[0]); if (far < 1e-9) continue; const q = ptsFrom(y).filter(p => Math.hypot(p[0] - was[0], p[1] - was[1]) > far + 0.3 && Math.hypot(p[0] - T[0], p[1] - T[1]) > 0.3); if (q.length) setFrom(y, [T, ...q]); }
    setFrom(e.l, lay(T, edge('b'), own(e.l, bl))); setFrom(e.r, lay(T, edge('a'), own(e.r, br)));
    for (const x of [e.l, e.r]) { const g = edges[x[0]]; if (x[1]) g.a = V2; else g.b = V2; }
    vertices[V2] = T; members[V2] = [...members[V2], T];
    endsAt[V2] = [...endsAt[V2].filter(x => x[0] !== k), e.l, e.r]; endsAt[v] = []; deadV.add(v); dead.add(k); usedV.add(V2); take();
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

// Where two curves cross. a1, a2: curve A's dots either side of the crossing, each list going away from it; b1,
// b2: curve B's. Each curve is one fit through both of its sides (spanFit), and they are crossed within NEAR_PX of
// the gap between their dots. Returns { A, B (the fits), ua, ub (their parameters at the crossing), p } or null.
// The straight line through a run of dots: a point on it and its direction.
function lineOf(P) {
  let mx = 0, my = 0; for (const p of P) { mx += p[0]; my += p[1]; } mx /= P.length; my /= P.length;
  let sxx = 0, sxy = 0, syy = 0; for (const p of P) { const x = p[0] - mx, y = p[1] - my; sxx += x * x; sxy += x * y; syy += y * y; }
  const th = Math.atan2(2 * sxy, sxx - syy) / 2; return { c: [mx, my], d: [Math.cos(th), Math.sin(th)] };
}
// The point nearest to all of some lines (least squares): where two meet, or the best meeting point of more.
function meet(lines) {
  let a = 0, b = 0, c = 0, u = 0, v = 0;
  for (const { c: [x, y], d } of lines) { const nx = -d[1], ny = d[0], k = nx * x + ny * y; a += nx * nx; b += nx * ny; c += ny * ny; u += nx * k; v += ny * k; }
  const den = a * c - b * b; return Math.abs(den) < 1e-6 ? null : [(u * c - v * b) / den, (a * v - b * u) / den];
}
// Where a strip that is still open where its reading ends closes: its two edges, each taken as the straight line
// through the last third of what was read of it (a strip's edges are curves, and a straight line holds only close to
// where it is carried on from), carried on to where they meet; with more lines given (others
// known to pass through the same point), the point nearest to them all. Null when that is further ahead than the
// strip has been read: a strip closes within its own length, not at a set distance.
function closes(E, i1, line, more = []) {
  let read = 0; for (let i = 1; i <= i1; i++) read += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  let i0 = i1, d = 0; while (i0 > 0 && d < read / 3) { d += Math.hypot(line[i0][0] - line[i0 - 1][0], line[i0][1] - line[i0 - 1][1]); i0--; }
  if (i1 - i0 < 4) return null;
  const run = key => { const P = []; for (let i = i0; i <= i1; i++) P.push(E[i][key]); return lineOf(P); };
  const T = meet([run('a'), run('b'), ...more]); if (!T) return null;
  const end = [(E[i1].a[0] + E[i1].b[0]) / 2, (E[i1].a[1] + E[i1].b[1]) / 2], from = [(E[i0].a[0] + E[i0].b[0]) / 2, (E[i0].a[1] + E[i0].b[1]) / 2];
  const ahead = (T[0] - end[0]) * (end[0] - from[0]) + (T[1] - end[1]) * (end[1] - from[1]);
  return ahead >= 0 && Math.hypot(T[0] - end[0], T[1] - end[1]) <= read ? T : null;
}
function cross(a1, a2, b1, b2) {
  const A = spanFit(chain(a1), 0, chain(a2), 0), B = spanFit(chain(b1), 0, chain(b2), 0); if (!A || !B) return null;
  const pts = C => { const lo = C.u1 - NEAR_PX, hi = C.u2 + NEAR_PX, N = Math.max(8, Math.ceil((hi - lo) / 0.1)), o = []; for (let i = 0; i <= N; i++) { const u = lo + (hi - lo) * i / N; o.push([u, C.at(u)]); } return o; };
  const qa = pts(A), qb = pts(B), ma = (A.u1 + A.u2) / 2; let best = null;
  for (let i = 1; i < qa.length; i++) { const [ax, ay] = qa[i - 1][1], rx = qa[i][1][0] - ax, ry = qa[i][1][1] - ay;
    for (let j = 1; j < qb.length; j++) { const [cx, cy] = qb[j - 1][1], sx = qb[j][1][0] - cx, sy = qb[j][1][1] - cy, den = rx * sy - ry * sx; if (Math.abs(den) < 1e-14) continue;
      const t = ((cx - ax) * sy - (cy - ay) * sx) / den, w = ((cx - ax) * ry - (cy - ay) * rx) / den; if (t < 0 || t >= 1 || w < 0 || w >= 1) continue;
      const ua = qa[i - 1][0] + t * (qa[i][0] - qa[i - 1][0]), ub = qb[j - 1][0] + w * (qb[j][0] - qb[j - 1][0]);
      if (!best || Math.abs(ua - ma) < Math.abs(best.ua - ma)) best = { A, B, ua, ub, p: [ax + t * rx, ay + t * ry] }; } }
  return best;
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
