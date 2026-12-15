// The OpenCV pieces in src/trace/ against what OpenCV itself gives on small random inputs
// (test/fixtures/opencv.json.gz, made by reference/make_fixtures.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';
import { resizeCubicU8, resizeCubicF32 } from '../src/trace/resize.js';
import { gaussianU8, gaussianF32, kernelSize } from '../src/trace/gaussian.js';
import { findContours, contourArea } from '../src/trace/contours.js';
import { connectedComponents } from '../src/trace/components.js';
import { fitEllipse } from '../src/trace/ellipse.js';
import { fillPoly, pointPolygonTest } from '../src/trace/fill.js';
import { runSync } from '../src/trace/trace.js';

const C = fixture('opencv.json.gz');
const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);
// float results: exact away from the image border; within one float32 rounding (at the scale of 255) in a band
// of `band` pixels along it, where OpenCV's border code sums in another order (in use that band is the crop's empty margin)
function floatMatch(got, want, w, h, band, what) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, g = got[i], v = Math.fround(want[i]);
    if (x >= band && y >= band && x < w - band && y < h - band) assert.equal(g, v, `${what}: (${x}, ${y})`);
    else assert.ok(Math.abs(g - v) <= 2 ** -15, `${what}: (${x}, ${y}) at the border`);   // one float32 rounding at 255
  }
}

test('bicubic upscale: 8-bit exact; float (integer-valued input) exact away from the border', () => {
  for (const c of C.resize) {
    assert.ok(same(resizeCubicU8(Uint8Array.from(c.in), c.w, c.h, 4), c.u8), `u8 ${c.w}x${c.h}`);
    floatMatch(resizeCubicF32(Float32Array.from(c.in), c.w, c.h, 4), c.f32, 4 * c.w, 4 * c.h, 8, `f32 ${c.w}x${c.h}`);
  }
});
test('Gaussian blur: 8-bit exact; float exact away from the border', () => {
  for (const c of C.gauss) {
    assert.ok(same(runSync(gaussianU8(Uint8Array.from(c.u8in), c.w, c.h, c.s)), c.u8), `u8 sigma ${c.s}`);
    floatMatch(runSync(gaussianF32(Float32Array.from(c.f32in), c.w, c.h, c.s)), c.f32, c.w, c.h, kernelSize(c.s, false) >> 1, `f32 sigma ${c.s}`);
  }
});
test('border following: points, start, direction, order, areas and parents (list, external, ccomp)', () => {
  for (const c of C.contours) for (const mode of ['list', 'external', 'ccomp']) {
    const r = findContours(Uint8Array.from(c.m), c.w, c.h, mode), w = c[mode];
    assert.equal(r.contours.length, w.pts.length, `${mode} count`);
    r.contours.forEach((ct, k) => { assert.deepEqual(Array.from(ct), w.pts[k], `${mode} contour ${k}`); assert.equal(contourArea(ct), w.area[k]); if (mode === 'ccomp') assert.equal(r.parent[k], w.parent[k]); });
  }
});
test('connected components: labels in OpenCV order, 4- and 8-connected', () => {
  for (const c of C.cc) for (const conn of [4, 8]) assert.ok(same(connectedComponents(Uint8Array.from(c.m), c.w, c.h, conn).labels, c[conn]), `${conn}-connected ${c.w}x${c.h}`);
});
test('fitEllipse: identical float32 results', () => {
  for (const c of C.ellipse) { const r = fitEllipse(c.x, c.y); assert.deepEqual([r.cx, r.cy, r.w, r.h, r.angle], c.r); }
});
test('fillPoly and pointPolygonTest', () => {
  for (const c of C.fill) {
    const m = new Uint8Array(60 * 50); fillPoly(m, 60, 50, Int32Array.from(c.pts), 1); assert.ok(same(m, c.m));
    const xs = c.pts.filter((_, i) => i % 2 === 0), ys = c.pts.filter((_, i) => i % 2 === 1);
    c.q.forEach(([x, y], k) => assert.equal(pointPolygonTest(xs, ys, x, y), c.inside[k]));
  }
});
