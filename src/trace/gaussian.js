// Gaussian blur as OpenCV's cv2.GaussianBlur(src, (0, 0), sigma) computes it, border BORDER_REFLECT_101.
// 8-bit input: OpenCV's bit-exact fixed-point path (8 fraction bits per kernel). Float input: float32
// sums in the order of OpenCV's vector code (row pass, then column pass).
import { rint } from './resize.js';
const f32 = Math.fround;

// the kernel in double, as OpenCV's getGaussianKernelBitExact computes it (softdouble, so IEEE double here)
export function gaussianKernel(n, sigma) {
  const scale2X = -0.125 / (sigma * sigma), n2 = (n - 1) >> 1, values = [];
  let sum = 0;
  for (let i = 0, x = 1 - n; i < n2; i++, x += 2) { const t = Math.exp((x * x) * scale2X); values.push(t); sum += t; }
  sum *= 2; sum += 1;
  const mul1 = 1 / sum, out = new Float64Array(n);
  for (let i = 0; i < n2; i++) { const t = values[i] * mul1; out[i] = t; out[n - 1 - i] = t; }
  out[n2] = mul1;
  return out;
}
export const kernelSize = (sigma, u8) => (Math.round(sigma * (u8 ? 3 : 4) * 2 + 1) | 1);   // cvRound (sigma never lands on .5 here)

// kernel as 8-bit fixed point with error diffusion (getGaussianKernelFixedPoint_ED)
function fixedKernel(k) {
  const n = k.length, n2 = n >> 1, out = new Int32Array(n); let err = 0, sum = 0;
  for (let i = 0; i < n2; i++) { const adj = k[i] * 256 + err, v = rint(adj); err = adj - v; out[i] = out[n - 1 - i] = v; sum += v; }
  out[n2] = 256 - 2 * sum;
  return out;
}
const reflect101 = (i, n) => { if (n === 1) return 0; while (i < 0 || i >= n) { if (i < 0) i = -i; if (i >= n) i = 2 * n - 2 - i; } return i; };

// Where every input under the kernel is the same value v, the result is whatever the same arithmetic gives
// for v, wherever the window is; so such pixels are computed once per value and copied (results are
// unchanged, and most of a flat-color mask is such windows).
// trans[i] = 1 where a value differs from the one before it along the pass; a window is uniform when its
// transitions after the first sample sum to zero.
// Row by row, for each column: how many changes of value lie inside the column window y - r .. y + r
// (counted between consecutive rows). next(y) gives that count per column, or null where the window
// would leave the image (those rows are always computed in full).
function columnWindows(tmp, w, h, r) {
  const cnt = new Int32Array(w), ch = (y, x) => tmp[y * w + x] !== tmp[(y - 1) * w + x] ? 1 : 0;
  let at = -1;
  return { next(y) {
    if (y < r || y + r >= h) return null;
    if (at < 0) { for (let q = y - r + 1; q <= y + r; q++) for (let x = 0; x < w; x++) cnt[x] += ch(q, x); }
    else for (let x = 0; x < w; x++) cnt[x] += ch(y + r, x) - ch(y - r, x);
    at = y; return cnt;
  } };
}
function prefixRow(src, w, o, pre) { pre[0] = 0; for (let x = 1; x < w; x++) pre[x] = pre[x - 1] + (src[o + x] !== src[o + x - 1] ? 1 : 0); }

