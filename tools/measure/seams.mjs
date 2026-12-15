// Seam measurement (not part of `node --test`): export an image's SVG with every region shown and nothing joined,
// with the "close seams" option off and on, and list the pixels along shared boundaries and along the background,
// at 1x and 2x, for tools/measure/seams.py to compare renders against.
//   node tools/measure/seams.mjs bee /tmp/seams
import fs from 'node:fs';
import path from 'node:path';
import { loadImage } from '../../test/helpers.mjs';
import { runSync } from '../../src/trace/trace.js';
import { traceRegions, createRegionModel, compute, svgRegions } from '../../src/regionmodel.js';
import { fitShape } from '../../src/model.js';
import { UP } from '../../src/trace/planar.js';

const [name = 'bee', out = '/tmp/seams'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const png = await loadImage(name), R = runSync(traceRegions(png.rgba, png.width, png.height)), M = createRegionModel(R, `${name}.png`);
for (const f of compute(M)) fitShape(f);
for (const seams of [false, true]) { M.X.seams = seams; fs.writeFileSync(path.join(out, `${name}.${seams ? 'seams' : 'plain'}.svg`), svgRegions(M)); }
const info = { w: R.w, h: R.h, scales: {} }, bg = R.bgRegion;
for (const sc of [1, 2]) {
  const W = R.w * sc, H = R.h * sc, k = UP / sc, inner = [], outer = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const labs = new Set();
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) { const lx = (x * k + dx) + R.crop.x * UP, ly = (y * k + dy) + R.crop.y * UP; labs.add(R.L[ly * R.LW + lx]); }
    if (labs.size < 2) continue;
    const ls = [...labs];
    if (labs.has(bg)) { if (ls.length === 2) outer.push(y * W + x); } else if (ls.length === 2) inner.push([y * W + x, ...ls.map(l => R.regions[l].color)]);
  }
  info.scales[sc] = { inner, outer };
}
info.palette = R.palette; info.background = R.background;
fs.writeFileSync(path.join(out, `${name}.boundary.json`), JSON.stringify(info));
console.log(`wrote ${out}/${name}.plain.svg, ${name}.seams.svg, ${name}.boundary.json`);
