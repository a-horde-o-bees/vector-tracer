// Detection settings (src/detect.js): at their defaults nothing changes; each one changes what it should; a change
// made on a fitted model (fit tolerance, corner rounding) gives the same result as tracing and fitting with it from
// the start; choices carry over a trace again; settings round-trip through the working file and the command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, loadImage, imagePath, traceImage as traceInk } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceImage, createRegionModel, compute, svgRegions, objPoints, setRegionFit, setRegionCorner, carryRegions, regionSettings, holeParents } from '../src/regionmodel.js';
import { createModel, fitShape, svgOf, setFit, setCorner, carryInk, settings, workingFile, readWorkingFile, toBase64 } from '../src/model.js';
import { DETECT, detectDefaults, readDetect, savedDetect, traceOptions, detectWork, clampDetect, mapCorners } from '../src/detect.js';

const traced = async (name, d = detectDefaults()) => { const png = await loadImage(name); return runSync(traceImage(png.rgba, png.width, png.height, traceOptions(d))); };
const fitInk = (D, d) => { const M = createModel(D, 'x.png', d); for (const s of M.shapes) fitShape(s); return M; };
const fitRegions = (R, d) => { const M = createRegionModel(R, 'x.png', d); for (const f of compute(M)) fitShape(f); return M; };
const refit = list => { for (const f of list) { f.built = false; f.scanned = false; f.cache = null; } for (const f of list) fitShape(f); };
const inkPoints = M => M.shapes.filter(s => !s.hidden).reduce((t, s) => t + s.npts(), 0);
const inkMiss = M => Math.max(...M.shapes.filter(s => !s.hidden && !(s.ell && s.useEll)).map(s => s.refine(s.rec).px));

test('settings: defaults, clamping, what is saved, what each change needs', () => {
  const d = detectDefaults();
  assert.deepEqual(d, { fit: 2.5, rounding: 2.5, speck: null, colors: 28, simplify: 0, areas: null, ncolors: null, pinch: 1 });
  assert.deepEqual(traceOptions(d), {}); assert.equal(savedDetect(d), undefined); assert.deepEqual(readDetect(undefined), d); assert.deepEqual(readDetect({}), d);
  assert.equal(clampDetect('fit', 0.2), DETECT.fit.min); assert.equal(clampDetect('fit', 99), DETECT.fit.max); assert.equal(clampDetect('fit', 'x'), 2.5); assert.equal(clampDetect('fit', 2.04), 2);
  assert.equal(clampDetect('rounding', 3.26), 3.3); assert.equal(clampDetect('rounding', 40), DETECT.rounding.max); assert.equal(clampDetect('speck', -3), 0); assert.equal(clampDetect('colors', 1e9), DETECT.colors.max);
  assert.deepEqual(readDetect({ fit: '2', speck: 6, bogus: 1 }), { ...d, fit: 2, speck: 6 });
  assert.deepEqual(savedDetect({ ...d, rounding: 4 }), { rounding: 4 });
  assert.deepEqual(readDetect({ corner: 20 }), d, 'the old setting (px) is not read as a share');
  assert.deepEqual(traceOptions({ ...d, rounding: 4, speck: 3, colors: 40 }), { rounding: 4, speckArea: 9, colorTol: 40 });
  assert.equal(detectWork(d, { ...d, fit: 3 }), 'fit'); assert.equal(detectWork(d, { ...d, fit: 3, rounding: 1 }), 'corners');
  assert.equal(detectWork(d, { ...d, speck: 2 }), 'trace'); assert.equal(detectWork(d, { ...d, colors: 40 }), 'trace'); assert.equal(detectWork(d, d), '');
  // simplify (for photographs) and its two numbers: nothing at all unless it is on
  assert.deepEqual(traceOptions({ ...d, areas: 30, ncolors: 6 }), {}); assert.equal(detectWork(d, { ...d, areas: 30, ncolors: 6 }), '');
  assert.deepEqual(traceOptions({ ...d, simplify: 1 }), { simplify: { areas: null, colors: null } });
  assert.deepEqual(traceOptions({ ...d, simplify: 1, areas: 30, ncolors: 6 }), { simplify: { areas: 30, colors: 6 } });
  assert.equal(detectWork(d, { ...d, simplify: 1 }), 'trace'); assert.equal(detectWork({ ...d, simplify: 1 }, { ...d, simplify: 1, areas: 30 }), 'trace'); assert.equal(detectWork({ ...d, simplify: 1 }, { ...d, simplify: 1, ncolors: 4 }), 'trace');
  // pinch points: from claws (0) to connect (1, the default); a change traces again
  assert.deepEqual(traceOptions({ ...d, pinch: 0.4 }), { pinch: 0.4 }); assert.equal(detectWork(d, { ...d, pinch: 0 }), 'trace');
  assert.equal(clampDetect('pinch', 1.7), 1); assert.equal(clampDetect('pinch', 0.333), 0.33); assert.deepEqual(savedDetect({ ...d, pinch: 0 }), { pinch: 0 });
  assert.deepEqual(savedDetect({ ...d, simplify: 1, areas: 30 }), { simplify: 1, areas: 30 }); assert.deepEqual(readDetect({ simplify: 1, areas: '30.4', ncolors: 0 }), { ...d, simplify: 1, areas: 30, ncolors: 1 });
});

