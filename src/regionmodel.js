// The regions model, for images with several flat colors: the image is a map of regions that share their
// boundaries, and every boundary is fitted once and used by both sides.
//
//   regions      - connected areas of one color (src/trace/planar.js); one is the background. They are building
//                  blocks and stay as found: nothing is combined automatically.
//   edges        - the line where two regions meet, traced once, with the region on each side
//   meeting pts  - where three or more regions meet. Points under MERGE_PX apart are one meeting point, so a
//                  crossing of two lines is one point; so are two a little further apart whose lines pair up
//                  into two curves that cross (the blend of colors smeared the crossing: mergeCrossings).
//                  Curves crossing at a shallow angle, whose thin wedges or lens the color map loses, are
//                  read from the pixels and rebuilt (src/trace/shallow.js, strip.js).
//   your shapes  - made by joining regions that touch: the outline of the regions together, without the
//                  boundaries between them. A new shape each time; its regions stay (hidden, to start with).
//   hidden       - regions and shapes can be hidden: they stay here and can be used, but are left out of the SVG.
//
// What gets fitted follows what is shown. An edge is active if it is on the outline of a visible region or
// shape. A meeting point is an anchor where three or more active edges meet; where only two do, it dissolves
// and the line runs on through it. A line (stretch) is a run of active edges from anchor to anchor, or a closed
// loop with no anchor on it. Every visible outline is a loop of whole lines. Each line is fitted once, in one
// direction, with its ends fixed on its anchors (src/fitopen.js; a closed loop uses the closed-outline fitter
// unchanged), and is used reversed by the neighbour on its other side, so both have identical numbers. At an
// anchor, two lines that continue each other get one shared direction there, so the line through has no kink;
// the lines that end there meet it at a corner. Which lines continue each other is read when the image is traced,
// past the blend at each meeting point (runThrough, src/trace/crossings.js); a line too short for that falls back
// on its end directions (opposite within THROUGH_DEG).
//
// No DOM here: the page (src/app.js) and the command line use it.
import { partitionSteps, planarMap, UP } from './trace/planar.js';
import { smooth as smoothImage } from './trace/smooth.js';
import { junctionData, trace } from './trace/trace.js';
import { analyseSteps } from './trace/regions.js';
import { prepare, prepareOpen, junctions, shapeNoise, endDirection, resample, smooth, round2, STEP, PREP, roundingPx } from './prep.js';
import { detectDefaults, savedDetect, mapCorners } from './detect.js';
import { Shape } from './fit.js';
import { OpenShape } from './fitopen.js';
import { rint, npMedian } from './num.js';
import { EXPORT_DEFAULTS, okHex, r2, num } from './svg.js';
import { readRaster } from './raster.js';
import { resolveShallow } from './trace/shallow.js';
import { sharpenCorners } from './trace/tips.js';
import { placeEdges } from './trace/subpixel.js';
import { outward, pairUp, across, sideCurve, bridge, onThrough, crossingAt, placeAt, cleanFrom, CROSS_LEN, BRIDGE_LEN, SKIP, MOVE_PX, FIT_PX } from './trace/crossings.js';

export const MERGE_PX = 1.5;      // meeting points this close (straight-line distance, px) and joined by an edge
export const MERGE_LEN = 2.5;     // no longer than this along the pixel cracks are one meeting point
export const SPECK_PX = 6;        // specks of one color smaller than this (px) are merged into the color around them
export const THROUGH_DEG = 20;    // two lines whose end directions are opposite within this run straight through
const COS_THROUGH = Math.cos(THROUGH_DEG * Math.PI / 180);
export const RELAY_MIN = 8;       // a line's last dots at a meeting point are laid again only if it is this long (px)
export const RELAY_OFF = 0.75;    // ... and its curve passes within this (px) of the meeting point
const unit = (x, y) => { const l = Math.hypot(x, y); return l > 1e-12 ? [x / l, y / l] : [1, 0]; };

// ================================================================ which model
// One flat ink on transparency (or dark on light) is traced as ink, exactly as before (src/trace/trace.js);
// anything with several flat colors becomes a map of regions. Returns { kind: 'ink', D } or { kind: 'regions', R }.
export function* traceImage(rgba, W, H, options = {}) {
  if (options.smooth) { rgba = smoothImage(rgba, W, H, options.smooth); yield; }   // the measuring tool's (tools/measure/truth.mjs --smooth)
  if (options.simplify) return { kind: 'regions', R: yield* traceRegions(rgba, W, H, options) };
  if (options.channel && options.channel !== 'auto') return { kind: 'ink', D: yield* trace(rgba, W, H, options) };
  const an = yield* analyseSteps(rgba, W, H), opaque = an.cols.filter(c => c[3] >= 128).length;
  if (!(an.clear >= 0 && opaque === 1) && an.comps.length && !options.stacked) return { kind: 'regions', R: yield* traceRegions(rgba, W, H, options) };
  return { kind: 'ink', D: yield* trace(rgba, W, H, options, an) };
}

