// The detection settings measured (Node, one core): points in the SVG and the largest miss at several fit
// tolerances, and corners found at several corner rounding limits.
//   node tools/measure/detect.mjs cat [--fit 2,2.5,3] [--corner 8,12,20]
import { loadImage } from '../../test/helpers.mjs';
import { runSync } from '../../src/trace/trace.js';
import { traceImage, createRegionModel, compute, objPoints, setRegionCorner } from '../../src/regionmodel.js';
import { createModel, fitShape, setCorner } from '../../src/model.js';
import { readDetect } from '../../src/detect.js';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1].split(',').map(Number) : d; };
const name = process.argv[2], png = await loadImage(name), T = runSync(traceImage(png.rgba, png.width, png.height));
const out = { name, noise: T.kind === 'ink' ? T.D.noise : T.R.noise, fit: [], corner: [] };
for (const fit of arg('--fit', [2, 2.5, 3])) {
  const d = readDetect({ fit }), t0 = performance.now(); let total = 0, px = 0, over = 0;
  if (T.kind === 'ink') {
    const M = createModel(T.D, name, d); for (const s of M.shapes) fitShape(s);
    for (const s of M.shapes) { if (s.hidden) continue; total += s.npts(); const m = s.ell && s.useEll ? s.ell.mx : s.refine(s.rec).px; px = Math.max(px, m); if (!(s.ell && s.useEll) && m > fit * M.noise + 1e-9) over++; }
  } else {
    const M = createRegionModel(T.R, name, d); for (const f of compute(M)) fitShape(f);
    total = M.objects.filter(o => !o.hidden && o.fill).reduce((t, o) => t + objPoints(o), 0);
    for (const st of M.stretches) { const f = st.f, m = f.ell && f.useEll ? f.ell.mx : f.refine(f.rec).px; px = Math.max(px, m); if (!(f.ell && f.useEll) && m > fit * M.noise + 1e-9) over++; }
  }
  out.fit.push({ fit, tolPx: +(fit * out.noise).toFixed(4), points: total, largestMiss: +px.toFixed(4), over, ms: Math.round(performance.now() - t0) });
}
for (const corner of arg('--corner', [8, 12, 20])) {
  let n = 0;
  if (T.kind === 'ink') { const M = createModel(T.D, name); setCorner(M, corner); n = M.shapes.filter(s => !s.hidden && !s.ell).reduce((t, s) => t + s.junc.length, 0); }
  else { const M = createRegionModel(T.R, name); compute(M); setRegionCorner(M, corner); n = M.stretches.reduce((t, st) => t + (st.f.ell ? 0 : st.f.junc.length), 0); }
  out.corner.push({ corner, corners: n });
}
console.log(JSON.stringify(out, null, 1));