test('corners carried to the same place when found again', () => {
  const J = [{ m: 10, s: 1 }, { m: 50, s: 0 }, { m: 90, s: 0 }];
  const r = mapCorners(J, [false, true, false], [{ m: 12, s: 1 }, { m: 52, s: 0 }], 100);   // the first switched to rounded, the second to sharp
  assert.deepEqual(r.cst, [false, true]); assert.equal(r.lost, 0);
  const r2 = mapCorners(J, [true, true, true], [{ m: 30, s: 0 }], 100);   // nothing near: the switched ones are lost
  assert.deepEqual(r2.cst, [false]); assert.equal(r2.lost, 2);
});

test('cat: fit tolerance 2 gives at least as many points, none missing by more than 2x noise (but where the rule has to raise it); the same as fitting with it from the start; back to 2.5 is as recorded', async () => {
  const D = await traceInk('cat'), M = fitInk(D, detectDefaults());
  const p25 = inkPoints(M), svg25 = svgOf(M), miss25 = inkMiss(M);
  assert.equal(p25, 391); assert.ok(miss25 <= 2.5 * M.noise + 1e-9);
  M.shapes[1].off = 2; M.shapes[1].place(); M.shapes[11].cst = M.shapes[11].cst.map(v => !v); refit([M.shapes[11]]);   // choices that must survive
  const before = settings(M);
  refit(setFit(M, 2));
  const p2 = inkPoints(M), miss2 = inkMiss(M);
  assert.ok(p2 >= p25, `${p2} >= ${p25}`);
  // no miss over the new limit, except where no outline gets that close and the rule raises it (the K, shape 15)
  const live = M.shapes.filter(s => !s.hidden && !(s.ell && s.useEll)), raised = live.filter(s => s.tolUsed > 2 * M.noise + 1e-12);
  assert.ok(live.every(s => s.refine(s.rec).px <= s.tolUsed + 1e-9));
  assert.ok(live.filter(s => !raised.includes(s)).every(s => s.refine(s.rec).px <= 2 * M.noise + 1e-9), 'within 2x noise');
  assert.deepEqual(raised.map(s => s.i + 1), [15]); assert.ok(miss2 < miss25);
  const after = settings(M); assert.deepEqual({ ...after, detect: undefined }, { ...before, detect: undefined }, 'every choice kept'); assert.deepEqual(after.detect, { fit: 2 });
  assert.equal(M.shapes[1].k, M.shapes[1].rec + 2);
  const F = fitInk(D, { ...detectDefaults(), fit: 2 }); F.shapes[1].off = 2; F.shapes[1].place(); F.shapes[11].cst = M.shapes[11].cst.slice(); refit([F.shapes[11]]);
  assert.equal(svgOf(M), svgOf(F), 'a refit at 2 is the same as a fresh fit at 2');
  refit(setFit(M, 2.5)); M.shapes[1].off = 0; M.shapes[1].place(); M.shapes[11].cst = M.shapes[11].junc.map(j => !!j.s); refit([M.shapes[11]]);
  assert.equal(svgOf(M), svg25, 'back at the default: as recorded');
});

