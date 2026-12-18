// How closely a trace follows the edges of the drawing it was made from (not part of `node --test` on its own; the
// bee's figures are held by test/truth.test.mjs). For an image with a source SVG beside it in test/images
// (<name>.source.svg, and <name>.source.json with the map from SVG units to image pixels), works out which parts of
// the source's outlines can be seen once its shapes are painted in order, and where two of them meet (a junction:
// where one edge ends on another, or two cross). It ignores how the shapes were stacked: only what the picture shows.
// Then it scores the app's best-fit SVG against those edges:
//   off edge   - fitted outline further than 1 px from any visible edge of the source
//   missed     - visible source edge further than 1 px from the fitted outlines (a corner cut off, a feature lost)
//   kink       - a corner in the fit (over 12 degrees) where the source edge is smooth (turns by no more than that at
//                one point) and no junction is near (not the point of a sliver, where the fit's line turns straight
//                back: that is two edges meeting, judged by off/missed), nor the end of an edge where it goes from
//                sight under a shape of the same color (there the outline seen ends, however sharply)
//   corner     - a corner drawn in the source (its outline turns by over 20 degrees at one point, in plain sight) that
//                the fit has no corner at
//   junction   - a junction the fit has no corner at
//   through    - an edge that runs on smoothly through a junction but bends there in the fit (the fit splits it in
//                two lines at the junction and fits each alone); a fitted line that runs on past the junction along
//                it with no corner of its own there is that edge (where an edge splits in two, the corner is on the
//                other line)
// It also scores how well the fit explains the picture, which needs no source: the fitted SVG is painted and compared
// with the image pixel by pixel (mean difference, and the places it is far off). With a source, the source's own
// score is the reference: what the true drawing gets against this image (not zero, and a fit can score a little
// under it: the program that made the image blends edge pixels its own way). Painting and comparing is a measurement
// only; nothing in the app does it.
//   node tools/measure/truth.mjs bee [--svg traced.svg] [--out DIR]
//   node tools/measure/truth.mjs --all [--out DIR]      one row of figures for every image with a source
// --smooth RADIUS,RANGE,PASSES smooths each image first (src/trace/smooth.js), to measure what that costs a drawing.
// --svg scores a given SVG (in image pixels) in place of the app's best fit; --out writes DIR/<name>.truth.svg, the
// image with the visible edges, the fit and every finding numbered over it. An image without a source (cat) gets the
// picture score alone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSVG, similarity, outlines, painter, parsePath, at } from './svgtruth.mjs';
import { MERGE } from '../../src/trace/regions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEG = Math.PI / 180;
export let OPTIONS = {};   // trace options for the app's best fit (--smooth RADIUS,RANGE,PASSES)
export const LIMITS = { off: 1, missed: 1, kink: 12, cusp: 170, near: 2.5, through: 10, far: 120, corner: 1.5 };
const CORNER_DEG = 20;   // a turn in the source over this is a corner the fit must find