// ================================================================ the map (once per image)
// A generator (yields so a page stays responsive). Returns R:
//   w, h (the canvas, source px), crop { x, y, w, h } in the source, palette ['#rrggbb'], background (palette
//   index or -1), noise, regions [{ id, color (palette index or -1), area, background, clear, cycles, bbox,
//   outer (area inside the outer loop) }], edges [{ id (index in the planar map, stable), a, b (vertex, -1 for
//   a closed loop), pts (Float64Array x,y), left, right, len }], vertices [[x, y]], L / LW / LH (label map at UP x)
//   corners [vertex]: drawn corners and sharp tips, each a vertex between the two parts of the line it divides; an
//   edge's end at one carries the direction it leaves in (da at a, db at b; src/trace/tips.js)
// options: speckArea (specks smaller than this many px are merged into the color around them; 6 unless given) and
// colorTol (regions.js MERGE unless given), the page's detection settings (src/detect.js)
export function* traceRegions(rgba, W, H, options = {}) {
  const speckArea = options.speckArea != null ? options.speckArea : SPECK_PX;
  const P = yield* (options.simplify ? partitionSteps(rgba, W, H, speckArea, options.colorTol != null ? options.colorTol : undefined, true, options.simplify)
    : options.colorTol != null ? partitionSteps(rgba, W, H, speckArea, options.colorTol) : partitionSteps(rgba, W, H, speckArea)), G = planarMap(P.L, P.W, P.H); yield;
  const regs = P.regions, bgR = regs.findIndex(r => r.background);
  // the canvas: the whole image, or (on transparency) the area around the colored regions as the ink path crops it
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (bgR < 0 || regs[bgR].clear) {
    let a0 = Infinity, b0 = Infinity, a1 = -1, b1 = -1;
    for (let q = 0; q < P.L.length; q++) { const l = P.L[q]; if (l < 0 || l === bgR || regs[l].clear) continue; const x = q % P.W, y = (q - x) / P.W; if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    if (a1 >= 0) {
      const xs0 = Math.floor(a0 / UP), xs1 = Math.floor(a1 / UP), ys0 = Math.floor(b0 / UP), ys1 = Math.floor(b1 / UP);
      const pad = rint(0.025 * Math.max(ys1 - ys0 + 1, xs1 - xs0 + 1)) + 2;
      y0 = Math.max(ys0 - pad, 0); y1 = Math.min(ys1 + pad + 1, H); x0 = Math.max(xs0 - pad, 0); x1 = Math.min(xs1 + pad + 1, W);
    }
  }
  const w = x1 - x0, h = y1 - y0;
  // meeting points: merge those joined by a tiny edge
  const elen = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; };
  const nv = G.vertices.length, par = Array.from({ length: nv }, (_, i) => i), find = v => { while (par[v] !== v) v = par[v] = par[par[v]]; return v; };
  const tiny = G.edges.map(e => e.a >= 0 && e.b >= 0 && e.a !== e.b && elen(e.pts) <= MERGE_LEN && Math.hypot(G.vertices[e.a][0] - G.vertices[e.b][0], G.vertices[e.a][1] - G.vertices[e.b][1]) <= MERGE_PX);
  G.edges.forEach((e, i) => { if (tiny[i]) { const a = find(e.a), b = find(e.b); if (a !== b) par[Math.max(a, b)] = Math.min(a, b); } });
  // a crossing smeared over two meeting points by the blend: merged when its four lines pair up into two curves
  mergeCrossings(G, tiny, find, par, elen);
  const vid = new Map(), vertices = [], sums = [];
  for (let v = 0; v < nv; v++) { const r = find(v); if (!vid.has(r)) { vid.set(r, vertices.length); vertices.push(null); sums.push([0, 0, 0]); } const s = sums[vid.get(r)]; s[0] += G.vertices[v][0]; s[1] += G.vertices[v][1]; s[2]++; }
  sums.forEach((s, i) => { vertices[i] = [s[0] / s[2] - x0, s[1] / s[2] - y0]; });
  // where the meeting points merged into each lay: the blend spreads around all of them
  const members = vertices.map(() => []);
  for (let v = 0; v < nv; v++) members[vid.get(find(v))].push([G.vertices[v][0] - x0, G.vertices[v][1] - y0]);
  const edges = [];
  G.edges.forEach((e, id) => {
    if (tiny[id]) return;
    const m = e.pts.length, pts = new Float64Array(2 * m);
    for (let i = 0; i < m; i++) { pts[2 * i] = e.pts[i][0] - x0; pts[2 * i + 1] = e.pts[i][1] - y0; }
    const a = e.a >= 0 ? vid.get(find(e.a)) : -1, b = e.b >= 0 ? vid.get(find(e.b)) : -1;
    if (a >= 0) { pts[0] = vertices[a][0]; pts[1] = vertices[a][1]; pts[2 * m - 2] = vertices[b][0]; pts[2 * m - 1] = vertices[b][1]; }
    edges.push({ id, a, b, pts, left: e.left, right: e.right, len: elen(e.pts) });
  });
  // curves crossing at a shallow angle, where the map lost the thin wedges or the lens between them
  yield;
  const known = resolveShallow(edges, vertices, members, regs, P.cols, { rgba, W, H, x0, y0, L: P.L, LW: P.W });
  yield;
  // corners and sharp tips the map rounded off, redrawn where their two edges meet
  const tips = sharpenCorners(edges, vertices, members, r => P.cols[regs[r].color], { rgba, w: W, h: H, x0, y0 });
  for (const ps of known.values()) for (const p of ps) for (const x of [p.a, p.b]) if (!x[1] && tips.moved.has(x[0])) x[0] = tips.moved.get(x[0]);
  yield;
  const through = runThrough(edges, vertices, members, known);
  yield;
  // regions and their outlines (loops of edges with the region on the left)
  const regions = regs.map((r, i) => ({ id: i, colorKey: r.color, area: r.area, background: r.background, clear: r.clear }));
  const halves = regions.map(() => []);
  edges.forEach((e, k) => { if (e.left >= 0) halves[e.left].push([k, 1]); if (e.right >= 0) halves[e.right].push([k, -1]); });
  for (const r of regions) { r.cycles = cycles(edges, halves[r.id]); const [bb, outer] = cycleBox(edges, r.cycles); r.bbox = bb; r.outer = outer; }
  // palette: colors of the regions, largest outline first (as the stacked model numbered them), then the background
  const hexOf = k => { const c = P.cols[k], a = Math.max(c[3], 1.0); return '#' + [0, 1, 2].map(q => rint(Math.min(255, c[q] * 255 / a)).toString(16).padStart(2, '0')).join(''); };
  const palette = [], pal = new Map(), pidx = k => { if (!pal.has(k)) { pal.set(k, palette.length); palette.push(hexOf(k)); } return pal.get(k); };
  const byOuter = regions.filter(r => !r.background && !r.clear).sort((a, b) => (b.outer - a.outer) || (a.id - b.id));
  for (const r of byOuter) pidx(r.colorKey);
  let background = -1;
  if (bgR >= 0 && !regs[bgR].clear) background = pidx(regs[bgR].color);
  for (const r of regions) r.color = r.clear ? -1 : pidx(r.colorKey);
  // the noise floor: median edge roughness of the regions' outer loops (as for traced shapes)
  const rough = [];
  for (const r of byOuter) {
    const c = r.cycles.find(c => c.area > 0); if (!c) continue;
    const v = shapeNoise(round2(smooth(resample(loopPts(edges, c.h))))); if (v !== null) rough.push(v); yield;
  }
  const noise = rough.length ? npMedian(rough) : 0.15;
  // Then each edge's dots are placed from the pixels' blend, finer than the map's grid (subpixel.js). This comes
  // after the noise floor, which stands for how finely the map reads an edge: every tolerance downstream is set
  // against it (a fit good to it, a corner sharper than it). Read on the placed dots it would come out higher, not
  // lower: most of it is the measure's own window fits against samples 0.5 px apart, and a straighter line has
  // fewer samples. And it comes after the map's own work on its lines (shallow crossings, tips, lines run on through
  // a meeting point), which reads the lines as the map drew them: run on placed dots, the compass's star lost the
  // circle running through its inner meeting points.
  placeEdges(edges, r => P.cols[regs[r].color], { rgba, w: W, h: H, x0, y0 });
  for (const e of edges) e.len = elen(Array.from({ length: e.pts.length / 2 }, (_, i) => [e.pts[2 * i], e.pts[2 * i + 1]]));
  return { w, h, crop: { x: x0, y: y0, w, h }, palette, background, noise, regions, edges, vertices, through, corners: tips.corners, L: P.L, LW: P.W, LH: P.H, bgRegion: bgR, speckArea, simplified: P.simplified,
    rgba: cropRGBA(rgba, W, x0, y0, w, h) };
}
// G's edge i as points leaving its a end (atA) or its b end
const gPts = (e, atA) => atA ? e.pts : e.pts.slice().reverse();
function mergeCrossings(G, tiny, find, par, elen) {
  const ends = new Map(), pos = new Map(), cnt = new Map();
  const add = (r, end) => { if (!ends.has(r)) ends.set(r, []); ends.get(r).push(end); };
  G.vertices.forEach((v, i) => { const r = find(i), p = pos.get(r) || [0, 0]; pos.set(r, [p[0] + v[0], p[1] + v[1]]); cnt.set(r, (cnt.get(r) || 0) + 1); });
  for (const [r, p] of pos) pos.set(r, [p[0] / cnt.get(r), p[1] / cnt.get(r)]);
  G.edges.forEach((e, i) => { if (tiny[i] || e.a < 0) return; add(find(e.a), { i, atA: true }); add(find(e.b), { i, atA: false }); });
  const cand = G.edges.map((e, i) => i).filter(i => { const e = G.edges[i]; return !tiny[i] && e.a >= 0 && find(e.a) !== find(e.b) && elen(e.pts) <= CROSS_LEN; })
    .sort((i, j) => elen(G.edges[i].pts) - elen(G.edges[j].pts) || i - j);
  for (const i of cand) {
    const e = G.edges[i], ra = find(e.a), rb = find(e.b);
    if (ra === rb || ends.get(ra).length !== 3 || ends.get(rb).length !== 3) continue;
    const o1 = ends.get(ra).filter(x => x.i !== i), o2 = ends.get(rb).filter(x => x.i !== i);
    if (o1.length !== 2 || o2.length !== 2 || o1.some(x => o2.some(y => y.i === x.i))) continue;
    const pts = x => {   // a short line read on through its far meeting point
      const e = G.edges[x.i], p = gPts(e, x.atA), far = find(x.atA ? e.b : e.a);
      if (elen(e.pts) > BRIDGE_LEN || far === ra || far === rb || !ends.has(far)) return p;
      return onThrough(p, ends.get(far).filter(y => y.i !== x.i).map(y => gPts(G.edges[y.i], y.atA)));
    };
    if (!crossingAt(pos.get(ra), pos.get(rb), o1.map(pts), o2.map(pts))) continue;
    tiny[i] = true;
    const keep = Math.min(ra, rb), gone = Math.max(ra, rb);
    par[gone] = keep; ends.set(keep, [...o1, ...o2]); ends.delete(gone);
    const pa = pos.get(ra), pb = pos.get(rb), na = cnt.get(ra), nb = cnt.get(rb);
    pos.set(keep, [(pa[0] * na + pb[0] * nb) / (na + nb), (pa[1] * na + pb[1] * nb) / (na + nb)]); cnt.set(keep, na + nb);
  }
}
// Which lines run on through each meeting point, and the meeting point moved onto those curves (src/trace/
// crossings.js). Moves the vertices and the ends of their edges. Returns Map(vertex -> { pairs: [{ a, b, t }],
// read: Set of the ends that could be read }), where a and b are ends [edge, atA] and t the direction (unit) the
// curve leaves along b.
function runThrough(edges, vertices, members, known = new Map()) {
  const endsAt = vertices.map(() => []);
  edges.forEach((e, k) => { if (e.a < 0) return; endsAt[e.a].push([k, true]); endsAt[e.b].push([k, false]); });
  const ptsOf = ([k, atA]) => { const p = edges[k].pts, m = p.length / 2, o = []; for (let q = 0; q < m; q++) { const i = atA ? q : m - 1 - q; o.push([p[2 * i], p[2 * i + 1]]); } return o; };
  const readOf = x => {   // a short line read on through its far meeting point
    const e = edges[x[0]], far = x[1] ? e.b : e.a, p = ptsOf(x);
    if (e.len > BRIDGE_LEN || far === (x[1] ? e.a : e.b) || endsAt[far].length < 3) return p;
    return onThrough(p, endsAt[far].filter(y => y[0] !== x[0]).map(ptsOf), members[far]);
  };
  const out = new Map(), sidesAt = new Map(), curvesAt = new Map(), ownAt = new Map(), paired = new Set();
  endsAt.forEach((ends, v) => {
    if (ends.length < 3) return;
    if (known.has(v)) {   // a crossing rebuilt from its curves (src/trace/shallow.js): its pairs and place are known
      const ps = known.get(v); for (const p of ps) { paired.add(endKey(p.a)); paired.add(endKey(p.b)); }
      out.set(v, { pairs: ps, read: new Set(ends.map(endKey)) }); return;
    }
    // each line as samples leaving the point, read from where its own dots are clean: the blend reaches SKIP px, and
    // further where two of the lines leave close together (the tip of the region between them is lost, and their
    // dots are drawn across it)
    const c = vertices[v], sides = ends.map(x => { const S = outward(c, readOf(x), members[v]); S.skip = cleanFrom(S); return S; }), { pairs, read } = pairUp(sides);
    const curves = pairs.map(([i, j]) => across(sides[i], sides[j]));
    const ps = pairs.map(([i, j], q) => ({ a: ends[i], b: ends[j], t: curves[q] ? curves[q].t : null })).filter(p => p.t);
    for (const p of ps) { paired.add(endKey(p.a)); paired.add(endKey(p.b)); }
    out.set(v, { pairs: ps, read: new Set(ends.filter((x, i) => read[i]).map(endKey)) });
    // one curve through and one line ending on it: where that line, carried on past the blend, meets the curve
    const run = curves.filter(Boolean), stubs = ends.map((x, i) => i).filter(i => read[i] && !pairs.some(([a, b]) => a === i || b === i));
    if (run.length === 1 && stubs.length === 1) { const sc = sideCurve(sides[stubs[0]]); if (sc) run.push(sc); }
    sidesAt.set(v, sides); curvesAt.set(v, run);
    // each line's own curve here, for laying its last dots again once the point is placed: the curve through for
    // a pair (its first line at -s, its second at s), the line's own fit for one that ends here
    const own = ends.map(() => null);
    pairs.forEach(([i, j], q) => { if (curves[q]) { own[i] = { at: curves[q].at, sgn: -1 }; own[j] = { at: curves[q].at, sgn: 1 }; } });
    ends.forEach((x, i) => { if (!own[i] && read[i]) { const sc = sideCurve(sides[i]); if (sc) own[i] = { at: sc.at, sgn: 1, stub: true }; } });
    ownAt.set(v, { own, was: c.slice(), skip: sides.map(S => S.skip) });
  });
  // short lines the curve they are part of runs along: bridged from the lines either side, closest first
  const cand = [];
  edges.forEach((e, k) => {
    if (e.a < 0 || e.a === e.b || e.len > BRIDGE_LEN || !sidesAt.has(e.a) || !sidesAt.has(e.b)) return;
    if (paired.has(endKey([k, true])) || paired.has(endKey([k, false]))) return;
    endsAt[e.a].forEach((x, i) => { if (x[0] === k || paired.has(endKey(x))) return;
      endsAt[e.b].forEach((y, j) => { if (y[0] === k || y[0] === x[0] || paired.has(endKey(y))) return;
        const B = bridge(sidesAt.get(e.a)[i], sidesAt.get(e.b)[j], e.len); if (B) cand.push({ k, x, y, B }); }); });
  });
  cand.sort((p, q) => p.B.off - q.B.off || p.k - q.k);
  for (const { k, x, y, B } of cand) {
    const ka = endKey([k, true]), kb = endKey([k, false]);
    if ([ka, kb, endKey(x), endKey(y)].some(z => paired.has(z))) continue;
    [ka, kb, endKey(x), endKey(y)].forEach(z => paired.add(z));
    const e = edges[k];
    out.get(e.a).pairs.push({ a: x, b: [k, true], t: B.t0 }); out.get(e.b).pairs.push({ a: [k, false], b: y, t: B.t1 });
    if (!curvesAt.get(e.a).length) curvesAt.set(e.a, [{ at: B.at }]);
    if (!curvesAt.get(e.b).length) curvesAt.set(e.b, [{ at: s => B.at(s + e.len) }]);
  }
  const moved = [];
  for (const [v, curves] of curvesAt) { const c = vertices[v], to = placeAt(c, curves, MOVE_PX + Math.max(...sidesAt.get(v).map(S => S.skip)) - SKIP); if (to !== c) moved.push([v, to]); }
  for (const [v, to] of moved) {
    vertices[v] = to;
    for (const [k, atA] of endsAt[v]) { const p = edges[k].pts, j = atA ? 0 : p.length - 2; p[j] = to[0]; p[j + 1] = to[1]; }
  }
  // The last dots of each line at a meeting point lie in the blend: the map draws them toward the other lines there
  // (a line ending on another hooks along it for a pixel or two). They are laid again along the line's own curve,
  // read past the blend, from the meeting point out to its first clean dot. Short lines keep their dots.
  const flat = q => { const o = new Float64Array(2 * q.length); q.forEach((p, i) => { o[2 * i] = p[0]; o[2 * i + 1] = p[1]; }); return o; };
  for (const [v, { own, was, skip }] of ownAt) {
    const V = vertices[v], blend = [was, ...members[v]];
    endsAt[v].forEach((x, i) => {
      const C = own[i], e = edges[x[0]]; if (!C || e.len < RELAY_MIN || e.a === e.b) return;
      const pts = ptsOf(x); let d = 0, first = -1;
      for (let q = 1; q < pts.length; q++) { d += Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]); if (d > skip[i] && blend.every(b => Math.hypot(pts[q][0] - b[0], pts[q][1] - b[1]) > SKIP)) { first = q; break; } }
      if (first < 0 || d > e.len - SKIP - 1) return;
      // where on the curve the first clean dot and the meeting point are
      const near = (p, lo, hi) => { let best = lo, bd = Infinity; for (let u = lo; u <= hi; u += 0.05) { const q = C.at(C.sgn * u), g = Math.hypot(q[0] - p[0], q[1] - p[1]); if (g < bd) { bd = g; best = u; } } return [best, bd]; };
      // (whether it is the line's curve is judged over the clean dots of the first SKIP px, not the first dot alone:
      // the dots lie on a quarter-pixel staircase, and one of them may stand off a curve that the rest keep to. Judged
      // by that one dot, the red band's edge through the rocket's flame at 1.5x kept its dots hooked toward the
      // meeting point, and its fit turned 60 degrees there)
      const [u1] = near(pts[first], 0, d + 2), [u0, off0] = near(V, -MOVE_PX - skip[i], u1);
      let sum = 0, cnt = 0; for (let q = first, g = 0; q < pts.length && g <= SKIP; q++) { if (q > first) g += Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]); sum += near(pts[q], u1 - 1, u1 + g + 1)[1]; cnt++; }
      if (sum / cnt > FIT_PX || off0 > RELAY_OFF || u1 - u0 < 0.5) return;
      // along the curve, shifted so that it starts on the meeting point (the shift fades out by the clean dot)
      const c0 = C.at(C.sgn * u0), gap = [V[0] - c0[0], V[1] - c0[1]], out = [V], n = Math.max(2, Math.round((u1 - u0) / 0.25));
      for (let q = 1; q < n; q++) { const u = u0 + (u1 - u0) * q / n, w = 1 - q / n, c = C.at(C.sgn * u); out.push([c[0] + gap[0] * w, c[1] + gap[1] * w]); }
      out.push(...pts.slice(first));
      e.pts = flat(x[1] ? out : out.reverse()); let len = 0; for (let q = 1; q < out.length; q++) len += Math.hypot(out[q][0] - out[q - 1][0], out[q][1] - out[q - 1][1]); e.len = len;
      // a line that ends here leaves in its curve's direction
      if (C.stub) { const c1 = C.at(C.sgn * (u0 + 0.25)), dir = unit(c1[0] - c0[0], c1[1] - c0[1]); if (x[1]) e.da = dir; else e.db = dir; }
    });
  }
  return out;
}
const endKey = ([k, atA]) => `${k}${atA ? 'a' : 'b'}`;
function cropRGBA(rgba, W, x0, y0, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) out.set(rgba.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + cw) * 4), y * cw * 4);
  return out;
}
// half-edge [k, dir]: edge k walked forward (dir 1) or backward (-1)
const hStart = (E, [k, d]) => d > 0 ? E[k].a : E[k].b;
const hEnd = (E, [k, d]) => d > 0 ? E[k].b : E[k].a;
function hDir(E, [k, d], atEnd) {   // direction of travel leaving the start (or arriving at the end)
  const p = E[k].pts, m = p.length / 2;
  let i0, i1; if (d > 0) { i0 = atEnd ? m - 2 : 0; i1 = atEnd ? m - 1 : 1; } else { i0 = atEnd ? 1 : m - 1; i1 = atEnd ? 0 : m - 2; }
  return unit(p[2 * i1] - p[2 * i0], p[2 * i1 + 1] - p[2 * i0 + 1]);
}
// chain half-edges (each with the inside on its left) into loops. At a point where the inside touches itself,
// the next half-edge is the sharpest left turn, which keeps to the same corner of the inside.
export function cycles(E, hs) {
  const out = [], from = new Map(), used = new Set(), id = h => h[0] * 2 + (h[1] > 0 ? 0 : 1);
  for (const h of hs) { if (E[h[0]].a < 0) { out.push({ h: [h] }); used.add(id(h)); continue; } const v = hStart(E, h); if (!from.has(v)) from.set(v, []); from.get(v).push(h); }
  for (const h0 of hs) {
    if (used.has(id(h0))) continue;
    const cyc = [h0]; used.add(id(h0)); let h = h0;
    for (let guard = 0; guard < 100000; guard++) {
      const v = hEnd(E, h), cand = from.get(v) || [];
      let next = null;
      if (cand.length === 1) next = cand[0];
      else { const din = hDir(E, h, true); let best = -Infinity;
        for (const c of cand) { const dout = hDir(E, c, false), cr = din[0] * dout[1] - din[1] * dout[0], dt = din[0] * dout[0] + din[1] * dout[1], turn = Math.atan2(-cr, dt);
          if (turn > best && (c === h0 || !used.has(id(c)))) { best = turn; next = c; } } }
      if (!next || next === h0 || id(next) === id(h0)) break;
      if (used.has(id(next))) break;
      cyc.push(next); used.add(id(next)); h = next;
    }
    out.push({ h: cyc });
  }
  for (const c of out) c.area = loopArea(loopPts(E, c.h));
  return out;
}
// the points of a loop of half-edges (x, y interleaved, no repeated end)
export function loopPts(E, hs) {
  const o = [];
  for (const [k, d] of hs) { const p = E[k].pts, m = p.length / 2, closed = E[k].a < 0;
    for (let q = 0; q < m; q++) { const i = d > 0 ? q : m - 1 - q; if (q === 0 && o.length && !closed) continue; o.push(p[2 * i], p[2 * i + 1]); } }
  if (hs.length && E[hs[0][0]].a >= 0) o.length -= 2;   // the last point is the first again
  return Float64Array.from(o);
}
// area inside, positive for a loop with the inside on the left (counterclockwise as seen, with y down)
function loopArea(p) { let s = 0; const n = p.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; s += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]; } return -s / 2; }
function cycleBox(E, cs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, outer = 0;
  for (const c of cs) { for (const [k] of c.h) { const p = E[k].pts; for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); } } if (c.area > outer) outer = c.area; }
  return [[x0, y0, x1, y1], outer];
}