// The largest corner rounding is a share of the drawing's longer side: the colored part of shapes.png is 261 px wide
// (2.5%: 6.5 px; 8%: 20.9 px), the cat's ink 913 px high (0.9%: 8.2 px; 2.5%: 22.8 px; 4%: 36.5 px).
test('corner rounding: a larger limit finds the rounded squares\' corners; cat corners at 0.9, 2.5, 4%; at 2.5% nothing changes', async () => {
  const T12 = await traced('shapes'), T20 = await traced('shapes', { ...detectDefaults(), rounding: 8 });
  const corners = M => M.stretches.reduce((t, st) => t + (st.f.ell ? 0 : st.f.junc.length), 0);
  const M12 = createRegionModel(T12.R, 's.png'); compute(M12);
  assert.equal(corners(M12), 0, 'at 6.5 px the rounded squares (radius 14 and 22) are curves');
  const M20 = createRegionModel(T20.R, 's.png', { ...detectDefaults(), rounding: 8 }); compute(M20);
  const sq = M20.stretches.map(st => st.f.junc.length);
  assert.ok(sq.includes(4), `at 20.9 px the square of radius 14 has its 4 corners (${sq})`);
  assert.ok(M20.stretches.flatMap(st => st.f.junc).every(j => j.r > 12 && j.r <= 20.9));
  const D = await traceInk('cat'), n = c => { const M = createModel(D, 'c.png'); const r = setCorner(M, c); return [M.shapes.reduce((t, s) => t + s.junc.length, 0), r.todo.length]; };
  const [c8] = n(0.9), [c12, ch12] = n(2.5), [c20] = n(4);
  assert.equal(c12, 169); assert.equal(ch12, 0, 'setting the default changes nothing');   // the ear counter's tip, once lost when two runs failed to pair (prep.js junctions)
  // mirror images get the same corners: both inner ears their five (the right one's tip and notch lay just past a
  // fixed 12 px reach), and the nose only its bottom point (not the curve into its neck, found on one side only)
  const Mc = createModel(D, 'c.png'); assert.deepEqual([Mc.shapes[2].junc.length, Mc.shapes[3].junc.length, Mc.shapes[7].junc.length], [5, 5, 1]);
  assert.ok(c8 <= c12 && c20 >= c12, `${c8} <= ${c12} <= ${c20}`);
});

test('bee: corner rounding 4% (20 px) on a fitted model is the same as tracing with it; fit tolerance too', async () => {
  const T = await traced('bee'), M = fitRegions(T.R, detectDefaults()), svg0 = svgRegions(M);
  const r = setRegionCorner(M, 4); refit(r.todo);
  assert.ok(r.todo.length > 0, 'some lines have new corners');
  const F = fitRegions(T.R, { ...detectDefaults(), rounding: 4 });
  assert.equal(svgRegions(M), svgRegions(F));
  refit(setRegionFit(M, 3)); const G = fitRegions(T.R, { ...detectDefaults(), rounding: 4, fit: 3 });
  assert.equal(svgRegions(M), svgRegions(G));
  assert.ok(objPts(M) <= objPts(F), 'a looser fit tolerance never needs more points');
  const r2 = setRegionCorner(M, 2.5); refit(r2.todo); refit(setRegionFit(M, 2.5));
  assert.equal(svgRegions(M), svg0, 'back at the defaults');
});
const objPts = M => M.objects.filter(o => !o.hidden && o.fill).reduce((t, o) => t + objPoints(o), 0);

test('smallest shape kept: the cat traced again hides more specks; per-shape choices carry over', async () => {
  const D = await traceInk('cat'), M = createModel(D, 'cat.png');
  assert.equal(D.shapes.filter(s => s.hidden).length, 0);
  M.shapes[3].off = 1; M.shapes[5].fill = null; M.shapes[2].z = 7; M.palette[0].hex = '#ff0000';
  const T = await traced('cat', { ...detectDefaults(), speck: 30 }), N = createModel(T.D, 'cat.png', { ...detectDefaults(), speck: 30 });
  assert.equal(T.D.speckArea, 900); assert.equal(N.shapes.length, M.shapes.length);
  const small = N.shapes.filter(s => s.auto === 'small');
  assert.ok(small.length > 0, `${small.length} shapes under 30 px across`);
  const note = carryInk(M, N);
  assert.match(note, /now too small and start hidden/);
  assert.equal(N.shapes[3].off, 1); assert.equal(N.shapes[2].z, 7); assert.equal(N.palette[0].hex, '#ff0000');
  assert.ok(small.every(s => s.hidden));
  if (N.shapes[5].auto !== 'small') assert.equal(N.shapes[5].fill, null);
});

