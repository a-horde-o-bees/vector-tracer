// PNG decoding matches Pillow's convert('RGBA') byte for byte on the test images.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { IMAGES, loadImage, fixture } from './helpers.mjs';

const want = fixture('images.json');
for (const name of IMAGES) test(`decode ${name}.png`, async () => {
  const r = await loadImage(name);
  assert.equal(r.width, want[name].w); assert.equal(r.height, want[name].h);
  assert.equal(crypto.createHash('sha256').update(r.rgba).digest('hex'), want[name].sha256);
});
