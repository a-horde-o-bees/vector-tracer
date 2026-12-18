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
  // the op-art drawings (tools/make_opart.mjs)
  blobs: [67, 52], colortunnel: [21, 0], colorwaves: [56, 58], fan: [2, 45], rings: [0, 0], spiral: [43, 37],
  tunnel: [12, 0], waves: [0, 60],
};

// The best fit's figures, held where they stand, so a change that makes any of them worse fails here. A change that
// makes one better lowers its figure. mean and max: px from the fit to the true edge; off, missed, kink, corner,
// junction, through: findings counted; picture: the fit painted against the image (mean difference a pixel, 0..765);
// far: pixels over 120 off.
const HELD = {
  airplane: { mean: 0.076, max: 0.54, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.235, far: 1 },
  bee:      { mean: 0.08, max: 0.49, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.81, far: 43 },
  compass:  { mean: 0.043, max: 0.59, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 6.648, far: 0 },
  gear:     { mean: 0.038, max: 0.17, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.106, far: 0 },
  house:    { mean: 0.017, max: 0.18, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.094, far: 0 },
  key:      { mean: 0.072, max: 0.33, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.207, far: 0 },
  owl:      { mean: 0.065, max: 0.42, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.342, far: 46 },
  rainbow:  { mean: 0.063, max: 0.25, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.406, far: 7 },
  rocket:   { mean: 0.06, max: 0.73, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.301, far: 0 },
  sailboat: { mean: 0.039, max: 0.44, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.161, far: 0 },
  umbrella: { mean: 0.063, max: 0.53, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.227, far: 5 },
  // the op-art drawings: their pinch points (bands under a pixel or two wide) are where the tracer is weakest
  blobs:       { mean: 0.069, max: 0.78, off: 0, missed: 1, kink: 0, corner: 0, junction: 1, through: 0, picture: 2.454, far: 485 },
  colortunnel: { mean: 0.153, max: 2.21, off: 47, missed: 48, kink: 51, corner: 0, junction: 0, through: 13, picture: 4.251, far: 1718 },
  colorwaves:  { mean: 0.079, max: 0.35, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 1.865, far: 191 },
  fan:         { mean: 0.124, max: 1.93, off: 29, missed: 33, kink: 20, corner: 0, junction: 0, through: 0, picture: 6.916, far: 2057 },
  rings:       { mean: 0.1, max: 2.03, off: 26, missed: 26, kink: 40, corner: 0, junction: 0, through: 0, picture: 5.899, far: 1754 },
  spiral:      { mean: 0.084, max: 4.0, off: 26, missed: 26, kink: 21, corner: 0, junction: 6, through: 0, picture: 3.284, far: 815 },
  tunnel:      { mean: 0.116, max: 2.16, off: 46, missed: 53, kink: 51, corner: 0, junction: 1, through: 0, picture: 5.999, far: 1493 },
  waves:       { mean: 0.072, max: 0.63, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 3.112, far: 727 },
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