test('color tolerance: the bee traced with a much larger one has fewer colors and regions; the choices are reset with a note', async () => {
  const T = await traced('bee'), M = createRegionModel(T.R, 'bee.png');
  const U = await traced('bee', { ...detectDefaults(), colors: 120 }), N = createRegionModel(U.R, 'bee.png', { ...detectDefaults(), colors: 120 });
  assert.ok(U.R.palette.length < T.R.palette.length, `${U.R.palette.length} < ${T.R.palette.length} colors`);
  assert.match(carryRegions(M, N), /regions changed/);
  const S = await traced('bee', { ...detectDefaults(), colors: 28 }), P = createRegionModel(S.R, 'bee.png');
  M.objects[2].hidden = true; M.objects[4].fill = null;
  assert.equal(carryRegions(M, P), ''); assert.deepEqual(regionSettings(P), regionSettings(M), 'the same regions: every choice carried over');
});

test('regions sitting in a hole of another region', async () => {
  const T = await traced('bee'), M = createRegionModel(T.R, 'bee.png'), H = holeParents(M);
  assert.deepEqual([...H].map(([o, p]) => `${o.name} in ${p.name}`), ['Region 10 in Region 17', 'Region 11 in Region 17', 'Region 16 in Region 23']);
  // every shape is painted solid: the head is drawn without the eyes' holes while the eyes are filled; an eye cut out
  // (no fill) opens its hole in the head again
  compute(M); const head = M.objects.find(o => o.name === 'Region 17'), eye = M.objects.find(o => o.name === 'Region 10');
  assert.equal(head.cycles.length, 3); assert.equal(head.drawn.length, 1, 'the head is solid under its filled eyes');
  eye.fill = null; compute(M);
  assert.equal(head.drawn.length, 2, 'a cut-out eye is a hole in the head');
  eye.hidden = true; compute(M);
  assert.equal(head.drawn.length, 1, 'a hidden eye leaves the head solid');
});

test('working file and command line carry the settings', async () => {
  const D = await traceInk('shapes'), M = createModel(D, 'shapes.png', { ...detectDefaults(), fit: 2, rounding: 4 });
  const bytes = new Uint8Array(fs.readFileSync(imagePath('shapes')));
  const file = JSON.parse(JSON.stringify(workingFile(M, { name: 'shapes.png', type: 'image/png', base64: toBase64(bytes) })));
  assert.deepEqual(file.detect, { fit: 2, rounding: 4 });
  assert.deepEqual(readDetect(readWorkingFile(file).choices.detect), { ...detectDefaults(), fit: 2, rounding: 4 });
  assert.equal(settings(createModel(D, 'shapes.png')).detect, undefined, 'none written at the defaults');
  // the command line: from the working file, and as options (which override the file)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-')), wf = path.join(dir, 'w.json'), cli = path.join(ROOT, 'cli.mjs');
  const T = await traced('bee', { ...detectDefaults(), fit: 3 }), want = svgRegions(fitRegions(T.R, { ...detectDefaults(), fit: 3 }));
  const bee = new Uint8Array(fs.readFileSync(imagePath('bee')));
  const B = createRegionModel(T.R, 'bee.png', { ...detectDefaults(), fit: 3 });
  fs.writeFileSync(wf, JSON.stringify({ format: 'vector-tracer working file', version: 3, ...regionSettings(B), imageFile: { name: 'bee.png', type: 'image/png', data: toBase64(bee) } }));
  const run = (...a) => { const o = path.join(dir, `${a.length}.svg`); execFileSync(process.execPath, [cli, 'export', ...a, '-o', o], { stdio: 'pipe' }); return fs.readFileSync(o, 'utf8'); };
  assert.equal(run(wf), want, 'from the working file');
  assert.equal(run(imagePath('bee'), '--fit-tolerance', '3'), want, 'as an option');
  assert.notEqual(run(wf, '--fit-tolerance', '2.5'), want, 'an option overrides the file');
});
