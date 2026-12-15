// Shared loaders for the tests: test images, fixtures (made by reference/make_fixtures.py), tracing.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from '../src/png.js';
import { trace, runSync } from '../src/trace/trace.js';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const IMAGES = ['shapes', 'bee', 'cat'];
export const inflate = async z => new Uint8Array(zlib.inflateSync(z));
export const imagePath = name => path.join(ROOT, 'test', 'images', `${name}.png`);
export const loadImage = async name => decodePNG(new Uint8Array(fs.readFileSync(imagePath(name))), inflate);
export function fixture(file) {
  const p = path.join(ROOT, 'test', 'fixtures', file), b = fs.readFileSync(p);
  if (file.endsWith('.gz')) return JSON.parse(zlib.gunzipSync(b));
  return file.endsWith('.json') ? JSON.parse(b) : b.toString('utf8');
}
const traced = new Map();
export async function traceImage(name) {
  if (!traced.has(name)) { const png = await loadImage(name); traced.set(name, runSync(trace(png.rgba, png.width, png.height))); }
  return traced.get(name);
}
