// Draw a test image from its source drawing: test/images/<name>.source.svg, placed by the map in <name>.source.json
// (rotate by deg, scale, then move the SVG origin to ox, oy) on a canvas of `size` pixels filled with `background`,
// saved as test/images/<name>.png. Every pixel an outline passes within is the mean of 16 x 16 samples of the exact
// drawing (svgtruth.mjs), so an edge pixel's colour says how much of it each shape covers to within half a percent:
// a perfect trace of the image would be the source. A browser's own drawing is not used because it is not that
// exact: Chromium puts curved edges up to 0.16 px inside the true curve, and a trace measured against the source
// would be charged for it.
//   node tools/measure/render.mjs rocket [gear ...]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readSVG, similarity, outlines, painter } from './svgtruth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), N = 16;

// The drawing as pixels, placed by `meta` (the file's own placing when none is given): { width, height, rgba }.
export function draw(name, meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.json`), 'utf8'))) {
  const [W, H] = meta.size;
  const { shapes } = readSVG(fs.readFileSync(path.join(ROOT, 'test/images', `${name}.source.svg`), 'utf8'));
  const X = similarity(meta.map), paint = painter(shapes, X, meta.background), edge = new Uint8Array(W * H);
  for (const sh of shapes) for (const o of outlines(sh, X, { step: 0.5 })) for (const q of o) {
    const x0 = Math.floor(q.x), y0 = Math.floor(q.y);
    for (let y = y0 - 1; y <= y0 + 1; y++) for (let x = x0 - 1; x <= x0 + 1; x++) if (x >= 0 && y >= 0 && x < W && y < H) edge[y * W + x] = 1;
  }
  const rgba = new Uint8ClampedArray(4 * W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c;
    if (edge[y * W + x]) { c = [0, 0, 0]; for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const q = paint([x + (a + 0.5) / N, y + (b + 0.5) / N]); for (let j = 0; j < 3; j++) c[j] += q[j] / N / N; } }
    else c = paint([x + 0.5, y + 0.5]);
    for (let j = 0; j < 3; j++) rgba[4 * (y * W + x) + j] = Math.round(c[j]);
    rgba[4 * (y * W + x) + 3] = 255;
  }
  return { width: W, height: H, rgba };
}

export function render(name, meta) {
  const { width: W, height: H, rgba } = draw(name, meta), rows = Buffer.alloc(H * (1 + 3 * W));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let j = 0; j < 3; j++) rows[y * (1 + 3 * W) + 1 + 3 * x + j] = rgba[4 * (y * W + x) + j];
  return png(W, H, rows);
}

// An 8-bit RGB PNG from its rows (each led by a filter byte of 0).
function png(W, H, rows) {
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of process.argv.slice(2)) { fs.writeFileSync(path.join(ROOT, 'test/images', `${name}.png`), render(name)); console.log(name); }
}
