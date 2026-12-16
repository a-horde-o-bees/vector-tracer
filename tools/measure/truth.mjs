// How closely a trace follows the edges of the drawing it was made from (not part of `node --test` on its own; the
// bee's figures are held by test/truth.test.mjs). For an image with a source SVG beside it in test/images
// (<name>.source.svg, and <name>.source.json with the map from SVG units to image pixels), works out which parts of
// the source's outlines can be seen once its shapes are painted in order, and where two of them meet (a junction:
// where one edge ends on another, or two cross). It ignores how the shapes were stacked: only what the picture shows.
// Then it scores the app's best-fit SVG against those edges:
//   off edge   - fitted outline further than 1 px from any visible edge of the source
//   missed     - visible source edge further than 1 px from the fitted outlines (a corner cut off, a feature lost)
//   kink       - a corner in the fit where the source edge is smooth and no junction is near
//   junction   - a junction the fit has no corner at
//   through    - an edge that runs on smoothly through a junction but bends there in the fit (the fit splits it in
//                two lines at the junction and fits each alone)
//   node tools/measure/truth.mjs bee [--svg traced.svg] [--out DIR]
// --svg scores a given SVG (in image pixels) in place of the app's best fit; --out writes DIR/<name>.truth.svg, the
// image with the visible edges, the fit and every finding numbered over it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSVG, similarity, outlines, painter, parsePath, at } from './svgtruth.mjs';
import { MERGE } from '../../src/trace/regions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEG = Math.PI / 180;
export const LIMITS = { off: 1, missed: 1, kink: 12, near: 2.5, through: 10 };

// The visible edges of the source: outline samples (every 0.1 px) with the colours either side differing by at
// least the tracer's own colour tolerance, and the junctions where they meet.
export function truthOf(name, { step = 0.1 } = {}) {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.json`), 'utf8'));
  const { shapes } = readSVG(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.svg`), 'utf8'));
  const X = similarity(meta.map), paint = painter(shapes, X, meta.background), eps = 0.2;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const lines = [];
  for (const sh of shapes) for (const o of outlines(sh, X, { step })) {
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
      events.push({ li, k, x: b.x, y: b.y, through: before.vis && after.vis, t: [b.tx, b.ty], into: after.vis ? 1 : -1 });
    }
  });
  const junctions = [];
  for (const e of events) {
    let J = junctions.find(j => Math.hypot(j.x - e.x, j.y - e.y) < 2.5);
    if (!J) { J = { x: e.x, y: e.y, members: [] }; junctions.push(J); }
    J.members.push(e); J.x = J.members.reduce((s, m) => s + m.x, 0) / J.members.length; J.y = J.members.reduce((s, m) => s + m.y, 0) / J.members.length;
  }
  // A junction needs two edges meeting; a lone event is an edge fading out (an anti-aliasing artefact), not one.
  const real = junctions.filter(j => new Set(j.members.map(m => m.li)).size > 1);
  // How far a fitted corner may sit from the junction and still be its corner: where two edges meet at a shallow
  // angle a small sideways error moves the crossing a long way along them.
  for (const J of real) {
    let a = 90;
    for (const m of J.members) for (const q of J.members) if (m.li !== q.li) { const d = angle(m.t, q.t); a = Math.min(a, d, 180 - d); }
    J.angle = a; J.reach = LIMITS.near + Math.min(6, 1 / Math.sin(Math.max(a, 1) * DEG));
  }
  return { name, lines, junctions: real, step };
}

