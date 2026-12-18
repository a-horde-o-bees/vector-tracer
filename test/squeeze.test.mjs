// Stripes squeezed finer than the pixels (squeeze.js). The rings (sixteen whole rings round a dot: 17 regions) and the
// coil (one arm coiled seven times round: 2 regions, the arm and the ground) look alike wherever their bands are
// pressed together; only how the bands come into the squeeze tells them apart. Drawn at three quarters of their size
// their bands there are under a pixel wide and the pixels show a pattern of their own (moire), which the fine map
// alone reads as joined and cut bands; at their size, moved by part of a pixel, the fine map reads them itself and is
// kept. At half their size the bands come in too fine to pair, and the squeeze is left as read (not held here).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { draw } from '../tools/measure/render.mjs';
import { partitionSteps } from '../src/trace/planar.js';
import { runSync } from '../src/trace/trace.js';
import { squeezePixels } from '../src/trace/squeeze.js';

function picture(name, s, shift = [0, 0]) {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'images', `${name}.source.json`), 'utf8'));
  return draw(name, { ...m, size: m.size.map(v => Math.ceil(v * s)), map: { deg: m.map.deg, scale: m.map.scale * s, ox: m.map.ox * s + shift[0], oy: m.map.oy * s + shift[1] } });
}
const regions = img => runSync(partitionSteps(img.rgba, img.width, img.height)).regions.length;

for (const [name, n] of [['rings', 17], ['coil', 2]]) {
  test(`${name}: ${n} regions at three quarters of its size, through the moire`, () => assert.equal(regions(picture(name, 0.75)), n));
  test(`${name}: ${n} regions at its size moved by part of a pixel`, () => assert.equal(regions(picture(name, 1, [0.3, 0.7])), n));
}

test('a drawing of shapes wider than its blends has no squeeze', async () => {
  const { loadImage } = await import('./helpers.mjs'), { premultiply, flatPixels, palette, MERGE } = await import('../src/trace/regions.js');
  for (const name of ['bee', 'cat', 'owl', 'sailboat', 'blobs', 'colorwaves']) {
    const png = await loadImage(name), w = png.width, h = png.height, pm = premultiply(png.rgba, w, h), cols = palette(pm, flatPixels(pm, w, h), w, h, MERGE);
    assert.equal(squeezePixels(pm, cols, w, h, MERGE).reduce((a, b) => a + b, 0), 0, name);
  }
});
