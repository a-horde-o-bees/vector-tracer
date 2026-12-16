// Corners and sharp tips (src/trace/tips.js): drawn corners become meeting points where their two edges meet, thin
// tips are read to their point from the pixels, and corners that were drawn rounded are left as traced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceRegions } from '../src/regionmodel.js';

const traced = async name => { const png = await loadImage(name); return runSync(traceRegions(png.rgba, png.width, png.height)); };
const corners = R => R.corners.map(v => [R.vertices[v][0] + R.crop.x, R.vertices[v][1] + R.crop.y]);
const nearest = (C, p) => Math.min(...C.map(c => Math.hypot(c[0] - p[0], c[1] - p[1])));

test('compass: the tips of the star and of the needle are corners at their points, as the source draws them', async () => {
  const C = corners(await traced('compass'));
  // the star (viewBox 36, drawn at 10 px a unit from 20, 20): its points at 18 8, 28 18, 18 28, 8 18 and four between
  for (const p of [[200, 100], [300, 200], [200, 300], [100, 200], [270.71, 129.29], [129.29, 270.71]]) assert.ok(nearest(C, p) <= 0.3, `no corner within 0.3 px of ${p}: ${nearest(C, p).toFixed(2)}`);
  // the red half of the needle: its tip at 9.879 9.886
  assert.ok(nearest(C, [118.79, 118.86]) <= 0.4, `the needle's tip is ${nearest(C, [118.79, 118.86]).toFixed(2)} px off`);
  // the dark half: its tip at 26.12 26.129, where the traced line leaves the tip's edges before the stretch they are read from
  assert.ok(nearest(C, [281.2, 281.29]) <= 0.4, `the needle's dark tip is ${nearest(C, [281.2, 281.29]).toFixed(2)} px off`);
});

test('key: the right angles of its bit are corners, though the next one is only a few px along', async () => {
  const C = corners(await traced('key'));
  for (const p of [[60.4, 305.2], [69.1, 296.6], [103.7, 261.9], [168.8, 179.5]]) assert.ok(nearest(C, p) <= 0.5, `no corner within 0.5 px of ${p}: ${nearest(C, p).toFixed(2)}`);
});

test('corners drawn rounded stay as traced: the bee\'s stripe ends, the airplane\'s tail tips', async () => {
  const B = corners(await traced('bee'));
  for (const p of [[200, 240.75], [187.25, 251.25], [293.75, 313.75], [218, 409]]) assert.ok(nearest(B, p) > 4, `a corner was made of the rounding at ${p}`);
  const A = corners(await traced('airplane'));
  for (const p of [[68.7, 331.3], [160.9, 239.1]]) assert.ok(nearest(A, p) > 4, `a corner was made of the rounded tip at ${p}`);
  // its squared-off tips are corners
  for (const p of [[348.1, 90], [310, 52]]) assert.ok(nearest(A, p) <= 0.5, `no corner within 0.5 px of ${p}`);
});

test('an edge divided at a corner: the parts share the corner as a meeting point and carry the way they leave it', async () => {
  const R = await traced('gear'), hard = new Set(R.corners);
  assert.equal(R.corners.length, 16, 'two corners a tooth');
  for (const v of hard) { const ends = []; R.edges.forEach(e => { if (e.a === v) ends.push(e.da); if (e.b === v) ends.push(e.db); });
    assert.equal(ends.length, 2); for (const d of ends) assert.ok(d && Math.abs(Math.hypot(d[0], d[1]) - 1) < 1e-9);
    const turn = Math.acos(Math.max(-1, Math.min(1, -(ends[0][0] * ends[1][0] + ends[0][1] * ends[1][1])))) * 180 / Math.PI; assert.ok(turn > 30, `a corner turning only ${turn.toFixed(1)}°`); }
  assert.equal(new Set(R.edges.map(e => e.id)).size, R.edges.length, 'every edge has its own id');
});
