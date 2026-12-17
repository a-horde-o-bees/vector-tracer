// The same drawing at several sizes (tools/measure/sizes.mjs says what each figure means). Four of the source
// drawings are drawn at three quarters of their size, at their size and at one and a half times it, and at their
// size moved by part of a pixel and mirrored; each picture is traced and scored against the source. The tracer's
// rules were all set at the one size the test images have, so it does worse at the others: the figures are held
// where they stand, and a change that makes any of them worse fails here. The whole table (eleven drawings, six
// sizes) is `node tools/measure/sizes.mjs --all` and is in docs/NOTES.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { draw } from '../tools/measure/render.mjs';
import { sizesOf, rowOf, views } from '../tools/measure/sizes.mjs';

const SIZES = [0.75, 1, 1.5];
// findings: what counts against the fit in each view (0.75x, 1x, 1.5x, 1x moved, 1x mirrored); lost: corners and
// junctions found at one size and missed at a larger one; never: found at no size; moved, mirrored: found or missed
// differently in that view than at 1x.
const HELD = {
  airplane: { findings: [5, 0, 4, 1, 0], lost: 0, never: 0, moved: 0, mirrored: 0 },
  house:    { findings: [0, 0, 0, 0, 0], lost: 0, never: 0, moved: 0, mirrored: 0 },
  owl:      { findings: [1, 3, 6, 5, 3], lost: 5, never: 1, moved: 1, mirrored: 0 },
  umbrella: { findings: [0, 0, 4, 1, 0], lost: 0, never: 0, moved: 0, mirrored: 0 },
};

test('the views are each size, then the middle one moved and mirrored', () => {
  assert.deepEqual(views(SIZES).map(v => v.label), ['0.75x', '1x', '1.5x', '1x moved', '1x mirrored']);
});

test('a drawing drawn at its own size is its test image', async () => {
  const png = await loadImage('house'), img = draw('house');
  assert.deepEqual([img.width, img.height], [png.width, png.height]);
  let off = 0; for (let i = 0; i < png.rgba.length; i += 4) for (let j = 0; j < 3; j++) if (img.rgba[i + j] !== png.rgba[i + j]) off++;
  assert.equal(off, 0);
});

for (const name of Object.keys(HELD)) {
  test(`${name}: the same drawing at three sizes, moved and mirrored`, async () => {
    const R = await sizesOf(name, SIZES), r = rowOf(R), H = HELD[name];
    // every corner and junction of the drawing is seen in every one of these pictures, at the same place
    assert.equal(R.features.filter(f => f.state.includes('unseen')).length, 0, 'features not seen in some view');
    r.findings.forEach((n, i) => assert.ok(n <= H.findings[i], `${R.views[i].label}: ${n} findings, held at ${H.findings[i]}`));
    for (const k of ['lost', 'never', 'moved', 'mirrored']) assert.ok(r[k] <= H[k], `${k} is ${r[k]}, held at ${H[k]}`);
  });
}
