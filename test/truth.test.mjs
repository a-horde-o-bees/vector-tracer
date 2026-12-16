// The bee's best fit against the drawing it was rendered from (test/images/bee.source.svg; tools/measure/truth.mjs
// says what each figure means). The source is read exactly, so it is checked first against bee.png: if the map from
// SVG units to pixels were off, every figure after it would be measuring that instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadImage } from './helpers.mjs';
import { readSVG, similarity, painter } from '../tools/measure/svgtruth.mjs';
import { measure } from '../tools/measure/truth.mjs';

test('bee: the source SVG, painted through its map, is bee.png', async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/images/bee.source.json'), 'utf8'));
  const { shapes } = readSVG(fs.readFileSync(path.join(ROOT, 'test/images/bee.source.svg'), 'utf8'));
  const paint = painter(shapes, similarity(meta.map), meta.background), png = await loadImage('bee');
  let sum = 0, n = 0;
  for (let y = 0; y < png.height; y += 2) for (let x = 0; x < png.width; x += 2) {
    let c = [0, 0, 0];
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) { const q = paint([x + (a + 0.5) / 4, y + (b + 0.5) / 4]); c = c.map((v, j) => v + q[j] / 16); }
    const i = 4 * (y * png.width + x); sum += c.reduce((s, v, j) => s + Math.abs(v - png.rgba[i + j]), 0); n++;
  }
  // Mean |difference| per pixel, summed over R, G and B (0..765). Off by half a pixel it is over 2.5.
  assert.ok(sum / n < 0.8, `mean difference ${(sum / n).toFixed(3)}`);
});

// Held where they stand, so a change that makes any of them worse fails here. A change that makes one better
// lowers its figure.
test('bee: best fit against the source edges', async () => {
  const { S } = await measure('bee');
  assert.equal(S.junctions, 28, 'junctions found in the source');
  assert.ok(S.edge.mean <= 0.095, `mean distance from the fit to the edge ${S.edge.mean} px`);
  assert.ok(S.edge.max <= 0.85, `largest distance from the fit to the edge ${S.edge.max} px`);
  assert.equal(S.off.length, 0, `places the fit is off the edge: ${JSON.stringify(S.off)}`);
  assert.equal(S.missed.length, 0, `places an edge is missed: ${JSON.stringify(S.missed)}`);
  assert.ok(S.kink.length <= 1, `corners on smooth edges: ${JSON.stringify(S.kink)}`);
  assert.equal(S.junction.length, 0, `junctions without a corner: ${JSON.stringify(S.junction)}`);
  assert.equal(S.through.length, 0, `edges bent where they run through a junction: ${JSON.stringify(S.through)}`);
});
