// Op-art test drawings: stripes and rings that bend, twist and narrow, made here so each has its source drawing
// beside it (test/images/<name>.source.svg and .source.json, then <name>.png by tools/measure/render.mjs) and a
// trace of it can be scored exactly (tools/measure/truth.mjs). They try what the icons do not: many long curves
// side by side, stripes that narrow toward a point until they are under a pixel wide (the pinch points), rings
// laid over rings and over stripes, and the same edges in many colors.
//   node tools/make_opart.mjs            (all of them)
//   node tools/make_opart.mjs spiral ...
// Every drawing is in a 36 x 36 unit box, drawn at 10 px a unit with a 20 px margin on a white 400 px square, as
// the Twemoji drawings are. Curves are written as cubic pieces through points of the curve with its own
// directions there (Hermite), so the SVG is smooth wherever the curve is; the SVG is the truth, whatever it draws.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAU = 2 * Math.PI, f = v => +v.toFixed(3);

// A curve P(t), t in [t0, t1], as cubic pieces (n of them): "C" commands from P(t0), which the caller has reached.
function cubics(P, t0, t1, n) {
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1);   // (read within the curve's own range: some are not defined past it)
  const d = (t, h = 1e-5) => { const u = Math.max(lo, t - h), v = Math.min(hi, t + h), a = P(u), b = P(v); return [(b[0] - a[0]) / (v - u), (b[1] - a[1]) / (v - u)]; };
  let s = '';
  for (let k = 0; k < n; k++) {
    const a = t0 + (t1 - t0) * k / n, b = t0 + (t1 - t0) * (k + 1) / n, dt = (b - a) / 3, pa = P(a), pb = P(b), da = d(a), db = d(b);
    s += `C${f(pa[0] + da[0] * dt)} ${f(pa[1] + da[1] * dt)} ${f(pb[0] - db[0] * dt)} ${f(pb[1] - db[1] * dt)} ${f(pb[0])} ${f(pb[1])}`;
  }
  return s;
}
const M = p => `M${f(p[0])} ${f(p[1])}`, L = p => `L${f(p[0])} ${f(p[1])}`;
const pathEl = (fill, d) => `<path fill="${fill}" d="${d}"/>`;
// a closed curve P(t), t in [0, 1)
const loop = (P, n) => M(P(0)) + cubics(P, 0, 1, n) + 'Z';
// the band between two curves A and B (each over [0, 1]): along A, across to B's far end, back along B
const band = (A, B, n, across = null) => M(A(0)) + cubics(A, 0, 1, n) + (across ? across(A(1), B(1)) : L(B(1))) + cubics(t => B(1 - t), 0, 1, n) + 'Z';
// an arc of the circle (c, r) from angle a to angle b, as cubic pieces
const arc = (c, r, a, b) => cubics(t => [c[0] + r * Math.cos(a + (b - a) * t), c[1] + r * Math.sin(a + (b - a) * t)], 0, 1, Math.max(1, Math.ceil(Math.abs(b - a) / (Math.PI / 4))));

