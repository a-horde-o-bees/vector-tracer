// Bicubic upscaling by an integer factor, as OpenCV's cv2.resize(..., INTER_CUBIC) computes it.
// Float input: coefficients and sums in float32; horizontal pass summed in order, vertical pass as two fused
// multiply-adds added together (as the build of OpenCV 5 used for the reference does it: bit-exact on
// integer-valued input such as an alpha channel, within one float32 rounding otherwise). 8-bit input:
// OpenCV's fixed-point path (11-bit coefficients), bit-exact.
const f32 = Math.fround;

// OpenCV's interpolateCubic (A = -0.75), in float32
function cubicCoeffs(x) {
  const A = f32(-0.75), x1 = f32(x + 1), omx = f32(1 - x);
  const c0 = f32(f32(f32(f32(f32(f32(A * x1) - f32(5 * A)) * x1) + f32(8 * A)) * x1) - f32(4 * A));
  const c1 = f32(f32(f32(f32(f32(f32(A + 2) * x) - f32(A + 3)) * x) * x) + 1);
  const c2 = f32(f32(f32(f32(f32(f32(A + 2) * omx) - f32(A + 3)) * omx) * omx) + 1);
  const c3 = f32(f32(f32(1 - c0) - c1) - c2);
  return [c0, c1, c2, c3];
}

// per destination index: source start index (sx - 1) and the four coefficients
function axis(dn, sn, f) {
  const scale = 1 / f, ofs = new Int32Array(dn), co = new Float32Array(dn * 4);
  for (let d = 0; d < dn; d++) {
    let fx = f32((d + 0.5) * scale - 0.5); const sx = Math.floor(fx); fx = f32(fx - sx);
    ofs[d] = sx; co.set(cubicCoeffs(fx), d * 4);
  }
  return { ofs, co };
}
const clampI = (v, n) => v < 0 ? 0 : v >= n ? n - 1 : v;

export function resizeCubicF32(src, w, h, f) {
  const W = w * f, H = h * f, out = new Float32Array(W * H);
  const ax = axis(W, w, f), ay = axis(H, h, f);
  // horizontal pass, one row buffer per source row
  const rows = new Array(h);
  for (let y = 0; y < h; y++) {
    const r = new Float32Array(W), o = y * w;
    for (let d = 0; d < W; d++) {
      const sx = ax.ofs[d], c = d * 4;
      const s0 = src[o + clampI(sx - 1, w)], s1 = src[o + clampI(sx, w)], s2 = src[o + clampI(sx + 1, w)], s3 = src[o + clampI(sx + 2, w)];
      r[d] = f32(f32(f32(f32(s0 * ax.co[c]) + f32(s1 * ax.co[c + 1])) + f32(s2 * ax.co[c + 2])) + f32(s3 * ax.co[c + 3]));
    }
    rows[y] = r;
  }
  for (let dy = 0; dy < H; dy++) {
    const sy = ay.ofs[dy], c = dy * 4, b0 = ay.co[c], b1 = ay.co[c + 1], b2 = ay.co[c + 2], b3 = ay.co[c + 3];
    const S0 = rows[clampI(sy - 1, h)], S1 = rows[clampI(sy, h)], S2 = rows[clampI(sy + 1, h)], S3 = rows[clampI(sy + 2, h)], o = dy * W;
    // fma(s, b, c) = one rounding of the exact s * b + c: the product of two float32 values is exact in double
    for (let x = 0; x < W; x++) out[o + x] = f32(f32(S0[x] * b0 + f32(S1[x] * b1)) + f32(S2[x] * b2 + f32(S3[x] * b3)));
  }
  return out;
}
const COEF_SCALE = 2048;
export function resizeCubicU8(src, w, h, f) {
  const W = w * f, H = h * f, out = new Uint8Array(W * H);
  const ax = axis(W, w, f), ay = axis(H, h, f);
  const ia = new Int32Array(W * 4), ib = new Int32Array(H * 4);
  for (let i = 0; i < W * 4; i++) ia[i] = rint(ax.co[i] * COEF_SCALE);
  for (let i = 0; i < H * 4; i++) ib[i] = rint(ay.co[i] * COEF_SCALE);
  const rows = new Array(h);
  for (let y = 0; y < h; y++) {
    const r = new Int32Array(W), o = y * w;
    for (let d = 0; d < W; d++) {
      const sx = ax.ofs[d], c = d * 4;
      r[d] = src[o + clampI(sx - 1, w)] * ia[c] + src[o + clampI(sx, w)] * ia[c + 1] + src[o + clampI(sx + 1, w)] * ia[c + 2] + src[o + clampI(sx + 2, w)] * ia[c + 3];
    }
    rows[y] = r;
  }
  for (let dy = 0; dy < H; dy++) {
    const sy = ay.ofs[dy], c = dy * 4, b0 = ib[c], b1 = ib[c + 1], b2 = ib[c + 2], b3 = ib[c + 3];
    const S0 = rows[clampI(sy - 1, h)], S1 = rows[clampI(sy, h)], S2 = rows[clampI(sy + 1, h)], S3 = rows[clampI(sy + 2, h)], o = dy * W;
    for (let x = 0; x < W; x++) {
      const v = (S0[x] * b0 + S1[x] * b1 + S2[x] * b2 + S3[x] * b3 + (1 << 21)) / (1 << 22);
      const q = Math.floor(v); out[o + x] = q < 0 ? 0 : q > 255 ? 255 : q;
    }
  }
  return out;
}
// round half to even, as cvRound / lrint
export function rint(v) { const r = Math.round(v); return (r - v === 0.5 && r % 2 !== 0) ? r - 1 : r; }
