// Pictures that are not made of flat colors (photographs, shaded pictures): the optional simplify step
// (src/trace/simplify.js, src/trace/smooth.js). Off unless asked for, so nothing here touches how a drawing is traced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceRegions, traceImage } from '../src/regionmodel.js';
import { smooth } from '../src/trace/smooth.js';
import { simplifySteps } from '../src/trace/simplify.js';

// A shaded ball (lit from the upper left, dark at the lower right) and a flat blue square on a backdrop that darkens
// downward, with fine grain all over: three things to the eye, and no flat color anywhere but the square.
function shaded(n = 160) {
  const rgba = new Uint8Array(n * n * 4); let s = 4321; const rnd = () => (s = (s * 1103515245 + 12345) >>> 0, (s >>> 8) / 16777216);
  const cx = 0.4 * n, cy = 0.45 * n, r = 0.3 * n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let c; const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (x >= 0.78 * n && x < 0.94 * n && y >= 0.1 * n && y < 0.26 * n) c = [40, 90, 220];
    else if (d < r) { const l = 0.5 - 0.5 * ((x - cx) + (y - cy)) / (1.5 * r); c = [70 + 180 * l, 30 + 110 * l, 10 + 20 * l]; }   // 0.17 (far side) .. 0.83 (lit side)
    else { const l = 1 - y / n; c = [120 + 80 * l, 140 + 80 * l, 150 + 80 * l]; }
    const i = 4 * (y * n + x); for (let k = 0; k < 3; k++) rgba[i + k] = Math.max(0, Math.min(255, Math.round(c[k] + (rnd() * 2 - 1) * 5))); rgba[i + 3] = 255;
  }
  return { rgba, w: n, h: n };
}
const run = g => runSync(g);

test('smoothing keeps a border and evens out the grain beside it', () => {
  const n = 40, rgba = new Uint8Array(n * n * 4); let s = 99; const rnd = () => (s = (s * 1103515245 + 12345) >>> 0, (s >>> 8) / 16777216);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = 4 * (y * n + x), v = (x < n / 2 ? 60 : 190) + Math.round((rnd() * 2 - 1) * 6); rgba[i] = rgba[i + 1] = rgba[i + 2] = v; rgba[i + 3] = 255; }
  const out = smooth(rgba, n, n, { radius: 4, range: 28, passes: 4 });
  let left = [Infinity, -Infinity], right = [Infinity, -Infinity];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const v = out[4 * (y * n + x)], side = x < n / 2 ? left : right; side[0] = Math.min(side[0], v); side[1] = Math.max(side[1], v); }
  assert.ok(left[1] - left[0] <= 3 && right[1] - right[0] <= 3, `grain of +-6 left: ${left} / ${right}`);   // each side one even color
  assert.ok(Math.abs(left[0] - 60) <= 2 && Math.abs(right[0] - 190) <= 2);                                    // the same colors, the step between them still one pixel wide
  const flat = new Uint8Array(n * n * 4).fill(200); assert.deepEqual([...smooth(flat, n, n)], [...flat]);     // nothing to do on a flat picture
});

test('a shaded picture: bands without the step, fewer with it, and the three things at three areas', () => {
  const P = shaded(), plain = run(traceRegions(P.rgba, P.w, P.h)), auto = run(traceRegions(P.rgba, P.w, P.h, { simplify: { areas: null, colors: null } }));
  assert.ok(plain.regions.length >= 8, `cut by color alone the shading comes out in bands: ${plain.regions.length} areas`);
  // left to itself it joins the weakest borders and keeps the stronger of the ball's bands (detail, in a photograph)
  assert.ok(auto.regions.length >= 3 && auto.regions.length < plain.regions.length, `${auto.regions.length} areas left to itself`);
  assert.ok(auto.simplified.most > auto.simplified.areas && auto.simplified.areas >= 3);
  const R = run(traceRegions(P.rgba, P.w, P.h, { simplify: { areas: 3, colors: null } }));
  assert.equal(R.regions.length, 3); assert.equal(R.palette.length, 3);
  // the ball is one area in its average color (between its lit and its dark side), the square keeps its own
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), cols = R.palette.map(rgb);
  assert.ok(cols.some(c => Math.abs(c[0] - 40) < 6 && Math.abs(c[1] - 90) < 6 && Math.abs(c[2] - 220) < 6), `the square's blue among ${R.palette}`);
  assert.ok(cols.some(c => c[0] > 130 && c[0] < 190 && c[2] < 40), `the ball's average orange among ${R.palette}`);
});

test('the number of areas is a point on one line: more areas only ever divide the ones there', () => {
  const P = shaded(), at = k => run(simplifySteps(P.rgba, P.w, P.h, 6, 28, { areas: k, colors: 5000 }));
  const most = at(5000).most; assert.ok(most > 6);
  let prev = at(2); assert.equal(prev.areas, 2);
  for (const k of [3, 4, 6, most]) {
    const cur = at(k); assert.equal(cur.areas, k); assert.equal(cur.colors, k);   // with colors left alone, every area has its own
    const into = new Map();   // each area at k lies inside one area of the coarser cut
    for (let i = 0; i < cur.lab.length; i++) { const a = cur.lab[i], b = prev.lab[i]; if (!into.has(a)) into.set(a, b); else assert.equal(into.get(a), b); }
    prev = cur;
  }
  const back = at(4), again = (at(6), at(4)); assert.deepEqual([...again.lab], [...back.lab]);   // and stepping back gives the same cut again
});

test('the number of colors: the nearest two become one, and touching areas of one color are one area', () => {
  const P = shaded(), R2 = run(traceRegions(P.rgba, P.w, P.h, { simplify: { areas: 6, colors: 2 } })), R6 = run(traceRegions(P.rgba, P.w, P.h, { simplify: { areas: 6, colors: null } }));
  assert.equal(R2.palette.length, 2); assert.ok(R2.regions.length <= R6.regions.length && R6.palette.length > 2);
});

test('off unless asked for: a drawing traces the same with the option absent, and simplify still traces it', async () => {
  const png = await loadImage('sailboat'), a = run(traceImage(png.rgba, png.width, png.height)), b = run(traceImage(png.rgba, png.width, png.height, {}));
  assert.equal(a.R.simplified, null); assert.deepEqual(a.R.palette, b.R.palette); assert.equal(a.R.regions.length, b.R.regions.length);
  const s = run(traceImage(png.rgba, png.width, png.height, { simplify: { areas: null, colors: null } }));
  assert.equal(s.kind, 'regions'); assert.ok(s.R.regions.length > 1 && s.R.regions.length <= a.R.regions.length);
});
