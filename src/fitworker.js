// Fitting one shape or line away from the page, in a Web Worker (src/fitworker-entry.js) or anywhere else.
// The worker fits the pieces and sends them back; the page puts them into its own fitter's kept pieces (memo) and
// builds the table and solves it there, finding every piece already fitted. Same code, same numbers, so a fit
// done with workers is identical to one done without (test/workers.test.mjs).
//
// msg: { open, raw, noise, settle (the fit tolerance, x noise), cst, pins, cand (or null: the shape's own), memo (Float64Array of kept pieces),
//        op: 'build' | 'deepen' | 'lower', k (deepen: the count asked for), off (the offset from best fit: below it, deepen) }
// 'lower' works out every count below best fit down to the CEIL x noise limit (Shape.lowerGen).
// Returns the pieces fitted here (Float64Array: key, error, largest miss, ...).
import { Shape } from './fit.js';
import { OpenShape } from './fitopen.js';

export function fitterOf(msg) {
  const s = msg.open ? new OpenShape(0, msg.raw, msg.noise) : new Shape(0, msg.raw, msg.noise);
  if (msg.settle != null) s.settle = msg.settle; s.cst = msg.cst.slice(); s.pins = new Set(msg.pins); if (msg.cand) s.cand = msg.cand;
  s.memo = new Map(); s.memoIn(msg.memo || []); return s;
}
export function jobOf(s, op = 'build', k = null) {
  return { open: !!s.open, raw: s.raw, noise: s.noise, settle: s.settle, cst: s.cst.slice(), pins: [...s.pins], cand: s.candOverride || null, memo: s.memoOut(), op, k };
}
export function runJob(msg, progress = () => {}) {
  const s = fitterOf(msg), had = new Set(s.memo.keys());
  let t = Date.now();
  const tick = () => { const now = Date.now(); if (now - t > 100) { t = now; progress(s.prog || 0); } };
  for (const _ of s.buildGen()) tick();
  if (msg.op === 'lower') for (const _ of s.lowerGen()) tick();
  else if (msg.op === 'deepen' && msg.k != null) for (const _ of s.deepenGen(msg.k)) tick();
  else if (msg.off) { s.off = msg.off; s.place(); if (s.want != null) for (const _ of s.lowerGen()) tick(); }   // an offset below best fit: the counts below it
  return s.memoOut(had);
}