const C = [18, 18];
const DESIGNS = {
  // Black spokes that twist into the centre of a disc, where all of them meet in a point (the pinch), on a ring of
  // wider spokes twisting the other way; the disc is laid over the ring's inner ends.
  spiral: {
    what: 'twisted spokes meeting in a point (stripes under a pixel wide near it), a disc laid over a ring of spokes',
    shapes() {
      const out = [], R = 11, R2 = 17, N = 36, K = 24, polar = (r, a) => [C[0] + r * Math.cos(a), C[1] + r * Math.sin(a)];
      const outer = (j, r) => TAU * j / K - 1.1 * (r - R) / (R2 - R);           // angle of the ring's j-th edge at radius r
      for (let j = 0; j < K; j += 2) {
        const A = t => polar(R - 1 + (R2 - R + 1) * t, outer(j, R - 1 + (R2 - R + 1) * t)), B = t => polar(R - 1 + (R2 - R + 1) * t, outer(j + 1, R - 1 + (R2 - R + 1) * t));
        const a1 = outer(j, R2), b1 = outer(j + 1, R2), a0 = outer(j, R - 1), b0 = outer(j + 1, R - 1);
        out.push(pathEl('#111', M(A(0)) + cubics(A, 0, 1, 8) + arc(C, R2, a1, b1) + cubics(t => B(1 - t), 0, 1, 8) + arc(C, R - 1, b0, a0) + 'Z'));
      }
      out.push(`<circle fill="#fff" cx="${C[0]}" cy="${C[1]}" r="${R}"/>`);
      const inner = (i, r) => TAU * i / N + 2.2 * Math.pow(r / R, 0.8);        // the disc's i-th edge: it turns more near the rim
      for (let i = 0; i < N; i += 2) {
        const A = t => polar(R * t, inner(i, R * t)), B = t => polar(R * t, inner(i + 1, R * t));
        out.push(pathEl('#111', M(C) + cubics(A, 0, 1, 10) + arc(C, R, inner(i, R), inner(i + 1, R)) + cubics(t => B(1 - t), 0, 1, 10) + 'Z'));
      }
      return out;
    },
  },
  // Complete rings, one inside the next, all pressed toward one side: there each band is about a pixel wide (at
  // 1x; under one at 0.75x) but none ever breaks, so the bands can still be seen there as fine stripes. Each band is
  // a shape with a hole; its two edges cannot cross, nor can any ring's edge cross the next one's.
  rings: {
    what: 'complete rings one inside the next, pressed toward one side until each band is about a pixel wide there',
    shapes() {
      const out = [], n = 16, gap = 0.11;
      for (let k = 0; k < n; k++) {
        const r = 16.5 - 0.95 * k, c = [2.5 + gap * k + r, 18 + 0.04 * k];   // its left side gap * k right of the outer ring's
        out.push(`<circle fill="${k % 2 ? '#fff' : '#111'}" cx="${f(c[0])}" cy="${f(c[1])}" r="${f(r)}"/>`);
      }
      return out;
    },
  },
  // One black arm coiled seven times round, pressed toward one side as the rings are: the same bands, the same
  // squeeze, but two regions in all (the arm and the white running between its turns, out to the ground) where the
  // rings have sixteen. Across the squeeze nothing tells the two apart; only following each band all the way round
  // does. Edge k (k = 0, 1, 2, ... inward along any line out from the middle) is where ring k's would be, so on the
  // left every band is about a pixel wide, as there.
  coil: {
    what: 'one arm coiled seven times round, pressed toward one side until each band is about a pixel wide there',
    shapes() {
      const gap = 0.11, T = 7 * TAU;
      // the arm's outer edge at angle a (k = a / pi) and its inner edge (k one more)
      const E = d => a => { const k = a / Math.PI + d, r = 16.5 - 0.95 * k; return [2.5 + gap * k + r + r * Math.cos(a), 18 + 0.04 * k + r * Math.sin(a)]; };
      return [pathEl('#111', band(t => E(0)(T * t), t => E(1)(T * t), 56))];
    },
  },
  // Rounded squares one inside the next, black and white in turn, each a tenth smaller than the one outside it and
  // turned until its narrowest gap to it is a set width: 3.5 px between the outer two, falling steadily to 0.12 px
  // between the inner two. Every band is whole (a shape with a hole) and narrows gradually to its pinch and widens
  // again, so one picture shows how fine a pinch can be and still be read, and what the tracer does past that.
  twist: {
    what: 'rounded squares one inside the next, each turned until its gap to the next pinches, from 3.5 px outside to 0.12 px inside',
    shapes() {
      const N = 20, r = 0.9, M = 1440, rho = (a, p) => a / Math.pow(Math.cos(p) ** 4 + Math.sin(p) ** 4, 1 / 4);
      const pts = (a, th) => Array.from({ length: M }, (_, i) => { const p = TAU * i / M, q = rho(a, p - th); return [q * Math.cos(p), q * Math.sin(p)]; });
      const gap = (a1, t1, a2, t2) => { const A = pts(a1, t1), B = pts(a2, t2); let m = Infinity;
        for (let i = 0; i < M; i++) for (let d = -60; d <= 60; d++) { const j = (i + d + M) % M; m = Math.min(m, Math.hypot(A[j][0] - B[i][0], A[j][1] - B[i][1])); } return m; };
      const a = k => 17 * Math.pow(r, k), th = [0];
      for (let k = 0; k + 1 < N; k++) {
        const want = 0.35 * Math.pow(0.012 / 0.35, k / (N - 2));   // units (10 px)
        let lo = 0, hi = Math.PI / 4; for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (gap(a(k), th[k], a(k + 1), th[k] + mid) > want) lo = mid; else hi = mid; }
        th.push(th[k] + (lo + hi) / 2);
      }
      return th.map((t, k) => pathEl(k % 2 ? '#fff' : '#111', loop(u => { const p = TAU * u, q = rho(a(k), p - t); return [C[0] + q * Math.cos(p), C[1] + q * Math.sin(p)]; }, 24)));
    },
  },
  // Wavy level stripes, and on them three sets of wobbly rings laid one inside the next, the sets overlapping.
  blobs: {
    what: 'nested wobbly rings laid over each other and over wavy stripes',
    shapes() {
      const out = [], n = 26, y0 = i => 1 + 34 * i / n;
      const Y = (i, x) => y0(i) + 1.4 * Math.sin(TAU * x / 30 + y0(i) / 6);
      for (let i = 0; i < n; i += 2) out.push(pathEl('#111', band(t => [1 + 34 * t, Y(i, 1 + 34 * t)], t => [1 + 34 * t, Y(i + 1, 1 + 34 * t)], 10, (p, q) => L(q))));
      const sets = [[[11, 12], 8, 0.3], [[25, 11], 6.5, 1.7], [[20, 25], 9, 3.1]];
      for (const [c, R, ph] of sets) {
        const m = 6;
        for (let k = 0; k < m; k++) {
          const r = R * (1 - k / m), a = 0.14 * (1 - k / m), P = u => { const t = TAU * u, q = r * (1 + a * Math.sin(3 * t + ph + 0.4 * k) + 0.05 * Math.sin(5 * t - ph)); return [c[0] + q * Math.cos(t), c[1] + q * Math.sin(t)]; };
          out.push(pathEl(k % 2 ? '#fff' : '#111', loop(P, 12)));
        }
      }
      return out;
    },
  },
  // A dark ground and upright stripes in seven colors, pushed sideways by a wave that is strongest in the middle:
  // they bend together, bunching up and spreading out.
  colorwaves: {
    what: 'long stripes in seven colors on a dark ground that bend together, bunching up and spreading out',
    shapes() {
      const out = ['<rect fill="#1f2229" x="1" y="1" width="34" height="34"/>'], n = 28, x0 = i => 1 + 34 * i / n, cols = ['#f9c000', '#4aa3df', '#1fae6a', '#f2545b', '#a28cf5', '#f98e2b', '#ece4da'];
      const X = (i, y) => { const b = x0(i); return b + 2 * Math.sin(TAU * y / 18 - b / 7) * Math.exp(-(((b - 18) / 9) ** 2)); };
      for (let i = 1; i < n; i += 2) out.push(pathEl(cols[(i >> 1) % cols.length], band(t => [X(i, 1 + 34 * t), 1 + 34 * t], t => [X(i + 1, 1 + 34 * t), 1 + 34 * t], 12)));
      return out;
    },
  },
  // Rings in color laid one over the next, each a color and black in turn, sinking downward.
  colortunnel: {
    what: 'rings in many colors laid over each other, each pair of colors meeting along a band',
    shapes() {
      const out = [], n = 22, cols = ['#e8321e', '#f7b500', '#23b07d', '#2f8fbf', '#9a58b5', '#d9b382', '#9fb9d6'];
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1), rx = 17 * (1 - t) + 2.5 * t, ry = 9 * (1 - t) + 1.2 * t, cx = 18, cy = 15 + 9 * Math.pow(t, 1.3);
        out.push(pathEl(k % 2 ? '#111' : cols[(k >> 1) % cols.length], loop(u => [cx + rx * Math.cos(TAU * u), cy + ry * Math.sin(TAU * u)], 8)));
      }
      return out;
    },
  },
};

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(DESIGNS);
for (const name of names) {
  const D = DESIGNS[name]; if (!D) throw new Error(`no design ${name}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36">${D.shapes().join('')}</svg>\n`;
  fs.writeFileSync(path.join(ROOT, 'test/images', `${name}.source.svg`), svg);
  fs.writeFileSync(path.join(ROOT, 'test/images', `${name}.source.json`), JSON.stringify({
    about: `${name}.png is ${name}.source.svg (made by tools/make_opart.mjs: ${D.what}) drawn at 10 px a unit with a 20 px margin on a white 400 px square (tools/measure/render.mjs).`,
    size: [400, 400], map: { deg: 0, scale: 10, ox: 20, oy: 20 }, background: [255, 255, 255],
  }, null, 2).replace(/\[\n\s+(\d+),\n\s+(\d+)\n\s+\]/, '[$1, $2]').replace(/\[\n\s+255,\n\s+255,\n\s+255\n\s+\]/, '[255, 255, 255]').replace(/"map": \{\n\s+"deg": 0,\n\s+"scale": 10,\n\s+"ox": 20,\n\s+"oy": 20\n\s+\}/, '"map": { "deg": 0, "scale": 10, "ox": 20, "oy": 20 }') + '\n');
  execFileSync(process.execPath, [path.join(ROOT, 'tools/measure/render.mjs'), name], { stdio: 'inherit' });
}
