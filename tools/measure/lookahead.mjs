// Does stopping a table row early hide a valid longer piece? Builds every shape (ink) or line (regions) of an image
// with rows that stop after 3 pieces in a row past FAR x the cutoff, and with rows as long as the old table's
// (past 16 x the cutoff, which is PRUNE x noise), and compares pieces within the tolerance, best-fit counts and outlines.
//   node tools/measure/lookahead.mjs cat 16 2
import { loadImage } from '../../test/helpers.mjs';
import { runSync } from '../../src/trace/trace.js';
import { traceImage, createRegionModel, compute } from '../../src/regionmodel.js';
import { createModel } from '../../src/model.js';
import { Shape } from '../../src/fit.js';
const [name, far = '16', FAR = '1'] = process.argv.slice(2), png = await loadImage(name), T = runSync(traceImage(png.rgba, png.width, png.height));
const fitters = T.kind === 'ink' ? createModel(T.D).shapes : (() => { const M = createRegionModel(T.R); return compute(M); })();
let lost = 0, valid = 0, recDiff = 0, svgDiff = 0, tA = 0, tB = 0;
for (const f of fitters) {
  const run = look => { Shape.LOOK = look; f.memo = null; f.snap = null; f.build(); f.scanBest(); f.place();
    const within = new Set(); f.TE.forEach((row, a) => row.forEach((e, q) => { if (e < Infinity) within.add(`${a},${q}`); }));
    return { within, rec: f.rec, segs: JSON.stringify(f.refine(f.rec).segs) }; };
  Shape.FAR = +FAR; let t = performance.now(); const A = run(3); tA += performance.now() - t; Shape.FAR = +far; t = performance.now(); const B = run(3); tB += performance.now() - t;
  for (const k of B.within) { valid++; if (!A.within.has(k)) lost++; }
  if (A.rec !== B.rec) recDiff++; if (A.segs !== B.segs) svgDiff++;
}
Shape.LOOK = 3; Shape.FAR = 1;
console.log(`${name}, FAR ${FAR}: ${fitters.length} outlines (${(tA / 1000).toFixed(1)} s vs ${(tB / 1000).toFixed(1)} s); pieces within the tolerance with rows as long as the old table's (to ${far} x the cutoff = PRUNE x noise): ${valid}, missed: ${lost}; best-fit counts that differ: ${recDiff}; best-fit outlines that differ: ${svgDiff}`);
