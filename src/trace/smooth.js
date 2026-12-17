// Smoothing that keeps borders (a bilateral filter): each pixel becomes the average of the pixels around it that are
// close to it in color, so shading and grain inside an area even out while a border between two different colors
// stays where it is and as sharp as it was. For photographs and scans; a clean drawing does not need it.
//   radius - how far around a pixel is looked at (px); the weight falls off with distance (sigma = radius / 2)
//   range  - how different a color may be and still count (the same units as the color tolerance: distance between
//            premultiplied RGBA colors); the weight falls off with color distance (sigma = range)
//   passes - how many times over; each pass flattens what the last one left
// Returns new RGBA bytes; the input is not changed.
export function smooth(rgba, w, h, { radius = 3, range = 20, passes = 2 } = {}) {
  const N = w * h, R = Math.max(1, Math.round(radius)), ss = 2 * (R / 2) * (R / 2), sr = 2 * range * range;
  let a = new Float32Array(N * 4), b = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { const al = rgba[4 * i + 3]; for (let c = 0; c < 3; c++) a[4 * i + c] = rgba[4 * i + c] * al / 255; a[4 * i + 3] = al; }
  const sw = new Float32Array((2 * R + 1) * (2 * R + 1));
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) sw[(dy + R) * (2 * R + 1) + dx + R] = Math.exp(-(dx * dx + dy * dy) / ss);
  const LUT = 1024, top = 9 * sr, rw = new Float32Array(LUT + 1); for (let k = 0; k <= LUT; k++) rw[k] = Math.exp(-(k / LUT) * top / sr);   // by squared color distance, to 3 sigma
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(y - R, 0), y1 = Math.min(y + R, h - 1);
      for (let x = 0; x < w; x++) {
        const i = 4 * (y * w + x), c0 = a[i], c1 = a[i + 1], c2 = a[i + 2], c3 = a[i + 3], x0 = Math.max(x - R, 0), x1 = Math.min(x + R, w - 1);
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, sum = 0;
        for (let yy = y0; yy <= y1; yy++) {
          let j = 4 * (yy * w + x0), k = (yy - y + R) * (2 * R + 1) + x0 - x + R;
          for (let xx = x0; xx <= x1; xx++, j += 4, k++) {
            const d0 = a[j] - c0, d1 = a[j + 1] - c1, d2 = a[j + 2] - c2, d3 = a[j + 3] - c3, d = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3;
            if (d >= top) continue;
            const wt = sw[k] * rw[(d / top * LUT) | 0];
            s0 += wt * a[j]; s1 += wt * a[j + 1]; s2 += wt * a[j + 2]; s3 += wt * a[j + 3]; sum += wt;
          }
        }
        b[i] = s0 / sum; b[i + 1] = s1 / sum; b[i + 2] = s2 / sum; b[i + 3] = s3 / sum;
      }
    }
    const t = a; a = b; b = t;
  }
  const out = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) { const al = a[4 * i + 3]; for (let c = 0; c < 3; c++) out[4 * i + c] = al > 0 ? Math.round(a[4 * i + c] * 255 / al) : 0; out[4 * i + 3] = Math.round(al); }
  return out;
}