// ================================================================ the model: regions, your shapes, choices
// detect: the detection settings it was traced with (src/detect.js); fit and corner apply to its fitters
export function createRegionModel(R, name = 'image.png', detect = null) {
  const M = { kind: 'regions', detect: detect ? { ...detect } : detectDefaults(), R, D: { w: R.w, h: R.h, crop: R.crop, rgba: R.rgba }, name, stem: name.replace(/\.[^.]*$/, '') || 'image', noise: R.noise,
    palette: [], bg: { fill: null }, X: { ...EXPORT_DEFAULTS, seams: true, raster: readRaster() }, objects: [], lines: new Map(), fits: new Map(), prepped: new Map(),
    stretches: [], byKey: new Map(), nextShape: 1, note: '' };
  let n = 0;
  const regs = R.regions.filter(r => !r.background).sort((a, b) => (b.outer - a.outer) || (a.id - b.id));
  for (const r of R.regions) if (!r.background) M.objects.push({ kind: 'region', r: r.id, num: ++n, name: `Region ${n}`, fill: null, hidden: false, z: 0, area: r.area, bbox: r.bbox, cycles: r.cycles, parts: [], i: M.objects.length });
  regs.forEach((r, z) => { M.objects.find(o => o.r === r.id).z = z; });
  detectedRegionColors(M);
  return M;
}
export function detectedRegionColors(M) {
  M.palette = M.R.palette.map(hex => ({ hex, op: 1 })); M.X.inherit = null;
  for (const o of M.objects) { if (o.kind === 'region') { const c = M.R.regions[o.r].color; o.fill = c >= 0 ? M.palette[c] : null; } }
  for (const o of M.objects) if (o.kind === 'shape') o.fill = shapeDefaultFill(M, o.members);
  M.bg.fill = M.R.background >= 0 ? M.palette[M.R.background] : null;
}
const regionObj = (M, r) => M.objects.find(o => o.kind === 'region' && o.r === r);
function shapeDefaultFill(M, members) {
  let best = null; for (const r of members) if (!best || M.R.regions[r].area > M.R.regions[best].area) best = r;
  const o = best === null ? null : regionObj(M, best); return o ? o.fill : null;
}
export const paintOrder = M => M.objects.slice().sort((a, b) => a.z - b.z || a.i - b.i);
// regions that touch along an edge are neighbours; a set of regions is joinable if it is all one piece
export function connected(M, members) {
  const set = new Set(members); if (set.size < 2) return false;
  const adj = new Map([...set].map(r => [r, []]));
  for (const e of M.R.edges) if (set.has(e.left) && set.has(e.right)) { adj.get(e.left).push(e.right); adj.get(e.right).push(e.left); }
  const first = [...set][0], seen = new Set([first]), q = [first];
  while (q.length) for (const v of adj.get(q.pop())) if (!seen.has(v)) { seen.add(v); q.push(v); }
  return seen.size === set.size;
}
function shapeCycles(M, members) {
  const set = new Set(members), hs = [];
  M.R.edges.forEach((e, k) => { const L = set.has(e.left), Rr = set.has(e.right); if (L && !Rr) hs.push([k, 1]); else if (Rr && !L) hs.push([k, -1]); });
  return cycles(M.R.edges, hs);
}
// join regions into a new shape: on top, filled like its largest region; the regions are hidden (they stay)
export function joinRegions(M, members, opts = {}) {
  members = [...new Set(members)].sort((a, b) => a - b);
  const cyc = shapeCycles(M, members), [bbox] = cycleBox(M.R.edges, cyc), id = M.nextShape++;
  const z = M.objects.reduce((t, o) => Math.max(t, o.z), -1) + 1;
  const o = { kind: 'shape', id, name: `Shape ${id}`, members, fill: opts.fill !== undefined ? opts.fill : shapeDefaultFill(M, members), hidden: !!opts.hidden, z, area: members.reduce((t, r) => t + M.R.regions[r].area, 0), bbox, cycles: cyc, parts: [], i: M.objects.length };
  M.objects.push(o);
  if (opts.hideMembers !== false) for (const r of members) { const ro = regionObj(M, r); if (ro) ro.hidden = true; }
  return o;
}
export function deleteShape(M, o) {
  const i = M.objects.indexOf(o); if (i < 0 || o.kind !== 'shape') return false;
  M.objects.splice(i, 1); M.objects.forEach((q, j) => { q.i = j; }); renumber(M); return true;
}
function renumber(M) { const zs = paintOrder(M); zs.forEach((o, z) => { o.z = z; }); }
// stacking: move an object past its nearest neighbour in paint order
export function restackObj(M, o, dir) {
  const zs = paintOrder(M), i = zs.indexOf(o), j = i + dir; if (j < 0 || j >= zs.length) return false;
  [zs[i], zs[j]] = [zs[j], zs[i]]; zs.forEach((q, z) => { q.z = z; }); return true;
}

