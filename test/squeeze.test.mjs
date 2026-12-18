// Stripes squeezed finer than the pixels (squeeze.js), and thin bands (below). The rings (sixteen whole rings round a
// dot: 17 regions) and the coil (one arm coiled seven times round: 2 regions, the arm and the ground) look alike
// wherever their bands are pressed together; only how the bands come into the squeeze tells them apart. Drawn at
// three quarters of their size their bands there are under a pixel wide and the pixels show a pattern of their own
// (moire), which the fine map alone reads as joined and cut bands; at their size, moved by part of a pixel, the fine
// map reads them itself and is kept. At half their size the bands come in too fine to pair, and the squeeze is left
// as read (not held here).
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

// Thin bands (planar.js thinBands): the twist's rounded squares are each turned until the gap to the next pinches,
// from 3.5 px outside to 0.12 px inside, so no pixel holds mostly the band there. Connected (pinch 1, the default),
// every band the pixels show is drawn on through its pinch; as claws (pinch 0) a band ends in points where it gets
// under half a pixel, the two sides of it join, and there are fewer regions. (Its innermost squares pinch side by side
// within one pixel, where which band goes on through cannot be read: there they end in claws at any pinch.)
test('twist: more regions connected than as claws, moved by part of a pixel', () => {
  const img = picture('twist', 1, [0.3, 0.7]), at = p => runSync(partitionSteps(img.rgba, img.width, img.height, 6, undefined, true, null, p)).regions.length;
  const c = at(0), h = at(0.5), j = at(1); assert.ok(c < h && h < j && j >= 21, `claws ${c}, half ${h}, connected ${j}`);
});

// A fan (squeeze.js): the spiral's 18 spokes twist into one point, under a pixel wide well before it. Each ends in a
// point there, at any pinch: 18 regions and the white (the ring of spokes round the disc touches the disc's own in the
// same colors, so they are one with them).
test('spiral: its spokes each end in the middle, at any pinch', () => {
  for (const s of [0.75, 1]) { const img = picture('spiral', s);
    for (const p of [0, 1]) assert.equal(runSync(partitionSteps(img.rgba, img.width, img.height, 6, undefined, true, null, p)).regions.length, 19, `size ${s}, pinch ${p}`); }
});

test('a drawing of shapes wider than its blends has no squeeze', async () => {
  const { loadImage } = await import('./helpers.mjs'), { premultiply, flatPixels, palette, MERGE } = await import('../src/trace/regions.js');
  for (const name of ['bee', 'cat', 'owl', 'sailboat', 'blobs', 'colorwaves']) {
    const png = await loadImage(name), w = png.width, h = png.height, pm = premultiply(png.rgba, w, h), cols = palette(pm, flatPixels(pm, w, h), w, h, MERGE);
    assert.equal(squeezePixels(pm, cols, w, h, MERGE).reduce((a, b) => a + b, 0), 0, name);
  }
});
