// Edges placed from the pixels' blend, finer than the map. The map draws its edges on a grid of 1 / UP px
// (planar.js), so a dot may stand up to half a step off the edge it marks, and along an edge that runs with the
// pixel grid it stands off by the same amount dot after dot: nothing downstream can average that away. At a corner
// that turns a little (the owl's wings meet its body at 25 degrees) such a run beside the corner reads as a
// rounding of 13 px, and the corner as a curve.
//
// Each pixel beside an edge between two regions is a mix of their two colors, and how much of the one it holds is
// read from its color. Summed across the edge over a short window, the amount met says where the edge lies: a pixel
// a quarter covered holds a quarter of the color wherever in the pixel the edge crosses it, so the sum is right
// though no one pixel is (as strip.js and tips.js read strips and tips). Nothing is drawn and compared.
//
// A dot is moved only where the window holds nothing but the two colors and the edge lies inside it (the window is
// all of one color at one end and all of the other at the far end); elsewhere (near a meeting point, a thin strip,
// a third color in the blend) it keeps its place on the map.
//
// On the test drawings the map's dots lie 0.08 px from the source's edges on average (0.2 at worst, bar meeting
// points) and the placed ones 0.013 (0.04). The window is a pixel long, so at a corner it reads the mean of the two
// sides over half a pixel either way and cuts the corner by a quarter pixel times tan(turn / 2): 0.06 px at the
// owl's 25 degrees, against the map's 0.29 there. Its sizes are all a pixel or two: the least a blend can be read
// over.
import { UP } from './planar.js';

export const ACROSS = 1.5;        // read this far (px) either side of the dot, across the edge
export const ALONG = 0.5;         // ... over this far either way along it
export const OFF_MAX = 12;        // no pixel read is further than this from a mix of the two colors
export const FLAT = 0.05;         // the window's ends hold no more (or no less) of a color than this
const G = 0.125;                  // the window is read on this grid (px)
const SPAN = 4;                   // an edge's way at a dot: from the dots this many either side

// edges: [{ pts (Float64Array x y, crop px), left, right }]; colors(region): premultiplied RGBA; img: { rgba, w, h,
// x0, y0 }. Moves each edge's dots in place (not its two ends, which are meeting points).
export function placeEdges(edges, colors, img) {
  const { rgba, w: IW, h: IH, x0, y0 } = img, most = 2 / UP;
  for (const e of edges) {
    if (e.left < 0 || e.right < 0) continue;
    const cA = colors(e.left), cB = colors(e.right); if (!cA || !cB) continue;
    const d = [0, 1, 2, 3].map(i => cA[i] - cB[i]), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] + d[3] * d[3]; if (dd < 1) continue;
    const memo = new Map();
    const frac = (px, py) => {   // how much of cA the pixel holds, and how far it is from any mix of the two
      if (px < 0 || py < 0 || px >= IW || py >= IH) return null;
      const k = py * IW + px; let f = memo.get(k);
      if (!f) { const q = 4 * k, al = rgba[q + 3], c = [rgba[q] * al / 255, rgba[q + 1] * al / 255, rgba[q + 2] * al / 255, al], v = [0, 1, 2, 3].map(i => c[i] - cB[i]);
        const t = Math.max(0, Math.min(1, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2] + v[3] * d[3]) / dd));
        f = [t, Math.hypot(v[0] - t * d[0], v[1] - t * d[1], v[2] - t * d[2], v[3] - t * d[3])]; memo.set(k, f); }
      return f; };
    const at = (x, y) => {   // between pixel centres; null where a pixel is off the mix or off the image
      const fx = x + x0 - 0.5, fy = y + y0 - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
      const p = frac(ix, iy), q = frac(ix + 1, iy), r = frac(ix, iy + 1), g = frac(ix + 1, iy + 1);
      if (!p || !q || !r || !g || p[1] > OFF_MAX || q[1] > OFF_MAX || r[1] > OFF_MAX || g[1] > OFF_MAX) return null;
      return (p[0] * (1 - u) + q[0] * u) * (1 - v) + (r[0] * (1 - u) + g[0] * u) * v; };
    const P = e.pts, m = P.length / 2, out = Float64Array.from(P), nU = Math.round(2 * ALONG / G), nT = Math.round(2 * ACROSS / G);
    for (let i = 1; i < m - 1; i++) {
      const a = Math.max(0, i - SPAN), b = Math.min(m - 1, i + SPAN), tx = P[2 * b] - P[2 * a], ty = P[2 * b + 1] - P[2 * a + 1], tl = Math.hypot(tx, ty); if (tl < 1e-9) continue;
      const ux = tx / tl, uy = ty / tl, nx = -uy, ny = ux, X = P[2 * i], Y = P[2 * i + 1];
      let sum = 0, lo = 0, hi = 0, ok = true;
      for (let j = 0; j < nU && ok; j++) { const s = -ALONG + (j + 0.5) * G;
        for (let k = 0; k < nT; k++) { const t = -ACROSS + (k + 0.5) * G, f = at(X + ux * s + nx * t, Y + uy * s + ny * t); if (f === null) { ok = false; break; }
          sum += f * G; if (k === 0) lo += f; if (k === nT - 1) hi += f; } }
      if (!ok) continue;
      lo /= nU; hi /= nU; sum /= nU;
      // cA met first (on the -n side) or last
      let off; if (lo >= 1 - FLAT && hi <= FLAT) off = sum - ACROSS; else if (lo <= FLAT && hi >= 1 - FLAT) off = ACROSS - sum; else continue;
      if (Math.abs(off) > most) continue;
      out[2 * i] = X + nx * off; out[2 * i + 1] = Y + ny * off;
    }
    e.pts = out;
  }
}