// ---------------------------------------------------------------- lines
const hk = ([k, d], E) => `${E[k].id}${d > 0 ? '+' : '-'}`;
function cmpSeq(a, b) { for (let i = 0; i < Math.min(a.length, b.length); i++) { if (a[i] !== b[i]) return a[i] - b[i]; } return a.length - b.length; }
const seqNum = (seq, E) => seq.flatMap(([k, d]) => [E[k].id, d]);
const rev = seq => seq.slice().reverse().map(([k, d]) => [k, -d]);
// Work out what is shown: active edges, anchors, lines, which lines run through which anchors, and a fitter for
// each line (made now, fitted later). Returns the fitters that still need fitting.
export function compute(M) {
  const E = M.R.edges, nv = M.R.vertices.length, vis = M.objects.filter(o => !o.hidden);
  drawnLoops(M);
  const active = new Uint8Array(E.length);
  for (const o of vis) for (const c of o.drawn) for (const [k] of c.h) active[k] = 1;
  const deg = new Int32Array(nv), leave = Array.from({ length: nv }, () => []);
  E.forEach((e, k) => { if (!active[k] || e.a < 0) return; deg[e.a]++; deg[e.b]++; leave[e.a].push([k, 1]); leave[e.b].push([k, -1]); });
  const hard = M.hard || (M.hard = new Set(M.R.corners || []));
  const anchor = v => deg[v] >= 3 || (deg[v] === 2 && hard.has(v)), used = new Uint8Array(E.length), found = [];
  const walk = h0 => {
    const seq = [h0]; used[h0[0]] = 1; let h = h0;
    for (;;) {
      const v = hEnd(E, h); if (anchor(v)) break;
      const nx = leave[v].find(c => !(c[0] === h[0] && c[1] === -h[1]));
      if (!nx || (nx[0] === h0[0] && nx[1] === h0[1])) break;
      if (used[nx[0]]) break;
      seq.push(nx); used[nx[0]] = 1; h = nx;
    }
    return seq;
  };
  for (let v = 0; v < nv; v++) if (anchor(v)) for (const h of leave[v]) if (!used[h[0]]) found.push({ seq: walk(h), closed: false });
  E.forEach((e, k) => { if (!active[k] || used[k]) return; if (e.a < 0) { used[k] = 1; found.push({ seq: [[k, 1]], closed: true }); return; } found.push({ seq: walk([k, 1]), closed: true }); });
  // canonical direction and key
  const stretches = [], byKey = new Map(), edgeSt = new Map();
  for (const f of found) {
    let seq = f.seq;
    if (f.closed) { let mi = 0; seq.forEach(([k], i) => { if (E[k].id < E[seq[mi][0]].id) mi = i; }); seq = [...seq.slice(mi), ...seq.slice(0, mi)]; if (seq[0][1] < 0) { seq = rev(seq); seq = [seq[seq.length - 1], ...seq.slice(0, -1)]; } }
    else { const r = rev(seq); if (cmpSeq(seqNum(r, E), seqNum(seq, E)) < 0) seq = r; }
    const key = (f.closed ? 'c:' : 'o:') + seq.map(h => hk(h, E)).join('.');
    const st = { key, seq, closed: f.closed, va: f.closed ? -1 : hStart(E, seq[0]), vb: f.closed ? -1 : hEnd(E, seq[seq.length - 1]), i: stretches.length };
    seq.forEach(([k, d], pos) => edgeSt.set(k, { st, pos, d }));
    stretches.push(st); byKey.set(key, st);
  }
  // prepared samples (cached by line) and directions at the ends
  for (const st of stretches) {
    let pr = M.prepped.get(st.key);
    if (!pr) {
      const pts = st.closed ? loopPts(E, st.seq) : openPts(E, st.seq);
      pr = st.closed ? prepare(pts) : prepareOpen(pts);
      if (!st.closed) { pr.d0 = endDirection(pr.p, false); pr.d1 = endDirection(pr.p, true); }
      M.prepped.set(st.key, pr);
    }
    st.pr = pr;
    if (!st.closed) { st.t0 = pr.d0.slice(); st.t1 = [-pr.d1[0], -pr.d1[1]]; st.thr = [null, null];
      // at a corner, and where a line ends on a meeting point, the way it leaves is known from the trace (src/trace/tips.js, runThrough)
      const [k0, d0] = st.seq[0], [k1, d1] = st.seq[st.seq.length - 1], da = d0 > 0 ? E[k0].da : E[k0].db, db = d1 > 0 ? E[k1].db : E[k1].da;
      if (da) st.t0 = da.slice(); if (db) st.t1 = [-db[0], -db[1]]; }
  }
  // lines that run straight through an anchor share one direction there
  const ends = new Map();
  for (const st of stretches) if (!st.closed) { for (const [e, v] of [[0, st.va], [1, st.vb]]) { if (!ends.has(v)) ends.set(v, []); ends.get(v).push({ st, e, d: e === 0 ? st.pr.d0 : st.pr.d1 }); } }
  M.anchors = new Set();
  // which end of which edge a line's end is (as R.through names them)
  const edgeEnd = (st, e) => { const [k, d] = e === 0 ? st.seq[0] : st.seq[st.seq.length - 1]; return endKey([k, (e === 0) === (d > 0)]); };
  const join = (a, b, t) => {   // t: travel from a's line into b's
    for (const [x, lv] of [[a, [-t[0], -t[1]]], [b, t]]) { if (x.e === 0) x.st.t0 = lv; else x.st.t1 = [-lv[0], -lv[1]]; }
    a.st.thr[a.e] = { st: b.st, e: b.e }; b.st.thr[b.e] = { st: a.st, e: a.e };
  };
  for (const [v, list] of ends) {
    M.anchors.add(v);
    if (hard.has(v) && list.length < 3) continue;   // a corner: its two lines do not continue each other
    const taken = new Set(), R = M.R.through && M.R.through.get(v);
    list.forEach(x => { x.k = edgeEnd(x.st, x.e); });
    // read past the blend (src/trace/crossings.js)
    if (R) for (const p of R.pairs) {
      const i = list.findIndex(x => x.k === endKey(p.a)), j = list.findIndex(x => x.k === endKey(p.b));
      if (i < 0 || j < 0 || taken.has(i) || taken.has(j) || list[i].st === list[j].st) continue;
      taken.add(i); taken.add(j); join(list[i], list[j], p.t);
    }
    // lines too short to be read past the blend: by the directions at their ends
    const pairs = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const a = list[i], b = list[j];
      if (a.st === b.st || taken.has(i) || taken.has(j) || (R && R.read.has(a.k) && R.read.has(b.k))) continue;
      const dt = a.d[0] * b.d[0] + a.d[1] * b.d[1]; if (dt < -COS_THROUGH) pairs.push([dt, i, j]); }
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    for (const [, i, j] of pairs) { if (taken.has(i) || taken.has(j)) continue; taken.add(i); taken.add(j);
      const a = list[i], b = list[j]; join(a, b, unit(b.d[0] - a.d[0], b.d[1] - a.d[1])); }
  }
  // a fitter per line, kept as long as the line and its end directions stay the same
  const todo = [];
  for (const st of stretches) {
    const fk = st.closed ? st.key : `${st.key}|${[...st.t0, ...st.t1].map(v => v.toFixed(4)).join(',')}|${+!!st.thr[0]}${+!!st.thr[1]}`;
    let f = M.fits.get(fk);
    if (!f) { f = makeFitter(M, st); M.fits.set(fk, f); }
    st.f = f; f.st = st; if (!f.built || !f.scanned) todo.push(f);
  }
  M.stretches = stretches; M.byKey = byKey; M.edgeSt = edgeSt;
  for (const o of M.objects) o.parts = o.hidden ? [] : partsOf(M, o);
  return todo;
}
function openPts(E, seq) {
  const o = [];
  seq.forEach(([k, d], j) => { const p = E[k].pts, m = p.length / 2; for (let q = j ? 1 : 0; q < m; q++) { const i = d > 0 ? q : m - 1 - q; o.push(p[2 * i], p[2 * i + 1]); } });
  return Float64Array.from(o);
}
const x100 = v => rint(v * 100);
// the largest corner rounding in px: the page's setting is a share of the drawing (prep.js roundingPx)
const rmaxOf = M => roundingPx(M.detect.rounding, M.R.w, M.R.h);
function makeFitter(M, st) {
  const pr = st.pr, n = pr.p.x.length, p = new Array(2 * n);
  for (let i = 0; i < n; i++) { p[2 * i] = x100(pr.p.x[i]); p[2 * i + 1] = x100(pr.p.y[i]); }
  if (!pr.junc) pr.junc = pr.ell ? [] : junctions(pr.p, pr.corners, pr.lines, M.noise, !st.closed, PREP.bends, rmaxOf(M));
  const raw = { p, c: pr.corners.slice(), cand: pr.cand.slice(), parent: -1, fill: -1, hidden: '', z: 0, ell: pr.ell, lines: pr.lines.map(l => l.slice()), j: pr.junc.map(junctionData) };
  let f;
  if (st.closed) f = new Shape(0, raw, M.noise);
  else { raw.t0 = st.t0; raw.t1 = st.t1; raw.lock = [!!st.thr[0], !!st.thr[1]]; f = new OpenShape(0, raw, M.noise); }
  f.key = st.key; f.settle = M.detect.fit;
  const s = M.lines.get(st.key);
  if (s) {
    if (typeof s.corners === 'string' && s.corners.length === f.junc.length) f.cst = [...s.corners].map(c => c === 's');
    f.off = Math.round(+s.offset || 0); if (f.ell) f.useEll = !s.curves;
  }
  return f;
}
// remember a line's choices (they belong to the line, so both neighbours see them)
export function saveLine(M, f) {
  const s = {}; if (f.off) s.offset = f.off;
  if (f.cst.some((v, q) => v !== !!f.junc[q].s)) s.corners = f.cst.map(v => v ? 's' : 'r').join('');
  if (f.ell && !f.useEll) s.curves = true;
  if (Object.keys(s).length) M.lines.set(f.key, s); else M.lines.delete(f.key);
}
// an object's outline as loops of whole lines: [{ parts: [{ st, rev }] }]
// Every object is painted solid: a hole in it is drawn only where what sits in the hole (an object whose one outer
// loop is exactly that hole) is a cut-out: shown, with no fill. Where that object is filled (it is painted over
// the solid object) or hidden, the hole is left out of the object's outline, points, lines and path. A hole with no
// object in it (the background shows through) stays a hole. Sets o.drawn (the loops drawn) on every object.
export function drawnLoops(M) {
  const key = c => c.h.map(([k]) => k).sort((a, b) => a - b).join(','), byOuter = new Map();
  for (const o of M.objects) { const out = o.cycles.filter(c => c.area > 0); if (out.length !== 1) continue; const k = key(out[0]); if (!byOuter.has(k)) byOuter.set(k, []); byOuter.get(k).push(o); }
  for (const o of M.objects) o.drawn = o.cycles.filter(c => {
    if (c.area > 0) return true;
    const inside = (byOuter.get(key(c)) || []).filter(q => q !== o);
    return !inside.length || inside.some(q => !q.hidden && !q.fill);
  });
}
function partsOf(M, o) {
  const E = M.R.edges, out = [];
  for (const c of o.drawn) {
    const hs = c.h; let q0 = hs.findIndex(h => { const v = hStart(E, h); return v >= 0 && M.anchors.has(v) && M.edgeSt.get(h[0]) && !M.edgeSt.get(h[0]).st.closed; });
    if (q0 < 0) { const es = M.edgeSt.get(hs[0][0]); if (!es) { out.push(null); continue; } out.push([{ st: es.st, rev: es.d !== hs[0][1] }]); continue; }
    const parts = []; let q = 0;
    while (q < hs.length) { const h = hs[(q0 + q) % hs.length], es = M.edgeSt.get(h[0]); if (!es) { parts.length = 0; break; }
      parts.push({ st: es.st, rev: es.d !== h[1] }); q += es.st.seq.length; }
    out.push(parts.length ? parts : null);
  }
  return out.filter(Boolean);
}
// the pieces of one part in the object's direction: [{ c, line, kind }]
function partSegs(part) {
  const C = part.st.f.curves(), g = C.segs;
  if (!part.rev) return g;
  const k = g.length, o = [];
  for (let j = 0; j < k; j++) { const s = g[k - 1 - j], c = s.c;
    o.push({ c: [c[6], c[7], c[4], c[5], c[2], c[3], c[0], c[1]], line: s.line, kind: part.st.closed ? g[(2 * k - 2 - j) % k].kind : j === k - 1 ? 'end' : g[k - 2 - j].kind }); }
  return o;
}
// does the line in `a` continue smoothly into the line in `b` at the anchor between them (in the object's direction)?
function through(a, b) {
  if (a.st.closed || b.st.closed) return false;
  const ea = a.rev ? 0 : 1, eb = b.rev ? 1 : 0, t = a.st.thr[ea];
  return !!t && t.st === b.st && t.e === eb;
}
// every loop of an object: { segs, ell } where ell is an exact circle/ellipse written as arcs
export function loopsOf(o) {
  return o.parts.map(parts => {
    if (parts.length === 1 && parts[0].st.closed) { const f = parts[0].st.f; if (f.ell && f.useEll) return { ell: f.ell, rev: parts[0].rev, f }; }
    const segs = [];
    parts.forEach((p, i) => { const s = partSegs(p).map(x => ({ ...x })); if (!p.st.closed) s[s.length - 1].kind = through(p, parts[(i + 1) % parts.length]) ? 'smooth' : 'corner'; segs.push(...s); });
    return { segs };
  });
}
export function ready(o) { return o.parts.every(ps => ps.every(p => p.st.f.built && p.st.f.scanned)); }
export function objPoints(o) { let t = 0; for (const ps of o.parts) for (const p of ps) t += p.st.f.npts(); return t; }
export function objLines(o) { const s = new Set(); for (const ps of o.parts) for (const p of ps) s.add(p.st); return [...s]; }
export function objError(o) {   // rms over the whole outline (px) and the largest shift anywhere
  let E = 0, L = 0, px = 0;
  for (const st of objLines(o)) { const C = st.f.curves(); E += C.rms * C.rms * st.f.perimeter; L += st.f.perimeter; px = Math.max(px, C.px); }
  return { rms: L ? Math.sqrt(E / L) : 0, px };
}
// path data for an object, at full precision (for drawing) or at the export options
export function dObj(o, X) {
  const n = X ? (v => num(v, X)) : (v => String(Math.round(v * 100) / 100)), mini = X && X.minify;
  const join = a => mini ? a.reduce((t, v, i) => t + (i && v[0] !== '-' ? ' ' : '') + v, '') : a.join(' ');
  let d = '';
  for (const lp of loopsOf(o)) {
    if (lp.ell) { const e = lp.ell, sw = lp.rev ? '1' : '0', arc = [n(e.rx), n(e.ry), n(e.rot), '1', sw];
      d += 'M' + join([n(e.x1), n(e.y1)]) + 'A' + join([...arc, n(e.x2), n(e.y2)]) + 'A' + join([...arc, n(e.x1), n(e.y1)]) + 'Z'; continue; }
    const g = lp.segs; if (!g.length) continue;
    d += 'M' + join([n(g[0].c[0]), n(g[0].c[1])]);
    for (const q of g) d += q.line ? 'L' + join([n(q.c[6]), n(q.c[7])]) : 'C' + join([2, 3, 4, 5, 6, 7].map(j => n(q.c[j])));
    d += 'Z';
  }
  return d;
}
// the open path of one line (for seam strokes and for highlighting), in its own direction
export function dLine(st, X) {
  const n = X ? (v => num(v, X)) : (v => String(Math.round(v * 100) / 100)), mini = X && X.minify;
  const join = a => mini ? a.reduce((t, v, i) => t + (i && v[0] !== '-' ? ' ' : '') + v, '') : a.join(' ');
  const f = st.f;
  if (f.ell && f.useEll) { const e = f.ell, arc = [n(e.rx), n(e.ry), n(e.rot), '1', '0']; return 'M' + join([n(e.x1), n(e.y1)]) + 'A' + join([...arc, n(e.x2), n(e.y2)]) + 'A' + join([...arc, n(e.x1), n(e.y1)]) + 'Z'; }
  const g = f.curves().segs; let d = 'M' + join([n(g[0].c[0]), n(g[0].c[1])]);
  for (const q of g) d += q.line ? 'L' + join([n(q.c[6]), n(q.c[7])]) : 'C' + join([2, 3, 4, 5, 6, 7].map(j => n(q.c[j])));
  return st.closed ? d + 'Z' : d;
}
// for each visible filled object: the lines it shares with a visible, filled, opaque object painted above it.
// Painted under that neighbour as a thin stroke in the object's own color, they close the hairline a renderer
// leaves where two anti-aliased edges meet; the neighbour covers the stroke, so nothing gets fatter.
export function seamLines(M) {
  const order = paintOrder(M).filter(o => !o.hidden && o.fill), owner = new Map();
  const out = new Map(order.map(o => [o, []]));
  order.forEach((o, z) => { for (const st of objLines(o)) { if (!owner.has(st)) owner.set(st, []); owner.get(st).push(z); } });
  order.forEach((o, z) => { for (const st of objLines(o)) if (owner.get(st).some(z2 => z2 > z && order[z2].fill.op >= 1)) out.get(o).push(st); });
  return out;
}
export const SEAM_WIDTH = 1;   // px of the export canvas at 1x; set with the export option "Close seams"

