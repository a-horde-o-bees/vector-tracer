// Fitting in workers (src/fitworker.js) gives exactly what fitting on the page does: the worker fits the pieces,
// the page builds and solves with them. Also: fitting is deterministic, and counts below best fit (deepen) match.
import test from 'node:test';
import assert from 'node:assert/strict';
import { traceImage, loadImage } from './helpers.mjs';
import { Shape } from '../src/fit.js';
import { runJob, jobOf } from '../src/fitworker.js';
import { runSync } from '../src/trace/trace.js';
import { traceRegions, createRegionModel, compute } from '../src/regionmodel.js';

const outcome = s => { const o = { rec: s.rec, kmin: s.kmin, kmax: s.kmax, tol: s.tolUsed, floor: !!s.floor, TE: s.TE, curves: [] };
  for (let k = s.kmin; k <= s.kmax; k++) o.curves.push(JSON.stringify(s.refine(k).segs)); return o; };
function viaWorker(make, deep) {
  const a = make(); a.build(); const want = deep ? a.rec - deep : null; if (deep) a.deepen(want);
  const b = make(); b.begin(); const pieces = runJob(jobOf(b, deep ? 'deepen' : 'build', want));
  const fresh = pieces.length / 3; b.memoIn(pieces); const before = b.memo.size;
  b.build(); if (deep) b.deepen(want);
  assert.equal(b.memo.size, before, 'the page fitted no piece itself');
  return [outcome(a), outcome(b), fresh];
}
test('cat: fitting in a worker is identical, including a count below best fit', async () => {
  const D = await traceImage('cat');
  for (const i of [1, 6, 11, 17, 20, 33]) {   // head, eye, feet, an L, the A, inside the A
    const make = () => new Shape(i, D.shapes[i], D.noise);
    const [a, b, n] = viaWorker(make, 0); assert.deepEqual(b, a, `shape ${i + 1}`); assert.ok(n > 0);
    const [c, d] = viaWorker(make, 2); assert.deepEqual(d, c, `shape ${i + 1}, two below best fit`);
  }
});
test('cat: counts below best fit worked out in a worker are identical', async () => {
  const D = await traceImage('cat');
  for (const i of [6, 20, 33]) {   // an eye, the A, inside the A
    const make = () => new Shape(i, D.shapes[i], D.noise);
    const a = make(); a.build(); a.lower();
    const b = make(); b.build(); const pieces = runJob(jobOf(b, 'lower')); b.memoIn(pieces); const before = b.memo.size; b.lower();
    assert.equal(b.memo.size, before, 'the page fitted no piece itself');
    assert.deepEqual(outcome(b), outcome(a), `shape ${i + 1}`); assert.ok(a.kmin < a.rec || a.kmin === a.lowest(), `shape ${i + 1} has counts below best fit`);
    for (let k = a.kmin; k < a.rec; k++) assert.ok(a.rms(k) <= 5 * D.noise + 1e-12, `shape ${i + 1}, ${k} points within 5x noise`);
  }
});
test('bee lines: fitting in a worker is identical', async () => {
  const png = await loadImage('bee'), M = createRegionModel(runSync(traceRegions(png.rgba, png.width, png.height)));
  const fs = compute(M);
  for (const f of fs.filter((_, i) => i % 6 === 0)) {
    const make = () => { const g = new f.constructor(0, f.raw, f.noise); g.cst = f.cst.slice(); return g; };
    const [a, b] = viaWorker(make, 0); assert.deepEqual(b, a, f.key);
  }
});
test('fitting is deterministic', async () => {
  const D = await traceImage('cat');
  for (const i of [0, 1]) { const a = new Shape(i, D.shapes[i], D.noise), b = new Shape(i, D.shapes[i], D.noise); a.build(); b.build(); assert.deepEqual(outcome(a), outcome(b)); }
});
