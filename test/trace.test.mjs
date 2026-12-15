// The JavaScript trace against the Python reference's page data (test/fixtures/<name>.pagedata.json.gz):
// every shape's outline samples, corners, candidates, lines, ellipse, junctions, nesting, fill and stacking,
// and the palette, background and canvas, all exactly. Junctions (corners as crossings) are compared with corners
// at bends turned off (prep.js PREP.bends), which is the reference's rule; as used, with bends, they are compared
// with the recorded <name>.junctions.json.gz (tools/make_svg_fixtures.mjs records it after a deliberate change). The noise floor agrees to within 1e-13 (numpy's
// vectorised pow rounds differently from a correctly rounded cube; see docs/NOTES.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { IMAGES, fixture, traceImage } from './helpers.mjs';

import { loadImage } from './helpers.mjs';
import { trace, runSync, junctionData } from '../src/trace/trace.js';
import { junctions } from '../src/prep.js';

const cases = [...IMAGES.map(name => [name, `${name}.pagedata.json.gz`, null]), ['bee', 'bee.dark.pagedata.json.gz', 'dark']];
for (const [name, fx, channel] of cases) test(`trace ${name}${channel ? ` (forced ${channel} ink)` : ''} matches the reference`, async () => {
  const want = fixture(fx);
  const got = channel ? await loadImage(name).then(png => runSync(trace(png.rgba, png.width, png.height, { channel }))) : await traceImage(name);
  assert.equal(got.w, want.w); assert.equal(got.h, want.h); assert.equal(got.step, want.step);
  assert.deepEqual(got.palette, want.palette); assert.equal(got.background, want.background);
  assert.ok(Math.abs(got.noise - want.noise) <= 1e-13 * want.noise, `noise floor ${got.noise} vs ${want.noise}`);
  assert.equal(got.shapes.length, want.shapes.length, 'number of shapes');
  const plain = v => JSON.parse(JSON.stringify(v));   // -0 and 0 alike (a line direction of -0 vs 0 means nothing)
  got.shapes.forEach((g, i) => {
    for (const k of ['p', 'c', 'cand', 'parent', 'fill', 'hidden', 'z', 'ell', 'lines']) assert.deepEqual(plain(g[k]), plain(want.shapes[i][k]), `shape ${i + 1}: ${k}`);
    const n = g.p.length / 2, p = { x: new Float64Array(n), y: new Float64Array(n) };
    for (let q = 0; q < n; q++) { p.x[q] = g.p[2 * q] / 100; p.y[q] = g.p[2 * q + 1] / 100; }
    const J = g.ell ? [] : junctions(p, g.c, g.lines, got.noise, false, false).map(junctionData);
    assert.deepEqual(plain(J), plain(want.shapes[i].j), `shape ${i + 1}: junctions without bends`);
  });
  assert.deepEqual(plain(got.shapes.map(s => s.j)), fixture(fx.replace('pagedata', 'junctions')), 'junctions with bends (recorded)');
});
