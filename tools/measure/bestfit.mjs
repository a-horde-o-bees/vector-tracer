// Best fit per shape (ink) or per line (regions) for an image: count, largest miss, the tolerance used.
//   node tools/measure/bestfit.mjs cat > out.json
//   node tools/measure/bestfit.mjs cat --no-bends    corners as the Python reference finds them (no corners at bends)
import { loadImage } from '../../test/helpers.mjs';
import { runSync } from '../../src/trace/trace.js';
import { traceImage, createRegionModel, compute, svgRegions, objPoints } from '../../src/regionmodel.js';
import { createModel, fitShape, svgOf } from '../../src/model.js';
import { PREP } from '../../src/prep.js';
if (process.argv.includes('--no-bends')) PREP.bends = false;
const name = process.argv[2], png = await loadImage(name), t0 = performance.now();
const T = runSync(traceImage(png.rgba, png.width, png.height)), t1 = performance.now(), out = { name, items: [] };
if (T.kind === 'ink') {
  const M = createModel(T.D, `${name}.png`); for (const s of M.shapes) fitShape(s);
  for (const s of M.shapes) out.items.push({ id: `shape ${s.i + 1}`, n: s.n, rec: s.ell && s.useEll ? 2 : s.rec, px: s.ell && s.useEll ? s.ell.mx : s.refine(s.rec).px, tol: s.tolUsed ?? null, hidden: s.hidden });
  out.total = M.shapes.filter(s => !s.hidden).reduce((t, s) => t + s.npts(), 0); out.svg = svgOf(M);
} else {
  const M = createRegionModel(T.R, `${name}.png`); for (const f of compute(M)) fitShape(f);
  for (const st of M.stretches) { const f = st.f; out.items.push({ id: st.key, n: f.n, rec: f.ell && f.useEll ? 2 : f.rec, px: f.ell && f.useEll ? f.ell.mx : f.refine(f.rec).px, tol: f.tolUsed ?? null }); }
  out.total = M.objects.filter(o => !o.hidden && o.fill).reduce((t, o) => t + objPoints(o), 0); out.svg = svgRegions(M);
}
out.noise = T.kind === 'ink' ? T.D.noise : T.R.noise; out.crop = T.kind === 'ink' ? T.D.crop : T.R.crop; out.ms = { trace: Math.round(t1 - t0), fit: Math.round(performance.now() - t1) };
console.log(JSON.stringify(out));
