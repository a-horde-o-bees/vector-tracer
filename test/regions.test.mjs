// The regions model (src/regionmodel.js) on the bee and on synthetic images (test/images: split, three, stripe,
// hole). Checked on the exported SVG text, not on the model's own bookkeeping:
//   shared lines  - every line two filled neighbours share appears in both paths with identical coordinates,
//                   one the reverse of the other; every outline is closed
//   dissolving    - joined regions lose the meeting points between them (the split disc becomes one circle)
//   through lines - where a line runs straight through a meeting point it has no kink; lines ending there meet
//                   it at a corner
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceRegions, createRegionModel, compute, svgRegions, dLine, dObj, objLines, joinRegions, loopsOf, regionSettings, applyRegionSettings, connected } from '../src/regionmodel.js';
import { fitShape } from '../src/model.js';

const maps = new Map();
async function model(name) {
  if (!maps.has(name)) { const png = await loadImage(name); maps.set(name, runSync(traceRegions(png.rgba, png.width, png.height))); }
  const M = createRegionModel(maps.get(name), `${name}.png`); fitAll(M); return M;
}
function fitAll(M) { for (const f of compute(M)) fitShape(f); }

// path data -> subpaths, each a list of segments as text (start point, controls, end point), plus whether it closed
function subpaths(d) {
  const tok = d.match(/[MCLAZ]|-?[\d.]+(?:e-?\d+)?/g), out = []; let i = 0, cur = null, pt = null;
  const num = () => tok[i++];
  while (i < tok.length) {
    const c = tok[i++];
    if (c === 'M') { pt = `${num()},${num()}`; cur = { start: pt, segs: [], closed: false }; out.push(cur); }
    else if (c === 'L') { const p = `${num()},${num()}`; cur.segs.push([pt, 'L', p]); pt = p; }
    else if (c === 'C') { const a = `${num()},${num()}`, b = `${num()},${num()}`, p = `${num()},${num()}`; cur.segs.push([pt, a, b, p]); pt = p; }
    else if (c === 'A') { const r = [num(), num(), num(), num(), num()].join(','), p = `${num()},${num()}`; cur.segs.push([pt, 'A' + r, p]); pt = p; }
    else if (c === 'Z') { cur.closed = pt === cur.start; }
  }
  return out;
}
const revSeg = s => s.slice().reverse().map(x => x[0] === 'A' ? x.replace(/,([01])$/, (m, f) => ',' + (f === '1' ? '0' : '1')) : x);
const key = s => s.join(' ');
function contains(sp, line) {   // the line's segments, forward or reversed, as a run in the (cyclic) subpath
  const n = sp.segs.length, L = line.length, A = sp.segs.map(key);
  for (const want of [line.map(key), line.slice().reverse().map(revSeg).map(key)]) {
    if (L > n) continue;
    for (let s = 0; s < n; s++) { let ok = true; for (let q = 0; q < L && ok; q++) ok = A[(s + q) % n] === want[q]; if (ok) return true; }
  }
  return false;
}
function checkShared(M) {
  M.X.ids = true; M.X.seams = false;
  const svg = svgRegions(M), paths = new Map([...svg.matchAll(/<path id="([^"]+)"[^>]* d="([^"]+)"/g)].map(m => [m[1], subpaths(m[2])]));
  const idOf = o => o.kind === 'shape' ? `shape-${o.id}` : `region-${o.num}`;
  const filled = M.objects.filter(o => !o.hidden && o.fill);
  for (const o of filled) for (const sp of paths.get(idOf(o))) assert.ok(sp.closed, `${o.name}: an outline is not closed`);
  let shared = 0;
  for (const st of M.stretches) {
    const users = filled.filter(o => objLines(o).includes(st)); if (users.length < 2) continue;
    const line = subpaths(dLine(st, M.X))[0].segs;
    for (const o of users) assert.ok(paths.get(idOf(o)).some(sp => contains(sp, line)), `${st.key} missing from ${o.name}`);
    shared++;
  }
  return shared;
}
// direction of travel at the start (or end) of a segment
const dirAt = (c, end) => { let dx, dy; if (end) { dx = c[6] - c[4]; dy = c[7] - c[5]; if (Math.hypot(dx, dy) < 1e-9) { dx = c[6] - c[2]; dy = c[7] - c[3]; } } else { dx = c[2] - c[0]; dy = c[3] - c[1]; if (Math.hypot(dx, dy) < 1e-9) { dx = c[4] - c[0]; dy = c[5] - c[1]; } } const l = Math.hypot(dx, dy); return [dx / l, dy / l]; };
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * 180 / Math.PI;
// at every meeting point on every outline: the turn from the line arriving to the line leaving
function joints(M) {
  const out = [];
  for (const o of M.objects.filter(q => !q.hidden)) for (const [li, lp] of loopsOf(o).entries()) {
    if (!lp.segs) continue; const parts = o.parts[li]; if (parts.length < 2) continue;
    let q = 0; const ends = [];
    for (const p of parts) { q += p.st.f.npts(); ends.push(q - 1); }
    for (const e of ends) { const a = lp.segs[e], b = lp.segs[(e + 1) % lp.segs.length]; out.push({ o, kind: a.kind, turn: angle(dirAt(a.c, true), dirAt(b.c, false)), at: [a.c[6], a.c[7]] }); }
  }
  return out;
}

