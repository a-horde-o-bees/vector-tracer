// Every image with a source drawing (test/images/SOURCES.md) scored against it: tools/measure/truth.mjs says what
// each figure means. The source is read exactly, so it is checked first against the image: if the map from SVG units
// to pixels were off, or a shape misread, every figure after it would be measuring that instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { sources, sourcePicture, truthOf, row } from '../tools/measure/truth.mjs';

// What is read from each source: [junctions, corners]. A change here is a change in the tool, not in the tracer.
const READ = {
  airplane: [14, 4], bee: [28, 0], compass: [8, 12], gear: [0, 16], house: [14, 19], key: [0, 7],
  owl: [19, 10], rainbow: [10, 14], rocket: [8, 9], sailboat: [8, 12], umbrella: [8, 2],
};

// The best fit's figures, held where they stand, so a change that makes any of them worse fails here. A change that
// makes one better lowers its figure. mean and max: px from the fit to the true edge; off, missed, kink, corner,
// junction, through: findings counted; picture: the fit painted against the image (mean difference a pixel, 0..765);
// far: pixels over 120 off.
const HELD = {
  airplane: { mean: 0.075, max: 0.73, off: 0, missed: 0, kink: 0, corner: 2, junction: 0, through: 1, picture: 0.243, far: 2 },
  bee:      { mean: 0.081, max: 0.76, off: 0, missed: 0, kink: 1, corner: 0, junction: 0, through: 0, picture: 0.782, far: 18 },
  compass:  { mean: 0.057, max: 1.17, off: 9, missed: 12, kink: 1, corner: 8, junction: 0, through: 2, picture: 6.719, far: 39 },
  gear:     { mean: 0.052, max: 0.15, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.171, far: 0 },
  house:    { mean: 0.043, max: 0.7, off: 0, missed: 0, kink: 0, corner: 4, junction: 0, through: 1, picture: 0.183, far: 2 },
  key:      { mean: 0.065, max: 0.34, off: 0, missed: 0, kink: 0, corner: 1, junction: 0, through: 0, picture: 0.19, far: 4 },
  owl:      { mean: 0.07, max: 1.39, off: 5, missed: 7, kink: 2, corner: 2, junction: 3, through: 5, picture: 0.425, far: 60 },
  rainbow:  { mean: 0.062, max: 0.21, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.408, far: 8 },
  rocket:   { mean: 0.062, max: 0.76, off: 0, missed: 4, kink: 1, corner: 5, junction: 0, through: 1, picture: 0.266, far: 22 },
  sailboat: { mean: 0.04, max: 1.38, off: 2, missed: 3, kink: 4, corner: 0, junction: 0, through: 0, picture: 0.269, far: 100 },
  umbrella: { mean: 0.069, max: 1.39, off: 2, missed: 4, kink: 2, corner: 0, junction: 0, through: 2, picture: 0.283, far: 4 },
};
// Room for the last digit: the figures above are rounded.
const SLACK = { mean: 0.002, max: 0.02, picture: 0.005 };

test('every source drawing is held here', () => {
  assert.deepEqual(sources(), Object.keys(HELD).sort());
  assert.deepEqual(Object.keys(READ).sort(), Object.keys(HELD).sort());
});

for (const name of Object.keys(HELD)) {
  test(`${name}: the source SVG, painted through its map, is ${name}.png`, async () => {
    // Mean |difference| a pixel, summed over R, G and B (0..765). Off by half a pixel it is over 2.5.
    const P = sourcePicture(name, await loadImage(name));
    assert.ok(P.mean < 0.8, `mean difference ${P.mean}`);
    const T = truthOf(name);
    assert.deepEqual([T.junctions.length, T.corners.length], READ[name], 'junctions and corners read from the source');
  });

  test(`${name}: best fit against the source`, async () => {
    const R = await row(name), H = HELD[name];
    for (const k of Object.keys(H)) assert.ok(R[k] <= H[k] + (SLACK[k] ?? 0), `${k} is ${R[k]}, held at ${H[k]}`);
  });
}
