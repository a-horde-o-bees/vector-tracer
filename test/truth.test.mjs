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
  blobs: [67, 52], coil: [0, 4], colortunnel: [21, 0], colorwaves: [56, 58], rings: [0, 0], spiral: [43, 37], twist: [20, 0],
};

// The best fit's figures, held where they stand, so a change that makes any of them worse fails here. A change that
// makes one better lowers its figure. mean and max: px from the fit to the true edge; off, missed, kink, corner,
// junction, through: findings counted; picture: the fit painted against the image (mean difference a pixel, 0..765);
// far: pixels over 120 off.
const HELD = {
  airplane: { mean: 0.077, max: 0.54, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.244, far: 1 },
  bee:      { mean: 0.08, max: 0.49, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.818, far: 47 },
  compass:  { mean: 0.043, max: 0.57, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 6.646, far: 0 },
  gear:     { mean: 0.038, max: 0.17, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.106, far: 0 },
  house:    { mean: 0.017, max: 0.18, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.094, far: 0 },
  key:      { mean: 0.072, max: 0.33, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.207, far: 0 },
  owl:      { mean: 0.065, max: 0.42, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.342, far: 46 },
  rainbow:  { mean: 0.063, max: 0.25, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.406, far: 7 },
  rocket:   { mean: 0.062, max: 0.73, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.327, far: 0 },
  sailboat: { mean: 0.038, max: 1.02, off: 1, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.157, far: 4 },
  umbrella: { mean: 0.063, max: 0.53, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.227, far: 5 },
  // the op-art drawings: their pinch points (bands under a pixel or two wide) are where the tracer is weakest
  blobs:       { mean: 0.068, max: 0.6, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 2.382, far: 403 },
  coil:        { mean: 0.07, max: 0.38, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 2.271, far: 358 },
  // colortunnel's stripes narrow into a point at a corner, where they are drawn as a fan: they run in further (fewer
  // edges missed), but the edges running on through that corner bend there
  colortunnel: { mean: 0.074, max: 1.17, off: 2, missed: 7, kink: 0, corner: 0, junction: 0, through: 13, picture: 1.393, far: 359 },
  colorwaves:  { mean: 0.079, max: 0.35, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 1.865, far: 191 },
  rings:       { mean: 0.026, max: 0.05, off: 0, missed: 0, kink: 0, corner: 0, junction: 0, through: 0, picture: 0.449, far: 0 },
  spiral:      { mean: 0.057, max: 1.46, off: 5, missed: 1, kink: 0, corner: 0, junction: 6, through: 1, picture: 2.081, far: 306 },
  // the twist pinches past what the pixels show: its innermost squares pinch side by side within a pixel and end in
  // claws there, which the source counts as edges missed and bends; and a band under a pixel wide that runs on from a
  // tip of a square to the next over pixels holding a tenth of it is not read, so the tip stops short (off)
  twist:       { mean: 0.088, max: 1.54, off: 4, missed: 12, kink: 16, corner: 0, junction: 1, through: 0, picture: 3.417, far: 825 },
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