// The visible edges of the source: outline samples (every 0.1 px) with the colours either side differing by at
// least the tracer's own colour tolerance, and the junctions where they meet.
const WIDE = 0.75;
export const metaOf = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.json`), 'utf8'));
export function truthOf(name, { step = 0.1, meta = metaOf(name) } = {}) {
  const { shapes } = readSVG(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.svg`), 'utf8'));
  const X = similarity(meta.map), paint = painter(shapes, X, meta.background), eps = 0.2;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const lines = [];
  for (const sh of shapes) for (const o of outlines(sh, X, { step, turnDeg: LIMITS.kink })) {
    for (const q of o) {
      const L = paint([q.x - q.ty * eps, q.y + q.tx * eps]), R = paint([q.x + q.ty * eps, q.y - q.tx * eps]);
      q.vis = dist(L, R) >= MERGE; q.key = q.vis ? [...L, ...R].map(v => Math.round(v / 12)).join(',') : '';
    }
    o.shape = sh.i; o.name = meta.names?.[sh.i] ?? `shape ${sh.i + 1}`; lines.push(o);
  }
  // Junctions: places on an outline where it starts or stops being seen, or where what lies either side changes.
  const per = Math.round(1.5 / step), events = [];
  lines.forEach((o, li) => {
    const n = o.length, get = k => o.closed ? o[(k + n) % n] : o[Math.max(0, Math.min(n - 1, k))];
    let last = -Infinity;
    for (let k = o.closed ? 0 : 1; k < n; k++) {
      const a = get(k - 1), b = o[k];
      if (a.vis === b.vis && a.key === b.key) continue;
      if (k - last < per) continue; last = k;
      const before = get(k - per), after = get(k + per);
      if (!before.vis && !after.vis) continue;
      // The edges seen leaving this place along the outline: which way each goes and the colours either side of it,
      // read 0.75 px off the line so a sliver too thin to be seen in the image does not count as a colour.
      const br = [];
      for (const [d, seen] of [[-1, before.vis], [1, after.vis]]) if (seen) {
        const q = get(k + d * 2 * per), A = paint([q.x - q.ty * WIDE, q.y + q.tx * WIDE]), B = paint([q.x + q.ty * WIDE, q.y - q.tx * WIDE]);
        br.push({ u: [d * q.tx, d * q.ty], key: (d > 0 ? [...A, ...B] : [...B, ...A]).map(v => Math.round(v / 12)).join(',') });
      }
      events.push({ li, k, x: b.x, y: b.y, through: before.vis && after.vis, t: [b.tx, b.ty], into: after.vis ? 1 : -1, br });
    }
  });
  const junctions = [];
  for (const e of events) {
    let J = junctions.find(j => Math.hypot(j.x - e.x, j.y - e.y) < 2.5);
    if (!J) { J = { x: e.x, y: e.y, members: [] }; junctions.push(J); }
    J.members.push(e); J.x = J.members.reduce((s, m) => s + m.x, 0) / J.members.length; J.y = J.members.reduce((s, m) => s + m.y, 0) / J.members.length;
  }
  // A junction needs two edges meeting; a lone event is an edge fading out (an anti-aliasing artefact), not one.
  // Nor is a place where one edge only hands over to another lying along it (two shapes sharing an edge, drawn a
  // hair apart): all that is seen there is one line running straight on, the same colours either side.
  const handover = J => {
    const B = []; for (const m of J.members) for (const b of m.br) if (!B.some(c => c.key === b.key && angle(c.u, b.u) < 10)) B.push(b);
    return B.length < 2 || (B.length === 2 && angle(B[0].u, [-B[1].u[0], -B[1].u[1]]) < 10);
  };
  const real = junctions.filter(j => new Set(j.members.map(m => m.li)).size > 1 && !handover(j));
  // How far a fitted corner may sit from the junction and still be its corner: where two edges meet at a shallow
  // angle a small sideways error moves the crossing a long way along them.
  for (const J of real) {
    let a = 90;
    for (const m of J.members) for (const q of J.members) if (m.li !== q.li) { const d = angle(m.t, q.t); a = Math.min(a, d, 180 - d); }
    J.angle = a; J.reach = LIMITS.near + Math.min(6, 1 / Math.sin(Math.max(a, 1) * DEG));
  }
  // Corners drawn in the source: where an outline turns at one point, with the edge seen on both sides of it. One
  // for each place (shapes that share an edge share its corners).
  // (Seen 1 px along each way: right at a sharp tip the test either side of the outline reaches past the shape.)
  // Every turn over LIMITS.kink is kept in `turns` (a fitted corner there is not a corner on a smooth edge); those over
  // CORNER_DEG are the corners a fit must find.
  const corners = [], turns = [];
  for (const o of lines) for (const c of o.corners) {
    { const n = o.length, q = o.closed ? o[(c.k + n) % n] : o[Math.max(0, Math.min(n - 1, c.k))]; turns.push({ x: q.x, y: q.y, turn: c.turn }); }
    if (c.turn <= CORNER_DEG) continue;
    const n = o.length, get = k => o.closed ? o[(k + n) % n] : o[Math.max(0, Math.min(n - 1, k))], q = get(c.k);
    const along = d => { for (let j = 1; j < n / 2; j++) { const r = get(c.k + d * j); if (Math.hypot(r.x - q.x, r.y - q.y) >= 1) return r; } return q; };
    if (!along(-1).vis || !along(1).vis) continue;
    if (!corners.some(d => Math.hypot(d.x - q.x, d.y - q.y) < 1)) corners.push({ x: q.x, y: q.y, turn: c.turn, name: o.name });
  }
  // Where an edge goes from sight the outline seen ends, and a fit may turn there as sharply as it likes (where the
  // shape over it is of another color this is a junction too).
  for (const o of lines) for (let k = 0; k < o.length; k++) {
    const q = o[k], r = o[(k + 1) % o.length]; if ((k + 1 < o.length || o.closed) && q.vis !== r.vis) { const v = q.vis ? q : r; turns.push({ x: v.x, y: v.y, turn: 180 }); }
  }
  return { name, lines, junctions: real, corners, turns, step };
}

