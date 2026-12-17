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
  airplane: { mean: 0.071, max: 0.54, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.238, far: 1 },
  bee:      { mean: 0.082, max: 0.47, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 1, picture: 0.81, far: 37 },
  compass:  { mean: 0.04, max: 0.65, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 6.639, far: 0 },
  gear:     { mean: 0.039, max: 0.17, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.133, far: 0 },
  house:    { mean: 0.021, max: 0.18, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.107, far: 0 },
  key:      { mean: 0.045, max: 0.33, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.115, far: 0 },
  owl:      { mean: 0.062, max: 0.42, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.334, far: 32 },
  rainbow:  { mean: 0.072, max: 0.25, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.431, far: 2 },
  rocket:   { mean: 0.065, max: 0.7, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.321, far: 2 },
  sailboat: { mean: 0.043, max: 0.44, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.197, far: 5 },
  umbrella: { mean: 0.056, max: 0.53, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.176, far: 4 },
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
