// The planar map (src/trace/planar.js, not used by the page yet) against the Python reference.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { loadImage, fixture } from './helpers.mjs';
import { partition, planarMap } from '../src/trace/planar.js';

for (const name of ['shapes', 'bee']) test(`planar map of ${name}`, async () => {
  const png = await loadImage(name), want = fixture(`${name}.planar.json.gz`);
  const P = partition(png.rgba, png.width, png.height), G = planarMap(P.L, P.W, P.H);
  assert.deepEqual([P.H, P.W], want.shape);
  assert.equal(crypto.createHash('md5').update(Buffer.from(P.L.buffer)).digest('hex'), want.L_md5, 'label map');
  assert.deepEqual(P.regions, want.regions);
  assert.deepEqual(G.vertices, want.vertices);
  const sum = (pts, c) => pts.reduce((s, p) => s + p[c], 0);
  assert.deepEqual(G.edges.map(e => ({ a: e.a, b: e.b, left: e.left, right: e.right, n: e.pts.length, first: e.pts[0], last: e.pts[e.pts.length - 1], sum: [sum(e.pts, 0), sum(e.pts, 1)] })), want.edges);
});