// How well a drawing explains an image: the drawing painted as the image's pixels (each the mean of 8 x 8 samples
// where an outline passes within a pixel, one sample elsewhere) against the image. mean: |difference| a pixel summed
// over R, G and B (0..765); far: pixels over LIMITS.far off, grouped into places with how many pixels each holds.
// A see-through image pixel is taken as lying on `background`, as the drawing does.
export function pictureScore(shapes, X, background, png) {
  const W = png.width, H = png.height, paint = painter(shapes, X, background), edge = new Uint8Array(W * H);
  for (const sh of shapes) for (const o of outlines(sh, X, { step: 0.5 })) for (const q of o) {
    const x0 = Math.floor(q.x), y0 = Math.floor(q.y);
    for (let y = y0 - 1; y <= y0 + 1; y++) for (let x = x0 - 1; x <= x0 + 1; x++) if (x >= 0 && y >= 0 && x < W && y < H) edge[y * W + x] = 1;
  }
  let sum = 0; const far = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c;
    if (edge[y * W + x]) { c = [0, 0, 0]; for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) { const q = paint([x + (a + 0.5) / 8, y + (b + 0.5) / 8]); c[0] += q[0] / 64; c[1] += q[1] / 64; c[2] += q[2] / 64; } }
    else c = paint([x + 0.5, y + 0.5]);
    const i = 4 * (y * W + x), a = png.rgba[i + 3] / 255; let d = 0;
    for (let j = 0; j < 3; j++) d += Math.abs(c[j] - (png.rgba[i + j] * a + background[j] * (1 - a)));
    sum += d; if (d > LIMITS.far) far.push({ x, y, v: d });
  }
  const P = [];
  if (far.length < 20000) for (const p of far) { const g = P.find(g => Math.hypot(g.x - p.x, g.y - p.y) < 10); if (g) { g.n++; if (p.v > g.v) g.v = p.v; } else P.push({ x: p.x, y: p.y, v: p.v, n: 1 }); }
  return { mean: +(sum / W / H).toFixed(3), far: far.length, places: P.sort((a, b) => b.n - a.n).map(g => ({ ...g, v: Math.round(g.v) })) };
}

// The picture score of a source drawing through its map, and of a traced SVG: its seam strokes are not part of the
// picture, its background rectangle is, and where it has none the image's own corner pixel is the ground (white
// where that is see-through). `at` is
// where the SVG's origin lies in the image (a single-colour trace is cropped to its ink).
export function sourcePicture(name, png) {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.json`), 'utf8'));
  const { shapes } = readSVG(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.svg`), 'utf8'));
  return pictureScore(shapes, similarity(meta.map), meta.background, png);
}
export function fitPicture(svgText, png, at = [0, 0]) {
  const { shapes } = readSVG(svgText.replace(/<path\b[^>]*fill="none"[^>]*>/g, ''));
  return pictureScore(shapes, similarity({ deg: 0, scale: 1, ox: at[0], oy: at[1] }), png.rgba[3] < 255 ? [255, 255, 255] : [...png.rgba.subarray(0, 3)], png);
}
export const hasSource = name => fs.existsSync(path.join(ROOT, 'test/images', `${name}.source.svg`));

