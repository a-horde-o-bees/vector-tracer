// Pictures that are not clean drawings: saved with lossy compression (noise beside every edge) or softly focused.
// Their thin shapes have no pixel that passes the strict flatness test, so the labelling judges flatness in a looser
// way for them (src/trace/regions.js, NOISY), and only for them: a clean drawing is labelled as it would be without
// that (its stripes too fine for any pixel to be flat are read the same way in either).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceRegions } from '../src/regionmodel.js';
import { premultiply, flatPixels, palette, label } from '../src/trace/regions.js';

// A black disc and six black rings `wd` px wide on white, drawn with 4x4 sampling. Within 3 px of an edge every channel
// carries a fixed noise of +-amp, and +-2 elsewhere, which is how lossy compression leaves a picture.
function rings(n, wd, amp) {
  const R = 12 + wd * 12, rgba = new Uint8Array(n * n * 4); let s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) >>> 0, (s >>> 8) / 16777216);
  const black = r => r < 12 || (r < R && Math.floor((r - 12) / wd) % 2 === 1);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let c = 0; for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) c += black(Math.hypot(x + (a + 0.5) / 4 - n / 2, y + (b + 0.5) / 4 - n / 2)) ? 0 : 1;
    const r = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2), near = r > 9 && r < R + 3, i = 4 * (y * n + x);
    for (let k = 0; k < 3; k++) rgba[i + k] = Math.max(0, Math.min(255, Math.round(255 * c / 16 + (rnd() * 2 - 1) * (near ? amp : 2)))); rgba[i + 3] = 255; }
  return { rgba, w: n, h: n };
}
// how many closed lines the areas of one color have between them, by darkness
const count = R => { const dark = R.regions.filter(r => parseInt(R.palette[r.color].slice(1, 3), 16) < 128).length; return { dark, light: R.regions.length - dark }; };

test('noisy rings 3 px wide: every ring is found, in its own color', () => {
  const P = rings(140, 3, 14), R = runSync(traceRegions(P.rgba, P.w, P.h));
  assert.equal(R.palette.length, 2);
  // the disc and six rings are dark; six rings between them and the surround are light. Read strictly, two of the
  // rings have no flat pixel and are lost to the color beside them.
  assert.deepEqual(count(R), { dark: 7, light: 7 });
});

test('noisy rings 4 px wide: traced without an error', () => {
  // A corner the noise makes in a ring is read as a tip; the read then runs to its far end still a pixel wide.
  // It used to fail there ("Cannot read properties of undefined (reading 'w')").
  const P = rings(140, 4, 14), R = runSync(traceRegions(P.rgba, P.w, P.h));
  assert.deepEqual(count(R), { dark: 7, light: 7 });
});

test('a clean drawing is labelled the same either way', async () => {
  for (const name of ['compass', 'bee', 'sailboat']) { const png = await loadImage(name), { width: w, height: h, rgba } = png;
    const pm = premultiply(rgba, w, h), core = flatPixels(pm, w, h), cols = palette(pm, core, w, h);
    const A = label(pm, core, cols, w, h, 'thin'), B = label(pm, core, cols, w, h, true);
    assert.deepEqual(B.lab, A.lab, name); assert.deepEqual(B.sec, A.sec, name); assert.deepEqual(B.t, A.t, name); }
});

test('a picture with noise everywhere still gets its colors', () => {
  // too few flat pixels to give any color: the colors are read from every pixel instead
  const n = 64, rgba = new Uint8Array(n * n * 4); let s = 99; const rnd = () => (s = (s * 1103515245 + 12345) >>> 0, (s >>> 8) / 16777216);
  for (let i = 0; i < n * n; i++) { const v = (i % n < n / 2 ? 40 : 215) + (rnd() * 2 - 1) * 14; rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = Math.round(v); rgba[4 * i + 3] = 255; }
  const pm = premultiply(rgba, n, n), core = flatPixels(pm, n, n);
  for (let i = 0, k = 0; i < n * n; i++) core[i] = core[i] && k++ < 20 ? 1 : 0;      // leave at most 20 flat pixels
  assert.equal(palette(pm, core, n, n).length, 2);
});