// every pair of lines running straight through a meeting point: the turn from one into the other there
function throughs(M) {
  const out = [];
  for (const st of M.stretches) for (const e of [0, 1]) { const t = st.thr && st.thr[e]; if (!t || st.i > t.st.i || (st === t.st && e > t.e)) continue;
    const g = st.f.curves().segs, h = t.st.f.curves().segs;
    const arrive = e === 1 ? dirAt(g[g.length - 1].c, true) : dirAt(g[0].c, false).map(v => -v);    // travel into the point along st
    const leave = t.e === 0 ? dirAt(h[0].c, false) : dirAt(h[h.length - 1].c, true).map(v => -v);   // and out along the other line
    out.push({ key: st.key, turn: angle(arrive, leave) }); }
  return out;
}

for (const name of ['split', 'three', 'stripe', 'hole', 'bee']) test(`${name}: shared lines are identical (reversed) on both sides, every outline closed`, async () => {
  const M = await model(name), n = checkShared(M);
  // hole: the shape around the color is painted solid (the color is painted over it), so they share no line
  assert.ok(n >= { split: 1, three: 4, stripe: 4, hole: 0, bee: 30 }[name], `${n} shared lines`);
});

test('split disc: joining the halves dissolves both meeting points; the outline is the circle', async () => {
  const M = await model('split'), halves = M.objects.filter(o => o.kind === 'region');
  assert.equal(halves.length, 2); assert.equal(M.anchors.size, 2);
  const before = joints(M).filter(j => j.kind === 'corner').length; assert.ok(before >= 4, 'the halves have corners at the meeting points');
  const s = joinRegions(M, halves.map(o => o.r)); fitAll(M);
  assert.equal(M.anchors.size, 0, 'no meeting point left');
  const L = objLines(s); assert.equal(L.length, 1); assert.ok(L[0].closed);
  assert.ok(L[0].f.ell && L[0].f.ell.circle, 'written as the circle the fitter detects');
  assert.match(svgRegions(M), /A/);
});

test('three colors: the disc edge and the square edge run straight through; the split line ends at a corner', async () => {
  const M = await model('three'), T = throughs(M), J = joints(M);
  const corners = [...M.anchors].filter(v => M.hard.has(v));   // the square's own corners divide its edge too (src/trace/tips.js)
  assert.equal(M.anchors.size - corners.length, 4, 'four meeting points'); assert.equal(corners.length, 4, 'and the four corners of the square');
  assert.equal(T.length, 4, 'one line runs through each meeting point');
  for (const t of T) assert.ok(t.turn < 1.0, `${t.key} kinks ${t.turn.toFixed(2)}°`);
  const corner = J.filter(j => j.kind === 'corner'); assert.ok(corner.length >= 6);
  for (const j of corner) assert.ok(j.turn > 20, `${j.o.name} has a corner of only ${j.turn.toFixed(2)}° at ${j.at}`);
  for (const j of J.filter(j => j.kind === 'smooth')) assert.ok(j.turn < 1.0);
});

test('stripe across a disc: each crossing is one meeting point, with both lines running through it', async () => {
  const M = await model('stripe');
  const deg = v => M.stretches.filter(st => st.va === v).length + M.stretches.filter(st => st.vb === v).length;
  const deg4 = [...M.anchors].filter(v => deg(v) === 4);
  assert.equal(deg4.length, 4, 'four crossings, one point each');
  const T = throughs(M); assert.ok(T.length >= 8, `${T.length} lines running through`);
  for (const t of T) assert.ok(t.turn < 1.0, `${t.key} kinks ${t.turn.toFixed(2)}°`);
  for (const st of M.stretches) for (const [e, v] of [[0, st.va], [1, st.vb]]) if (deg4.includes(v)) assert.ok(st.thr[e], `${st.key} runs through its crossing`);
  for (const j of joints(M).filter(j => j.kind === 'corner')) assert.ok(j.turn > 20, `${j.o.name}: corner of ${j.turn.toFixed(2)}°`);
});

test('hole: the shape around a filled color is solid; cutting the color out opens the hole on the same line, fitted once', async () => {
  const M = await model('hole'), yel = M.objects.find(o => objLines(o).length === 1 && o.cycles.length === 1 && objLines(o)[0].closed && o.area < 5000);
  assert.ok(yel); const st = objLines(yel)[0], blue = M.objects.filter(o => o !== yel && o.cycles.some(c => c.area < 0));
  assert.equal(blue.length, 1, 'one shape has the hole');
  const loops = o => (dObj(o).match(/M/g) || []).length;
  assert.ok(!objLines(blue[0]).includes(st) && loops(blue[0]) === 1, 'painted solid: the hole is not in its outline or its path');
  yel.fill = null; fitAll(M);
  assert.ok(objLines(blue[0]).some(l => l.key === st.key) && loops(blue[0]) === 2, 'cut out: the hole is in its outline, on the same line');
  assert.equal(M.stretches.filter(s => s.key === st.key).length, 1, 'fitted once');
  assert.ok(!svgRegions(M).includes(dObj(yel, M.X)), 'the cut-out itself is not painted');
});