// The fitted outlines of a traced SVG: segments in image pixels, the joints between them with their turn, and dense
// samples along them. A filled path's subpaths only (seam strokes and the background rectangle are not outlines).
export function fitOf(svgText, { step = 0.1 } = {}) {
  const segs = [], joints = [], samples = []; let pid = 0;
  for (const m of svgText.matchAll(/<path\b[^>]*>/g)) {
    const tag = m[0]; if (/fill="none"/.test(tag)) continue;
    for (const sub of parsePath(tag.match(/\sd="([^"]*)"/)[1])) {
      pid++;
      sub.forEach((g, i) => {
        segs.push(g);
        const n = Math.max(2, Math.ceil(Math.hypot(g.p1[0] - g.p0[0], g.p1[1] - g.p0[1]) / step) + (g.k === 'C' ? 8 : 0));
        for (let j = 0; j < n; j++) { const e = at(g, j / n), l = Math.hypot(...e.d) || 1; samples.push({ x: e.p[0], y: e.p[1], d: [e.d[0] / l, e.d[1] / l], path: pid }); }
        if (i > 0 || sub.closed) {
          const prev = sub[(i - 1 + sub.length) % sub.length], a = at(prev, 1).d, b = at(g, 0).d;
          const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / DEG, la = Math.hypot(...a), lb = Math.hypot(...b);
          joints.push({ x: g.p0[0], y: g.p0[1], turn: Math.abs(turn), back: [-a[0] / la, -a[1] / la], out: [b[0] / lb, b[1] / lb], path: pid });
        }
      });
    }
  }
  return { segs, joints, samples };
}

// A grid for nearest-point queries.
function grid(points, cell = 2) {
  const G = new Map(), key = (i, j) => i * 100003 + j;
  for (const p of points) { const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell)); if (!G.has(k)) G.set(k, []); G.get(k).push(p); }
  return (x, y, r) => {
    let best = null, bd = Infinity; const R = Math.ceil(r / cell), i0 = Math.floor(x / cell), j0 = Math.floor(y / cell);
    for (let i = i0 - R; i <= i0 + R; i++) for (let j = j0 - R; j <= j0 + R; j++) for (const p of G.get(key(i, j)) || []) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = p; } }
    return { p: best, d: bd };
  };
}

// Group flagged points that lie within `gap` px of each other into places, each with its worst point.
function places(points, gap = 3) {
  const out = [];
  for (const p of points) {
    const P = out.find(q => q.pts.some(r => Math.hypot(r.x - p.x, r.y - p.y) < gap));
    if (P) { P.pts.push(p); if (p.v > P.worst.v) P.worst = p; } else out.push({ pts: [p], worst: p });
  }
  return out.map(P => ({ x: +P.worst.x.toFixed(1), y: +P.worst.y.toFixed(1), v: +P.worst.v.toFixed(2), n: P.pts.length, name: P.worst.name }));
}

const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) / DEG;

// The curvature radius of the source edge at a sample, over 2 px either side.
function radiusAt(o, k, step) {
  const m = Math.round(2 / step), n = o.length, g = j => o.closed ? o[(j + n) % n] : o[Math.max(0, Math.min(n - 1, j))];
  const a = g(k - m), b = g(k + m), turn = angle([a.tx, a.ty], [b.tx, b.ty]) * DEG;
  return turn > 1e-6 ? 4 / turn : Infinity;
}

// One finding per place: each fitted line is drawn twice, once for each region beside it.
const dedupe = L => L.filter((a, i) => !L.slice(0, i).some(b => Math.hypot(a.x - b.x, a.y - b.y) < 1 && a.name === b.name));

// Whether the fit has a corner at a corner drawn in the source, and at a junction of it.
export const cornerFound = (F, c) => F.joints.some(j => j.turn > LIMITS.kink && Math.hypot(j.x - c.x, j.y - c.y) < LIMITS.near);
export const junctionFound = (F, J) => F.joints.some(j => j.turn > LIMITS.kink && Math.hypot(j.x - J.x, j.y - J.y) < J.reach);

