// Working files: an older choices-only file gives the old page's SVG; the new file (image inside) round-trips.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, traceImage, imagePath } from './helpers.mjs';
import { createModel, fitShape, svgOf, settings, applySettings, presetShapes, workingFile, readWorkingFile, toBase64, fromBase64, restack, pinsIn } from '../src/model.js';

async function fitted(choices) {
  const M = createModel(await traceImage('shapes'), 'shapes.png');
  if (choices) presetShapes(M, choices);
  for (const s of M.shapes) fitShape(s);
  if (choices) { applySettings(M, choices, true); for (const s of M.shapes) if (s.built && !s.scanned) fitShape(s); }
  return M;
}
test('an older choices-only working file gives the same SVG as the old page did', async () => {
  const M = await fitted(fixture('shapes.legacy-work.json'));
  assert.equal(svgOf(M), fixture('shapes.legacy-work.svg'));
});
test('legacy keys: points (absolute counts) and dropped (the old name for hidden)', async () => {
  const M = await fitted({ points: { 2: 6 }, dropped: [4] });
  assert.equal(M.shapes[1].k, 6); assert.equal(M.shapes[1].off, 6 - M.shapes[1].rec); assert.equal(M.shapes[3].hidden, true);
});
test('pins in an older file are left out (pins are gone), and counted so the page can say so', async () => {
  const plain = await fitted(null), M = await fitted({ pins: { 1: [10, 40], 3: [5] } });
  assert.equal(pinsIn({ pins: { 1: [10, 40], 3: [5] } }), 3); assert.equal(pinsIn({ lines: { 'o:1+': { pins: [4] }, 'c:2+': { offset: 1 } } }), 1); assert.equal(pinsIn({}), 0);
  assert.equal(svgOf(M), svgOf(plain)); assert.ok(M.shapes.every(s => s.pins.size === 0)); assert.equal(settings(M).pins, undefined);
});
test('save and reopen: the working file carries the image and every choice', async () => {
  const M = await fitted(null), s = M.shapes[3];
  s.off = 1; s.place(); s.cst = s.cst.map(() => true); s.build(); s.scanBest(); s.place(); M.shapes[1].hidden = true;
  M.palette.push({ hex: '#123456', op: 0.5 }); M.shapes[0].fill = M.palette[3]; restack(M, M.shapes[0], 1); M.X.crop = 'tight'; M.X.pad = 5;
  const bytes = new Uint8Array(fs.readFileSync(imagePath('shapes')));
  const file = JSON.parse(JSON.stringify(workingFile(M, { name: 'shapes.png', type: 'image/png', base64: toBase64(bytes) })));
  const w = readWorkingFile(file);
  assert.deepEqual(Array.from(w.image.bytes), Array.from(bytes));
  const M2 = await fitted(w.choices);
  assert.deepEqual(settings(M2), settings(M));
  assert.equal(svgOf(M2), svgOf(M));
});
test('base64 round trip', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 255, 1000]) { const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255); assert.deepEqual(Array.from(fromBase64(toBase64(b))), Array.from(b)); assert.equal(toBase64(b), Buffer.from(b).toString('base64')); }
});
