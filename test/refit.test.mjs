// Refitting after a local change reuses the pieces it can (src/fit.js reusable): the result must be identical,
// number for number, to fitting the shape from scratch with the same choices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { traceImage } from './helpers.mjs';
import { Shape } from '../src/fit.js';

const outcome = s => { const o = { rec: s.rec, kmin: s.kmin, kmax: s.kmax, TE: s.TE, TP: s.TP, curves: [] };
  for (let k = s.kmin; k <= s.kmax; k++) o.curves.push(JSON.stringify(s.refine(k).segs)); return o; };
export function compare(D, i, change, label) {
  const s = new Shape(i, D.shapes[i], D.noise); s.build();
  change(s); let t = performance.now(); s.build(); const tCached = performance.now() - t;
  const f = new Shape(i, D.shapes[i], D.noise); f.cst = s.cst.slice(); f.pins = new Set(s.pins);
  t = performance.now(); f.build(); const tFresh = performance.now() - t;
  assert.deepEqual(outcome(s), outcome(f), label);
  return { tCached, tFresh };
}
test('cat: a switched corner (shape 12) and an added pin (shape 2, the head) refit identically to a fresh fit', async () => {
  const D = await traceImage('cat');
  for (const q of [0, 5]) compare(D, 11, s => { s.cst = s.cst.map((v, k) => k === q ? !v : v); }, `shape 12 corner ${q}`);
  compare(D, 11, s => { s.cst = s.cst.map(v => !v); }, 'shape 12, every corner switched');
  compare(D, 11, s => { s.pins.add(Math.floor(s.n / 3)); }, 'shape 12 pin');
  compare(D, 1, s => { s.pins.add(Math.floor(s.n / 3)); }, 'shape 2 pin');
});