export function score(T, F, { width = Infinity, height = Infinity } = {}) {
  const vis = []; T.lines.forEach((o, li) => o.forEach((q, k) => { if (q.vis) vis.push({ x: q.x, y: q.y, li, k, name: o.name }); }));
  const nearTruth = grid(vis), nearFit = grid(F.samples);
  const border = p => p.x < 0.5 || p.y < 0.5 || p.x > width - 0.5 || p.y > height - 0.5;
  // Fitted outline away from every visible edge.
  let sum = 0, cnt = 0, max = 0; const off = [];
  for (const s of F.samples) {
    if (border(s)) continue;
    const { d, p } = nearTruth(s.x, s.y, 4); const v = Math.min(d, 4); sum += v; cnt++; if (v > max) max = v;
    if (v > LIMITS.off) off.push({ x: s.x, y: s.y, v, name: p?.name ?? '' });
  }
  // Visible edges away from the fit.
  const missed = [];
  for (const q of vis) { const { d } = nearFit(q.x, q.y, 4); if (Math.min(d, 4) > LIMITS.missed) missed.push({ x: q.x, y: q.y, v: Math.min(d, 4), name: q.name }); }
  // Corners in the fit away from every junction.
  const kinks = [];
  for (const j of F.joints) {
    if (j.turn <= LIMITS.kink || j.turn > LIMITS.cusp || border(j)) continue;
    if (T.junctions.some(J => Math.hypot(J.x - j.x, J.y - j.y) < J.reach)) continue;
    if (T.turns.some(c => Math.hypot(c.x - j.x, c.y - j.y) < LIMITS.corner)) continue;   // the source turns here too
    const { p } = nearTruth(j.x, j.y, 4); if (!p) continue;
    const r = radiusAt(T.lines[p.li], p.k, T.step);
    kinks.push({ x: j.x, y: j.y, v: j.turn, name: p.name, r: r === Infinity ? null : +r.toFixed(1) });
  }
  // Corners of the source with no corner in the fit (one at a junction is the junction's to report).
  const corner = [];
  for (const c of T.corners) {
    if (border(c) || T.junctions.some(J => Math.hypot(J.x - c.x, J.y - c.y) < J.reach)) continue;
    if (!cornerFound(F, c)) corner.push({ x: +c.x.toFixed(1), y: +c.y.toFixed(1), v: Math.round(c.turn), name: c.name });
  }
  // Junctions: a fitted corner there, and edges that run through kept smooth.
  const junction = [], through = [];
  for (const J of T.junctions) {
    const js = F.joints.filter(j => Math.hypot(j.x - J.x, j.y - J.y) < J.reach);
    if (!junctionFound(F, J)) junction.push({ x: J.x, y: J.y, v: 0, name: [...new Set(J.members.map(m => T.lines[m.li].name))].join(' / ') });
    // The fit's lines leaving the junction: read only from corners right at it, so a corner further along cannot
    // stand in for the line that bends.
    const branches = js.filter(j => Math.hypot(j.x - J.x, j.y - J.y) < LIMITS.near).flatMap(j => [j.back, j.out]);
    // A line of the source that turns at this junction (a tip touching another edge) does not run through it, though
    // a place a step along it from the tip reads as straight.
    const turns = new Set(J.members.filter(m => m.br.length === 2 && angle(m.br[0].u, m.br[1].u) < 180 - LIMITS.kink).map(m => m.li));
    // A fitted line that runs on smoothly past the junction, along the member, with no corner of its own there, is that
    // member running through (a line that splits off another at a junction has its corner on the other line).
    const near = F.samples.filter(s => Math.hypot(s.x - J.x, s.y - J.y) < LIMITS.near);
    const smooth = t => near.some(s => Math.min(angle(s.d, t), angle(s.d, [-t[0], -t[1]])) < LIMITS.through &&
      !F.joints.some(j => j.path === s.path && j.turn > LIMITS.through && Math.hypot(j.x - s.x, j.y - s.y) < LIMITS.near));
    for (const m of J.members.filter(m => m.through && !turns.has(m.li))) {
      if (!branches.length || smooth(m.t)) continue;
      const best = d => branches.reduce((b, q) => angle(q, d) < angle(b, d) ? q : b);
      const f = best(m.t), r = best([-m.t[0], -m.t[1]]);
      if (angle(f, m.t) > 45 || angle(r, [-m.t[0], -m.t[1]]) > 45) continue;
      const bend = 180 - angle(f, r);
      if (bend > LIMITS.through) through.push({ x: J.x, y: J.y, v: bend, name: T.lines[m.li].name });
    }
  }
  return {
    edge: { mean: +(sum / cnt).toFixed(3), max: +max.toFixed(2) },
    off: places(off), missed: places(missed),
    kink: dedupe(kinks).map(k => ({ ...k, x: +k.x.toFixed(1), y: +k.y.toFixed(1), v: +k.v.toFixed(0) })),
    corner,
    junction: junction.map(k => ({ ...k, x: +k.x.toFixed(1), y: +k.y.toFixed(1) })),
    through: dedupe(through).map(k => ({ ...k, x: +k.x.toFixed(1), y: +k.y.toFixed(1), v: +k.v.toFixed(0) })),
    junctions: T.junctions.length, corners: T.corners.length,
  };
}