// ================================================================ SVG
export function frameOf(M) {
  const X = M.X; let x0 = 0, y0 = 0, x1 = M.R.w, y1 = M.R.h;
  const L = M.objects.filter(o => o.fill && !o.hidden);
  if (X.crop === 'tight' && L.length) { x0 = Math.min(...L.map(s => s.bbox[0])); y0 = Math.min(...L.map(s => s.bbox[1])); x1 = Math.max(...L.map(s => s.bbox[2])); y1 = Math.max(...L.map(s => s.bbox[3])); }
  const pad = X.pad / 100 * Math.max(x1 - x0, y1 - y0); x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  if (X.square) { const w = x1 - x0, h = y1 - y0, sd = Math.max(w, h); x0 -= (sd - w) / 2; y0 -= (sd - h) / 2; x1 = x0 + sd; y1 = y0 + sd; }
  return [r2(x0), r2(y0), r2(x1 - x0), r2(y1 - y0)];
}
const escX = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function svgRegions(M) {
  const X = M.X, nl = X.minify ? '' : '\n', [fx, fy, fw, fh] = frameOf(M), whole = fx === 0 && fy === 0;
  const col = c => c === X.inherit ? 'currentColor' : okHex(c.hex) ? c.hex : '#000000';
  const paint = c => `fill="${col(c)}"` + (c.op < 1 ? ` fill-opacity="${r2(c.op)}"` : '');
  const t = X.title.trim(), bg = M.bg, seams = X.seams ? seamLines(M) : null;
  let body = '';
  for (const o of paintOrder(M)) { if (!o.fill || o.hidden) continue;
    const id = X.ids ? `id="${o.kind === 'shape' ? 'shape' : 'region'}-${o.kind === 'shape' ? o.id : o.num}" ` : '';
    body += `<path ${id}${paint(o.fill)} fill-rule="evenodd" d="${dObj(o, X)}"/>${nl}`;
    const sl = seams && seams.get(o);
    if (sl && sl.length) body += `<path fill="none" stroke="${col(o.fill)}" stroke-width="${SEAM_WIDTH}" stroke-linejoin="round" vector-effect="non-scaling-stroke" d="${sl.map(st => dLine(st, X)).join('')}"/>${nl}`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fx} ${fy} ${fw} ${fh}" width="${fw}" height="${fh}"${t ? ` role="img" aria-label="${escX(t)}"` : ''}>${nl}` +
    (t ? `<title>${escX(t)}</title>${nl}` : '') +
    (bg.fill ? `<rect ${whole ? '' : `x="${fx}" y="${fy}" `}width="${fw}" height="${fh}" ${paint(bg.fill)}/>${nl}` : '') + body + `</svg>${nl}`;
}