test('bee: joining the pieces of a wing gives an outline that runs smoothly where the stripes cut it', async () => {
  const M = await model('bee'), E = M.R.edges;
  // the left wing: the big gray piece, the light piece over the body and the gray bands in it
  const wing = [2, 26, 4, 5, 7];
  assert.ok(connected(M, wing));
  const regsAt = v => new Set(E.filter(e => e.a === v || e.b === v).flatMap(e => [e.left, e.right]));
  const crossings = [...M.anchors].filter(v => { const r = regsAt(v); return r.size === 4 && [...r].filter(x => wing.includes(x)).length === 2; });
  // each stripe edge crosses the wing's outline at one point (the blend there used to split it in two)
  assert.ok(crossings.length >= 8, `${crossings.length} places where a stripe crosses the wing`);
  const before = new Set(M.anchors);
  const s = joinRegions(M, wing); fitAll(M);
  const gone = [...before].filter(v => !M.anchors.has(v));   // meeting points between wing pieces only: dissolved
  assert.ok(objLines(s).every(st => !gone.includes(st.va) && !gone.includes(st.vb)), 'no line of the wing ends at a dissolved point');
  assert.ok(crossings.every(v => M.anchors.has(v)), 'a stripe edge still ends where it crossed the wing, so the point stays');
  // where a stripe used to cut the wing, a stripe edge still ends on it (so the point stays), but the wing runs through smoothly
  const J = joints(M).filter(j => j.o === s), at = v => J.find(j => Math.hypot(j.at[0] - M.R.vertices[v][0], j.at[1] - M.R.vertices[v][1]) < 0.01);
  for (const v of crossings) { const j = at(v); assert.ok(j, `the wing passes crossing ${v}`); assert.equal(j.kind, 'smooth'); assert.ok(j.turn < 1, `turns ${j.turn.toFixed(2)}° at ${v}`); }
  assert.ok(checkShared(M) >= 20);
});

test('bee: where a wing edge crosses the thorax spot twice at a shallow angle, the lens between is a region', async () => {
  const M = await model('bee'), R = M.R, E = R.edges;
  // the two lenses (wing over the dark spot, under 2 px wide: the color map alone loses them) come last
  const lenses = R.regions.slice(-2), gray = R.palette.findIndex(h => h === '#b4b4b4');
  assert.equal(R.regions.length, 30); assert.ok(gray >= 0, `palette ${R.palette}`);
  for (const r of lenses) {
    assert.equal(r.color, gray, 'the wing seen over the spot'); assert.ok(r.area > 10 && r.area < 40, `area ${r.area}`);
    const sides = E.filter(e => e.left === r.id || e.right === r.id); assert.equal(sides.length, 2, 'two curves enclose it');
    assert.ok(sides.every(e => e.a === sides[0].a && e.b === sides[0].b), 'between the same two crossings');
    for (const v of [sides[0].a, sides[0].b]) {
      assert.equal(E.filter(e => e.a === v || e.b === v).length, 4, 'a crossing of two curves');
      assert.equal(R.through.get(v).pairs.length, 2, 'both curves run through it');
    }
  }
  // the six shallow crossings, from the source drawing (tools/measure/truth.mjs): a meeting point within 1 px of each
  const at = [[319.3, 223.8], [304.0, 237.5], [252.1, 185.5], [248.1, 205.6], [335.9, 232.8], [236.0, 175.6]];
  for (const [x, y] of at) { const d = Math.min(...R.vertices.map(v => Math.hypot(v[0] - x, v[1] - y))); assert.ok(d < 1, `crossing (${x}, ${y}) is ${d.toFixed(2)} px off`); }
});

test('working file choices (version 3) round trip: shapes, hidden, order, line offsets and corners', async () => {
  const M = await model('bee');
  const s = joinRegions(M, [2, 26, 4, 5, 7]); fitAll(M);
  const st = objLines(s)[0]; st.f.off = 1; st.f.place();
  const { saveLine } = await import('../src/regionmodel.js'); saveLine(M, st.f);
  M.objects.find(o => o.kind === 'region' && o.num === 3).hidden = true; fitAll(M);
  const svg = svgRegions(M), saved = JSON.parse(JSON.stringify(regionSettings(M)));
  const M2 = createRegionModel(maps.get('bee'), 'bee.png'); assert.equal(applyRegionSettings(M2, saved), ''); fitAll(M2);
  assert.deepEqual(regionSettings(M2), saved);
  assert.equal(svgRegions(M2), svg);
  const M3 = createRegionModel(maps.get('bee'), 'bee.png');
  assert.match(applyRegionSettings(M3, { shapes: 37, colors: ['#ff0000', '#f4b740', '#111111', '#fceac6', '#000000'], export: { pad: 5 } }), /older stacked shapes/);
  assert.equal(M3.palette[0].hex, '#ff0000'); assert.equal(M3.X.pad, 5);
});
