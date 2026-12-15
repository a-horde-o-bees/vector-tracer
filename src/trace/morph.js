// Morphology as OpenCV does it with its default border (pixels outside the image never win: erode
// treats them as +inf, dilate as -inf).

// max (dilate) or min (erode) over a (2r+1) x (2r+1) square, any typed array
export function rectFilter(src, w, h, rx, ry, isMax) {
  const tmp = new src.constructor(w * h), out = new src.constructor(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const a = x - rx < 0 ? 0 : x - rx, b = x + rx >= w ? w - 1 : x + rx; let v = src[o + a];
      if (isMax) { for (let q = a + 1; q <= b; q++) if (src[o + q] > v) v = src[o + q]; }
      else { for (let q = a + 1; q <= b; q++) if (src[o + q] < v) v = src[o + q]; }
      tmp[o + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const a = y - ry < 0 ? 0 : y - ry, b = y + ry >= h ? h - 1 : y + ry, o = y * w;
    out.set(tmp.subarray(a * w, a * w + w), o);
    for (let q = a + 1; q <= b; q++) {
      const r = q * w;
      if (isMax) { for (let x = 0; x < w; x++) if (tmp[r + x] > out[o + x]) out[o + x] = tmp[r + x]; }
      else { for (let x = 0; x < w; x++) if (tmp[r + x] < out[o + x]) out[o + x] = tmp[r + x]; }
    }
  }
  return out;
}
export const dilateRect = (src, w, h, r) => rectFilter(src, w, h, r, r, true);
export const erodeRect = (src, w, h, r) => rectFilter(src, w, h, r, r, false);

// 0/1 masks and the 5 x 5 ellipse (cv2.getStructuringElement(MORPH_ELLIPSE, (5, 5))): the three middle rows
// are full, rows -2 and +2 hold only the centre column
function row5(src, w, h, isMax) {   // 5-wide max / min along each row (outside the image never wins)
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const i = o + x, a = x >= 2 ? src[i - 2] : -1, b = x >= 1 ? src[i - 1] : -1, d = x + 1 < w ? src[i + 1] : -1, e = x + 2 < w ? src[i + 2] : -1, c = src[i];
      if (isMax) out[i] = (c | (a > 0) | (b > 0) | (d > 0) | (e > 0)) ? 1 : 0;
      else out[i] = (c && a !== 0 && b !== 0 && d !== 0 && e !== 0) ? 1 : 0;
    }
  }
  return out;
}
function ellipse5(src, w, h, isMax) {
  const full = row5(src, w, h, isMax), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    // rows outside the image are replaced by this row itself, which never changes a max or a min
    const f0 = (y >= 1 ? y - 1 : y) * w, f2 = (y + 1 < h ? y + 1 : y) * w, s0 = (y >= 2 ? y - 2 : y) * w, s2 = (y + 2 < h ? y + 2 : y) * w;
    if (isMax) for (let x = 0; x < w; x++) out[o + x] = full[o + x] | full[f0 + x] | full[f2 + x] | src[s0 + x] | src[s2 + x];
    else for (let x = 0; x < w; x++) out[o + x] = full[o + x] & full[f0 + x] & full[f2 + x] & src[s0 + x] & src[s2 + x];
  }
  return out;
}
// open then close with the 5 x 5 ellipse, on a 0/1 mask
export function* openClose5(m, w, h) {
  let a = ellipse5(m, w, h, false); yield;
  a = ellipse5(a, w, h, true); yield;
  a = ellipse5(a, w, h, true); yield;
  return ellipse5(a, w, h, false);
}