// ================================================================ choices and the working file (version 3)
export function regionSettings(M) {
  const { palette, bg, X } = M, ix = c => c ? palette.indexOf(c) : null;
  const regs = M.objects.filter(o => o.kind === 'region'), shapes = M.objects.filter(o => o.kind === 'shape');
  const lines = {}; for (const [k, v] of [...M.lines].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) lines[k] = v;
  return { model: 'regions', image: M.name, regions: regs.length, background: ix(bg.fill),
    colors: palette.map(c => c.hex), opacity: palette.map(c => c.op),
    hidden: regs.filter(o => o.hidden).map(o => o.num), fill: regs.map(o => ix(o.fill)),
    yourShapes: shapes.map(o => ({ n: o.id, members: o.members.map(r => regionObj(M, r).num), fill: ix(o.fill), hidden: o.hidden })),
    order: paintOrder(M).map(o => o.kind === 'shape' ? `s${o.id}` : `r${o.num}`), lines, export: { ...X, inherit: X.inherit ? palette.indexOf(X.inherit) : null, raster: { ...X.raster } }, ...detectOut(M) };
}
const detectOut = M => { const d = savedDetect(M.detect); return d ? { detect: d } : {}; };
function applyExport(M, e) {
  const X = M.X, palette = M.palette;
  Object.assign(X, { crop: e.crop === 'tight' ? 'tight' : 'image', pad: Math.min(Math.max(+e.pad || 0, 0), 50), square: !!e.square, title: String(e.title || ''), ids: !!e.ids,
    prec: [0, 1, 2].includes(+e.prec) ? +e.prec : 2, minify: !!e.minify, seams: e.seams === undefined ? true : !!e.seams, inherit: e.inherit != null && palette[e.inherit] ? palette[e.inherit] : null, raster: readRaster(e.raster) });
}
// Apply saved choices. Returns a note for the person when something could not be carried over, or ''.
// A version 1 or 2 file for a multi-color image was made with the old stacked shapes, which do not map onto
// regions: its colors and export options still apply, the rest cannot.
export function applyRegionSettings(M, o) {
  if (!o || typeof o !== 'object') throw new Error('not a working file');
  const sameColors = Array.isArray(o.colors) && o.colors.length === M.R.palette.length;
  if (o.model !== 'regions') {
    if (sameColors) { M.palette.forEach((c, i) => { c.hex = String(o.colors[i]); if (Array.isArray(o.opacity) && o.opacity[i] != null) c.op = Math.min(Math.max(+o.opacity[i], 0), 1); });
      M.bg.fill = o.background == null || o.background < 0 ? null : M.palette[o.background] || null; }
    if (o.export) applyExport(M, o.export);
    return `This working file was made with the older stacked shapes, so only its ${sameColors ? 'colors and ' : ''}export options could be carried over; points, corners, fills, stacking and hidden shapes were not.`;
  }
  if (o.regions != null && o.regions !== M.objects.filter(q => q.kind === 'region').length) throw new Error(`that file is for an image with ${o.regions} regions; this one has ${M.objects.filter(q => q.kind === 'region').length}`);
  if (Array.isArray(o.colors)) M.palette = o.colors.map((hex, i) => ({ hex: String(hex), op: Array.isArray(o.opacity) && o.opacity[i] != null ? Math.min(Math.max(+o.opacity[i], 0), 1) : 1 }));
  const pal = i => i == null || i < 0 ? null : M.palette[i] || null;
  M.bg.fill = pal(o.background);
  const regs = M.objects.filter(q => q.kind === 'region'), byNum = new Map(regs.map(q => [q.num, q]));
  regs.forEach((q, i) => { q.fill = Array.isArray(o.fill) && i < o.fill.length ? pal(o.fill[i]) : q.fill; q.hidden = Array.isArray(o.hidden) && o.hidden.includes(q.num); });
  M.objects = regs.slice(); M.nextShape = 1;
  for (const s of Array.isArray(o.yourShapes) ? o.yourShapes : []) {
    const members = (s.members || []).map(n => byNum.get(n)).filter(Boolean).map(q => q.r); if (!members.length) continue;
    M.nextShape = Math.max(M.nextShape, +s.n || 1);
    const sh = joinRegions(M, members, { fill: pal(s.fill), hidden: !!s.hidden, hideMembers: false }); sh.id = +s.n || sh.id; sh.name = `Shape ${sh.id}`;
    M.nextShape = Math.max(M.nextShape, sh.id + 1);
  }
  if (Array.isArray(o.order)) { const rank = new Map(o.order.map((k, i) => [k, i])); for (const q of M.objects) { const k = q.kind === 'shape' ? `s${q.id}` : `r${q.num}`; if (rank.has(k)) q.z = rank.get(k); } renumber(M); }
  M.lines = new Map(Object.entries(o.lines || {}).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => { const { pins, ...rest } = v; return [k, rest]; }).filter(([, v]) => Object.keys(v).length));   // pins in older files are left out
  M.fits.clear();   // fitters pick up the lines' choices when they are made
  if (o.export) applyExport(M, o.export);
  return '';
}
export const WORK_VERSION = 3;

