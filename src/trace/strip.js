// A strip too thin for the map: two edges a pixel or two apart, with no flat pixel between them, so the map drew
// one line where there are two (or none). The edges are still in the pixels. Each pixel near the strip is a mix of
// three known colors: the one on the left (L), the strip's own (Z) and the one on the right (R), and how much of
// each it holds is read from its color. Walking across the strip, the amount of L met before it and of R after it
// say where its two edges are, and the amount of Z how wide it is: a pixel a quarter covered by the strip holds a
// quarter of its color wherever in the pixel the strip lies, so the sums are right though no one pixel is.
// Nothing is drawn and compared: this is the same reading of a blended pixel that places every other edge, with
// three colors where the map reads two.

// How much of colors cL, cZ, cR (premultiplied RGBA) a pixel of color c holds: [l, z, r], none negative, summing
// to 1, and `off`, how far c is from that mix (0..255 a channel, as a distance).
export function unmix(c, cL, cZ, cR) {
  const a = [0, 1, 2, 3].map(i => cL[i] - cR[i]), b = [0, 1, 2, 3].map(i => cZ[i] - cR[i]), d = [0, 1, 2, 3].map(i => c[i] - cR[i]);
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];
  const aa = dot(a, a), bb = dot(b, b), ab = dot(a, b), ad = dot(a, d), bd = dot(b, d), det = aa * bb - ab * ab;
  const one = (p, pp, pd) => Math.max(0, Math.min(1, pp > 1e-9 ? pd / pp : 0));
  let l, z;
  if (det > 1e-6 * aa * bb) { l = (ad * bb - bd * ab) / det; z = (bd * aa - ad * ab) / det; } else { l = one(a, aa, ad); z = 0; }
  if (l < 0) { l = 0; z = one(b, bb, bd); } else if (z < 0) { z = 0; l = one(a, aa, ad); }
  if (l + z > 1) {   // on the L-Z side: no R
    const e = [0, 1, 2, 3].map(i => cL[i] - cZ[i]), f = [0, 1, 2, 3].map(i => c[i] - cZ[i]); l = one(e, dot(e, e), dot(e, f)); z = 1 - l;
  }
  const r = 1 - l - z, m = [0, 1, 2, 3].map(i => c[i] - l * cL[i] - z * cZ[i] - r * cR[i]);
  return { l, z, r, off: Math.sqrt(dot(m, m)) };
}

export const HALF = 4;     // px either side of the line that are walked across
const STEP = 0.25;

// line: [[x, y], ...] running along the strip (the one line the map drew for it), L on its left. img: { rgba, W,
// H, x0, y0 } (the image, and the crop the line's coordinates are in). Returns, for each point of the line, { b:
// [x, y] (the edge between L and the strip), a: [x, y] (between the strip and R), w (the strip's width there), off
// (the worst a pixel walked across was from any mix of the three colors) }.
export function stripEdges(line, cL, cZ, cR, img) {
  const { rgba, W, H, x0, y0 } = img, memo = new Map();
  const frac = (px, py) => {   // the pixel at px, py (image px)
    px = Math.max(0, Math.min(W - 1, px)); py = Math.max(0, Math.min(H - 1, py));
    const k = py * W + px; let f = memo.get(k);
    if (!f) { const q = 4 * k, al = rgba[q + 3]; f = unmix([rgba[q] * al / 255, rgba[q + 1] * al / 255, rgba[q + 2] * al / 255, al], cL, cZ, cR); memo.set(k, f); }
    return f;
  };
  const at = (x, y) => {   // between pixel centres
    const fx = x + x0 - 0.5, fy = y + y0 - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
    const p = frac(ix, iy), q = frac(ix + 1, iy), r = frac(ix, iy + 1), s = frac(ix + 1, iy + 1), mix = k => (p[k] * (1 - u) + q[k] * u) * (1 - v) + (r[k] * (1 - u) + s[k] * u) * v;
    return { l: mix('l'), z: mix('z'), r: mix('r'), off: Math.max(p.off, q.off, r.off, s.off) };
  };
  const n = line.length, out = [];
  for (let i = 0; i < n; i++) {
    // the direction of the line here, over 2 px either way
    let j0 = i, j1 = i; while (j0 > 0 && Math.hypot(line[j0][0] - line[i][0], line[j0][1] - line[i][1]) < 2) j0--; while (j1 < n - 1 && Math.hypot(line[j1][0] - line[i][0], line[j1][1] - line[i][1]) < 2) j1++;
    const tx = line[j1][0] - line[j0][0], ty = line[j1][1] - line[j0][1], tl = Math.hypot(tx, ty) || 1, nx = ty / tl, ny = -tx / tl;   // (nx, ny): to the left
    let sl = 0, sz = 0, sr = 0, off = 0;
    for (let t = -HALF + STEP / 2; t < HALF; t += STEP) { const f = at(line[i][0] - nx * t, line[i][1] - ny * t); sl += f.l * STEP; sz += f.z * STEP; sr += f.r * STEP; if ((f.z > 0.05 || (f.l > 0.05 && f.r > 0.05)) && f.off > off) off = f.off; }
    // walking from the left (t = -HALF) to the right: L, then the strip, then R
    const tb = -HALF + sl, ta = HALF - sr;
    out.push({ b: [line[i][0] - nx * tb, line[i][1] - ny * tb], a: [line[i][0] - nx * ta, line[i][1] - ny * ta], w: sz, off });
  }
  return out;
}