// The fitted outlines of a traced SVG: segments in image pixels, the joints between them with their turn, and dense
// samples along them. A filled path's subpaths only (seam strokes and the background rectangle are not outlines).
export function fitOf(svgText, { step = 0.1 } = {}) {
  const segs = [], joints = [], samples = [];
  for (const m of svgText.matchAll(/<path\b[^>]*>/g)) {
    const tag = m[0]; if (/fill="none"/.test(tag)) continue;
    for (const sub of parsePath(tag.match(/\sd="([^"]*)"/)[1])) {
      sub.forEach((g, i) => {
        segs.push(g);
        const n = Math.max(2, Math.ceil(Math.hypot(g.p1[0] - g.p0[0], g.p1[1] - g.p0[1]) / step) + (g.k === 'C' ? 8 : 0));
        for (let j = 0; j < n; j++) { const e = at(g, j / n); samples.push({ x: e.p[0], y: e.p[1] }); }
        if (i > 0 || sub.closed) {
          const prev = sub[(i - 1 + sub.length) % sub.length], a = at(prev, 1).d, b = at(g, 0).d;
          const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / DEG, la = Math.hypot(...a), lb = Math.hypot(...b);
          joints.push({ x: g.p0[0], y: g.p0[1], turn: Math.abs(turn), back: [-a[0] / la, -a[1] / la], out: [b[0] / lb, b[1] / lb] });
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
    if (j.turn <= LIMITS.kink || border(j)) continue;
    if (T.junctions.some(J => Math.hypot(J.x - j.x, J.y - j.y) < J.reach)) continue;
    const { p } = nearTruth(j.x, j.y, 4); if (!p) continue;
    const r = radiusAt(T.lines[p.li], p.k, T.step);
    kinks.push({ x: j.x, y: j.y, v: j.turn, name: p.name, r: r === Infinity ? null : +r.toFixed(1) });
  }
  // Junctions: a fitted corner there, and edges that run through kept smooth.
  const junction = [], through = [];
  for (const J of T.junctions) {
    const js = F.joints.filter(j => Math.hypot(j.x - J.x, j.y - J.y) < J.reach);
    if (!js.some(j => j.turn > LIMITS.kink)) junction.push({ x: J.x, y: J.y, v: 0, name: [...new Set(J.members.map(m => T.lines[m.li].name))].join(' / ') });
    // The fit's lines leaving the junction: read only from corners right at it, so a corner further along cannot
    // stand in for the line that bends.
    const branches = js.filter(j => Math.hypot(j.x - J.x, j.y - J.y) < LIMITS.near).flatMap(j => [j.back, j.out]);
    for (const m of J.members.filter(m => m.through)) {
      if (!branches.length) continue;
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
    junction: junction.map(k => ({ ...k, x: +k.x.toFixed(1), y: +k.y.toFixed(1) })),
    through: dedupe(through).map(k => ({ ...k, x: +k.x.toFixed(1), y: +k.y.toFixed(1), v: +k.v.toFixed(0) })),
    junctions: T.junctions.length,
  };
}

// The app's best fit, as the page makes it for this image.
export async function bestFitSVG(name) {
  const { loadImage } = await import('../../test/helpers.mjs');
  const { runSync } = await import('../../src/trace/trace.js');
  const { traceImage, createRegionModel, compute, svgRegions } = await import('../../src/regionmodel.js');
  const { createModel, fitShape, svgOf } = await import('../../src/model.js');
  const png = await loadImage(name), T = runSync(traceImage(png.rgba, png.width, png.height));
  if (T.kind === 'ink') { const M = createModel(T.D, `${name}.png`); for (const s of M.shapes) fitShape(s); return { svg: svgOf(M), width: png.width, height: png.height }; }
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
  const kinds = [['off', '#ff3b30'], ['missed', '#ff9500'], ['kink', '#ffcc00'], ['junction', '#34c759'], ['through', '#00c7ff']];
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
  const L = [`${name}: ${F.joints.length} joints in the fit; ${S.junctions} junctions in the source`,
    `edge distance  mean ${S.edge.mean} px, largest ${S.edge.max} px`];
  const line = (k, title, fmt) => { L.push(`${title}: ${S[k].length}`); for (const f of S[k]) L.push(`  ${f.n ? `[${f.n}] ` : ''}(${f.x}, ${f.y}) ${f.name}  ${fmt(f)}`); };
  line('off', `fit off the edge by more than ${LIMITS.off} px`, f => `${f.v} px`);
  line('missed', `edge missed by more than ${LIMITS.missed} px`, f => `${f.v} px`);
  line('kink', `corners in the fit on a smooth edge (over ${LIMITS.kink}°, no junction near)`, f => `${f.v}°${f.r ? `, edge rounding ${f.r} px` : ''}`);
  line('junction', 'junctions with no corner in the fit', () => '');
  line('through', `edges running through a junction that bend there in the fit (over ${LIMITS.through}°)`, f => `${f.v}°`);
  return L.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.argv[2] || 'bee', arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const svgFile = arg('--svg'), out = arg('--out');
  const R = await measure(name, svgFile ? fs.readFileSync(svgFile, 'utf8') : null);
  if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name}.truth.svg`), overlay(name, R)); }
  console.log(report(name, R));
}
