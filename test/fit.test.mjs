// End to end in Node: pixels -> trace -> fit every shape -> SVG, byte for byte the recorded best-fit SVG
// (test/fixtures/<name>.baseline.svg, made by test/make_svg_fixtures.mjs; the multi-color images through the old
// stacked path). The fit is deterministic, so any difference is a change in results.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IMAGES, fixture, traceImage } from './helpers.mjs';
import { createModel, fitShape, svgOf } from '../src/model.js';

const TOTAL = { shapes: 16, cat: 427, bee: 522 };
for (const name of IMAGES) test(`${name}: best-fit SVG as recorded (${TOTAL[name]} points)`, async () => {
  const M = createModel(await traceImage(name), `${name}.png`);
  for (const s of M.shapes) fitShape(s);
  assert.equal(M.shapes.filter(s => !s.hidden).reduce((t, s) => t + s.npts(), 0), TOTAL[name]);
  assert.equal(svgOf(M), fixture(`${name}.baseline.svg`));
});