// The app's best fit, as the page makes it for this image.
export async function bestFitSVG(name, options = OPTIONS, image = null) {
  const { loadImage } = await import('../../test/helpers.mjs');
  const { runSync } = await import('../../src/trace/trace.js');
  const { traceImage, createRegionModel, compute, svgRegions } = await import('../../src/regionmodel.js');
  const { createModel, fitShape, svgOf } = await import('../../src/model.js');
  const png = image ?? await loadImage(name), T = runSync(traceImage(png.rgba, png.width, png.height, options));
  if (T.kind === 'ink') { const M = createModel(T.D, `${name}.png`); for (const s of M.shapes) fitShape(s); return { svg: svgOf(M), width: png.width, height: png.height, at: [T.D.crop.x, T.D.crop.y] }; }
  const M = createRegionModel(T.R, `${name}.png`); for (const f of compute(M)) fitShape(f);
  return { svg: svgRegions(M), width: png.width, height: png.height };
}

export async function measure(name, svgText) {
  const T = truthOf(name), fit = svgText ? { svg: svgText, width: Infinity, height: Infinity } : await bestFitSVG(name);
  if (svgText) { const vb = svgText.match(/viewBox="([^"]*)"/); if (vb) { const [, , w, h] = vb[1].split(/[\s,]+/).map(Number); fit.width = w; fit.height = h; } }
  const F = fitOf(fit.svg);
  return { T, F, fit, S: score(T, F, fit) };
}

export function overlay(name, { T, F, S, fit }) {
  const png = fs.readFileSync(path.join(ROOT, 'test/images', `${name}.png`)).toString('base64');
  const edges = T.lines.map(o => { let d = '', on = false; o.forEach(q => { if (q.vis) { d += `${on ? 'L' : 'M'}${q.x.toFixed(2)} ${q.y.toFixed(2)}`; on = true; } else on = false; }); return d; }).join('');
  const fits = [...fit.svg.matchAll(/<path\b[^>]*\sd="([^"]*)"/g)].filter(m => !/fill="none"/.test(m[0])).map(m => m[1]).join('');
  const kinds = [['off', '#ff3b30'], ['missed', '#ff9500'], ['kink', '#ffcc00'], ['corner', '#af52de'], ['junction', '#34c759'], ['through', '#00c7ff']];
  let n = 0; const marks = [];
  for (const [k, c] of kinds) for (const f of S[k]) { n++; marks.push(`<circle cx="${f.x}" cy="${f.y}" r="4" fill="none" stroke="${c}" stroke-width="0.8"/><text x="${f.x + 4.5}" y="${f.y - 3}" fill="${c}" font-size="6" font-family="sans-serif">${n}</text>`); f.n = n; }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fit.width} ${fit.height}" width="${fit.width * 2}" height="${fit.height * 2}">
