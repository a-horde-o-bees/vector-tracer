// Image export settings (src/raster.js): defaults and clamping, the output box, where the artwork goes (the limiting
// side touched at margin 0, centred on the other), the SVG widened to the box, and the working file keeping them
// without changing the SVG (an older file without them opens with the defaults and the same SVG).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, traceImage } from './helpers.mjs';
import { RASTER_DEFAULTS, readRaster, rasterBox, matchWidth, placeArt, rasterSvg } from '../src/raster.js';
import { createModel, fitShape, svgOf, settings, applySettings, presetShapes } from '../src/model.js';

test('settings: absent means the defaults, odd values are clamped', () => {
  assert.deepEqual(readRaster(undefined), RASTER_DEFAULTS);
  assert.deepEqual(readRaster({}), RASTER_DEFAULTS);
  const r = readRaster({ format: 'gif', w: 99999, h: 2, match: false, margin: 80, solid: 1, bg: '#ABCDEF', quality: 0 });
  assert.deepEqual(r, { format: 'png', w: 8192, h: 8, match: false, margin: 45, solid: true, bg: '#abcdef', quality: 1 });
  assert.equal(readRaster({ bg: 'red' }).bg, '#ffffff'); assert.equal(readRaster({ quality: 'x' }).quality, 90); assert.equal(readRaster({ format: 'webp' }).format, 'webp');
});
test('the box: the artwork size by default; matched to its proportions; clamped', () => {
  const R = readRaster();
  assert.deepEqual(rasterBox(R, 813, 913, 813, 913), [813, 913]);
  assert.deepEqual(rasterBox({ ...R, w: 400 }, 800, 200, 800, 200), [400, 100]);
  assert.deepEqual(rasterBox({ ...R, w: 400, h: 400, match: false }, 800, 200, 800, 200), [400, 400]);
  assert.deepEqual(rasterBox({ ...R, w: 8192 }, 100, 1000, 100, 1000), [819, 8192]);   // both shrink together
  assert.deepEqual(rasterBox({ ...R, w: 8 }, 1000, 100, 1000, 100), [80, 8]);
  assert.equal(matchWidth(100, 800, 200), 400);
});
test('placing the artwork: the limiting side touched, centred on the other; margin of the limiting side', () => {
  let a = placeArt(1000, 500, 100, 100, 0);   // height limits
  assert.deepEqual([a.x, a.y, a.w, a.h], [250, 0, 500, 500]);
  a = placeArt(400, 1000, 200, 100, 0);       // width limits
  assert.deepEqual([a.x, a.y, a.w, a.h], [0, 400, 400, 200]);
  a = placeArt(1000, 500, 100, 100, 10);      // 10% of 500 = 50 px on every side
  assert.deepEqual([a.m, a.x, a.y, a.w, a.h], [50, 300, 50, 400, 400]);
  a = placeArt(813, 913, 813, 913, 0); assert.equal(a.s, 1); assert.deepEqual([a.x, a.y], [0, 0]);
});
test('the SVG widened to the box: viewBox covers the box at the artwork scale', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 50" width="100" height="50">\n<path d="M0 0Z"/>\n</svg>\n';
  const a = placeArt(400, 400, 100, 50, 0), out = rasterSvg(svg, [10, 20, 100, 50], 400, 400, a);
  assert.equal(out, svg.replace('viewBox="10 20 100 50" width="100" height="50"', 'viewBox="10 -5 100 100" width="400" height="400"'));
  assert.throws(() => rasterSvg('<svg/>', [0, 0, 1, 1], 8, 8, placeArt(8, 8, 1, 1, 0)));
});
async function fitted(choices) {
  const M = createModel(await traceImage('shapes'), 'shapes.png');
  if (choices) presetShapes(M, choices);
  for (const s of M.shapes) fitShape(s);
  if (choices) { applySettings(M, choices, true); for (const s of M.shapes) if (s.built && !s.scanned) fitShape(s); }
  return M;
}
test('the working file keeps the image settings; an older file opens with the defaults and the same SVG', async () => {
  const M = await fitted(null), svg = svgOf(M);
  Object.assign(M.X.raster, { format: 'jpg', w: 640, margin: 10, bg: '#102030', quality: 75 });
  assert.equal(svgOf(M), svg, 'image settings do not touch the SVG');
  const o = JSON.parse(JSON.stringify(settings(M)));
  assert.deepEqual(o.export.raster, { ...RASTER_DEFAULTS, format: 'jpg', w: 640, margin: 10, bg: '#102030', quality: 75 });
  const M2 = await fitted(o); assert.deepEqual(M2.X.raster, M.X.raster); assert.equal(svgOf(M2), svg);
  const old = fixture('shapes.legacy-work.json'); assert.equal(old.export && old.export.raster, undefined);
  const M3 = await fitted(old); assert.deepEqual(M3.X.raster, RASTER_DEFAULTS); assert.equal(svgOf(M3), fixture('shapes.legacy-work.svg'));
  M2.X.raster.w = 1; applySettings(M2, { export: { pad: 0 } }, false); assert.deepEqual(M2.X.raster, RASTER_DEFAULTS, 'export options without them: the defaults');
});