// ================================================================ detection settings changed (src/detect.js)
// the fit tolerance: every fitter takes it. Returns the shown lines' fitters, to refit; the others (kept for lines
// not shown now) are marked unfitted, so they are refitted when shown again.
export function setRegionFit(M, v) {
  M.detect.fit = v; const shown = new Set(M.stretches.map(st => st.f));
  for (const f of M.fits.values()) { f.settle = v; if (!shown.has(f)) { f.built = false; f.scanned = false; f.cache = null; } }
  return [...shown];
}
// the largest corner rounding: corners found again on every line; switched corners go to the new corner at the same
// place. Returns { todo: shown fitters whose corners changed, lost: switched corners that had nowhere to go }.
export function setRegionCorner(M, v) {
  M.detect.rounding = v; const shown = new Set(M.stretches.map(st => st.f)), todo = []; let lost = 0;
  for (const [key, pr] of M.prepped) pr.junc = pr.ell ? [] : junctions(pr.p, pr.corners, pr.lines, M.noise, key.startsWith('o:'), PREP.bends, rmaxOf(M));
  for (const f of M.fits.values()) {
    const pr = M.prepped.get(f.key); if (!pr) continue;
    const J = pr.junc.map(junctionData);
    if (JSON.stringify(J) === JSON.stringify(f.junc)) continue;
    const m = mapCorners(f.junc, f.cst, J, f.n, !!f.open); lost += m.lost;
    f.junc = J; f.raw = { ...f.raw, j: J }; f.cst = m.cst; f.cache = null; saveLine(M, f);
    if (shown.has(f)) todo.push(f); else { f.built = false; f.scanned = false; }
  }
  return { todo, lost };
}
// Traced again (smallest shape kept, color tolerance): if the regions come out the same (count, and each one's place
// and size), every choice carries over; line choices too if the lines between them are the same. Otherwise only the
// export options carry over. Called before fitting. Returns a sentence for the person, or ''.
export function carryRegions(old, M) {
  const A = old.R.regions, B = M.R.regions;
  const same = A.length === B.length && A.every((a, i) => { const b = B[i]; return !!a.background === !!b.background && Math.abs(a.area - b.area) <= Math.max(2, 0.02 * a.area) && a.bbox.every((v, q) => Math.abs(v - b.bbox[q]) <= 1.5); });
  if (!same) {
    applyExport(M, { ...old.X, inherit: null });
    return 'The regions changed, so fills, hidden regions, your shapes, the order and line choices were reset.';
  }
  const o = regionSettings(old), E1 = old.R.edges, E2 = M.R.edges;
  const sameLines = E1.length === E2.length && E1.every((e, i) => e.id === E2[i].id && e.left === E2[i].left && e.right === E2[i].right && e.pts.length === E2[i].pts.length);
  if (!sameLines) o.lines = {};
  applyRegionSettings(M, o);
  return sameLines || !old.lines.size ? '' : 'The lines between regions changed, so their point and corner choices were reset.';
}

// ================================================================ holes
// An object sits in a hole of another when its one outer loop is exactly an inner loop (a hole) of the other's
// outline: with no fill it is a cut-out of that object (the hole shows what is behind it). Returns Map(object ->
// the object it sits in); where several have that hole (a region and a shape joined from it), a shown one first,
// then your shape, then the smallest.
export function holeParents(M) {
  const key = c => c.h.map(([k]) => k).sort((a, b) => a - b).join(','), inner = new Map(), out = new Map();
  for (const o of M.objects) for (const c of o.cycles) if (c.area < 0) { const k = key(c); if (!inner.has(k)) inner.set(k, []); inner.get(k).push(o); }
  for (const o of M.objects) {
    const outer = o.cycles.filter(c => c.area > 0); if (outer.length !== 1) continue;
    const cand = (inner.get(key(outer[0])) || []).filter(p => p !== o); if (!cand.length) continue;
    cand.sort((a, b) => (+a.hidden - +b.hidden) || (+(b.kind === 'shape') - +(a.kind === 'shape')) || (a.area - b.area) || (a.i - b.i));
    out.set(o, cand[0]);
  }
  return out;
}