<image href="data:image/png;base64,${png}" width="${fit.width}" height="${fit.height}" opacity="0.45" style="image-rendering:pixelated"/>
<path d="${edges}" fill="none" stroke="#ff2d95" stroke-width="0.35"/>
<path d="${fits}" fill="none" stroke="#5ac8fa" stroke-width="0.35"/>
${T.junctions.map(J => `<circle cx="${J.x.toFixed(1)}" cy="${J.y.toFixed(1)}" r="0.9" fill="#fff"/>`).join('')}
${marks.join('\n')}
</svg>`;
}

export function report(name, { S, F }) {
  const L = [`${name}: ${F.joints.length} joints in the fit; ${S.junctions} junctions and ${S.corners} corners in the source`,
    `edge distance  mean ${S.edge.mean} px, largest ${S.edge.max} px`];
  const line = (k, title, fmt) => { L.push(`${title}: ${S[k].length}`); for (const f of S[k]) L.push(`  ${f.n ? `[${f.n}] ` : ''}(${f.x}, ${f.y}) ${f.name}  ${fmt(f)}`); };
  line('off', `fit off the edge by more than ${LIMITS.off} px`, f => `${f.v} px`);
  line('missed', `edge missed by more than ${LIMITS.missed} px`, f => `${f.v} px`);
  line('kink', `corners in the fit on a smooth edge (over ${LIMITS.kink}°, no junction near)`, f => `${f.v}°${f.r ? `, edge rounding ${f.r} px` : ''}`);
  line('corner', 'corners of the source with no corner in the fit', f => `${f.v}°`);
  line('junction', 'junctions with no corner in the fit', () => '');
  line('through', `edges running through a junction that bend there in the fit (over ${LIMITS.through}°)`, f => `${f.v}°`);
  return L.join('\n');
}

// Every image with a source drawing, by name.
export const sources = () => fs.readdirSync(path.join(ROOT, 'test/images')).filter(f => f.endsWith('.source.svg')).map(f => f.slice(0, -11)).sort();

// One image's figures in a row: the findings counted, and the picture score beside the source's own.
export async function row(name, out) {
  const { loadImage } = await import('../../test/helpers.mjs'), png = await loadImage(name), R = await measure(name), S = R.S;
  if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name}.truth.svg`), overlay(name, R)); }
  const P = fitPicture(R.fit.svg, png), Q = sourcePicture(name, png);
  return { name, joints: R.F.joints.length, mean: S.edge.mean, max: S.edge.max, off: S.off.length, missed: S.missed.length, kink: S.kink.length, corner: S.corner.length, junction: S.junction.length, through: S.through.length, picture: P.mean, far: P.far, source: Q.mean, sourceFar: Q.far };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.argv[2] || 'bee', arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const svgFile = arg('--svg'), out = arg('--out'), src = hasSource(name), sm = arg('--smooth');
  if (sm) { const [radius, range, passes] = sm.split(',').map(Number); OPTIONS = { smooth: { radius, range, passes } }; }
  if (name === '--all') {
    const cols = ['name', 'joints', 'mean', 'max', 'off', 'missed', 'kink', 'corner', 'junction', 'through', 'picture', 'far', 'source', 'sourceFar'];
    console.log(cols.map((c, i) => i ? c.padStart(9) : c.padEnd(9)).join(''));
    for (const n of sources()) { const r = await row(n, out); console.log(cols.map((c, i) => i ? String(r[c]).padStart(9) : r[c].padEnd(9)).join('')); }
    process.exit(0);
  }
  const { loadImage } = await import('../../test/helpers.mjs'), png = await loadImage(name);
  const svg = svgFile ? fs.readFileSync(svgFile, 'utf8') : null;
  const R = src ? await measure(name, svg) : { fit: svg ? { svg } : await bestFitSVG(name) };
  if (src) {
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name}.truth.svg`), overlay(name, R)); }
    console.log(report(name, R));
  }
  const line = (title, P) => console.log(`${title}: mean difference ${P.mean} of 765 a pixel; ${P.far} pixels over ${LIMITS.far} off${P.places.length ? ' at ' + P.places.slice(0, 8).map(g => `(${g.x}, ${g.y}) ${g.n} px`).join(', ') : ''}`);
  if (src) line('picture, source drawing', sourcePicture(name, png));
  line(src ? 'picture, fit           ' : `${name}: picture, fit`, fitPicture(R.fit.svg, png, R.fit.at));
}