export function* gaussianU8(src, w, h, sigma) {
  const n = kernelSize(sigma, true), k = fixedKernel(gaussianKernel(n, sigma)), r = n >> 1;
  const tmp = new Int32Array(w * h), out = new Uint8Array(w * h), xi = new Int32Array(w + 2 * r), pre = new Int32Array(Math.max(w, h));
  for (let x = -r; x < w + r; x++) xi[x + r] = reflect101(x, w);
  for (let y = 0; y < h; y++) {
    const o = y * w; prefixRow(src, w, o, pre);
    for (let x = 0; x < w; x++) {
      if (x >= r && x + r < w && pre[x + r] === pre[x - r]) { tmp[o + x] = 256 * src[o + x]; continue; }   // kernel sums to 256
      let s = 0; for (let j = 0; j < n; j++) s += k[j] * src[o + xi[x + j]]; tmp[o + x] = s;
    }
    if ((y & 63) === 63) yield;
  }
  const yi = new Int32Array(h + 2 * r); for (let y = -r; y < h + r; y++) yi[y + r] = reflect101(y, h) * w;
  const win = columnWindows(tmp, w, h, r);
  for (let y = 0; y < h; y++) {
    const flat = win.next(y);
    for (let x = 0; x < w; x++) {
      let acc;
      if (flat && flat[x] === 0) acc = 256 * tmp[y * w + x];
      else { acc = 0; for (let j = 0; j < n; j++) acc += k[j] * tmp[yi[y + j] + x]; }
      const v = Math.floor((acc + 32768) / 65536); out[y * w + x] = v > 255 ? 255 : v;
    }
    if ((y & 63) === 63) yield;
  }
  return out;
}

// float32: row pass s = k0*S0, then s = fma(S_j, k_j, s); column pass (symmetric) s = S0*k0, then
// s = fma(S_j + S_-j, k_j, s). fma is emulated in double (exact product, one rounding to float32).
export function* gaussianF32(src, w, h, sigma) {
  const n = kernelSize(sigma, false), kd = gaussianKernel(n, sigma), k = Float32Array.from(kd), r = n >> 1;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), xi = new Int32Array(w + 2 * r), pre = new Int32Array(Math.max(w, h));
  for (let x = -r; x < w + r; x++) xi[x + r] = reflect101(x, w);
  const k0 = k[0], kc = k[r];
  let lastR = NaN, lastRq = 0, lastC = NaN, lastCq = 0;
  const rowOf = new Map(), rowFlat = v => { if (v === lastR) return lastRq; lastR = v; let q = rowOf.get(v); if (q === undefined) { q = f32(v * k0); for (let j = 1; j < n; j++) q = f32(v * k[j] + q); rowOf.set(v, q); } return (lastRq = q); };
  const colOf = new Map(), colFlat = v => { if (v === lastC) return lastCq; lastC = v; let q = colOf.get(v); if (q === undefined) { q = f32(v * kc); for (let j = 1; j <= r; j++) q = f32(f32(v + v) * k[r + j] + q); colOf.set(v, q); } return (lastCq = q); };
  for (let y = 0; y < h; y++) {
    const o = y * w; prefixRow(src, w, o, pre);
    for (let x = 0; x < w; x++) {
      if (x >= r && x + r < w && pre[x + r] === pre[x - r]) { tmp[o + x] = rowFlat(src[o + x]); continue; }
      let s = f32(src[o + xi[x]] * k0); for (let j = 1; j < n; j++) s = f32(src[o + xi[x + j]] * k[j] + s); tmp[o + x] = s;
    }
    if ((y & 31) === 31) yield;
  }
  const yi = new Int32Array(h + 2 * r); for (let y = -r; y < h + r; y++) yi[y + r] = reflect101(y, h) * w;
  const win = columnWindows(tmp, w, h, r);
  for (let y = 0; y < h; y++) {
    const flat = win.next(y), c = yi[y + r];
    for (let x = 0; x < w; x++) {
      if (flat && flat[x] === 0) { out[y * w + x] = colFlat(tmp[y * w + x]); continue; }
      let acc = f32(tmp[c + x] * kc);
      for (let j = 1; j <= r; j++) acc = f32(f32(tmp[yi[y + r + j] + x] + tmp[yi[y + r - j] + x]) * k[r + j] + acc);
      out[y * w + x] = acc;
    }
    if ((y & 31) === 31) yield;
  }
  return out;
}
