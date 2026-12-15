// Regenerate the best-fit SVG fixtures after a deliberate change to the best-fit rule or to how corners are found
// (node tools/make_svg_fixtures.mjs), and the junctions (corners as crossings, with bends) of each traced image.
// The traced page data fixtures still come from the Python reference (reference/make_fixtures.py).
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { IMAGES, ROOT, fixture, traceImage, loadImage } from '../test/helpers.mjs';
import { trace, runSync } from '../src/trace/trace.js';
import { createModel, fitShape, svgOf, presetShapes, applySettings } from '../src/model.js';
const out = f => path.join(ROOT, 'test', 'fixtures', f);
const junc = (D, f) => fs.writeFileSync(out(f), zlib.gzipSync(JSON.stringify(D.shapes.map(s => s.j))));
for (const name of IMAGES) junc(await traceImage(name), `${name}.junctions.json.gz`);
{ const png = await loadImage('bee'); junc(runSync(trace(png.rgba, png.width, png.height, { channel: 'dark' })), 'bee.dark.junctions.json.gz'); }
for (const name of IMAGES) {
  const M = createModel(await traceImage(name), `${name}.png`); for (const s of M.shapes) fitShape(s);
  fs.writeFileSync(out(`${name}.baseline.svg`), svgOf(M));
  console.log(name, M.shapes.filter(s => !s.hidden).reduce((t, s) => t + s.npts(), 0), 'points');
}
const w = fixture('shapes.legacy-work.json'), M = createModel(await traceImage('shapes'), 'shapes.png');
presetShapes(M, w); for (const s of M.shapes) fitShape(s); applySettings(M, w, true); for (const s of M.shapes) if (s.built && !s.scanned) fitShape(s);
fs.writeFileSync(out('shapes.legacy-work.svg'), svgOf(M));
