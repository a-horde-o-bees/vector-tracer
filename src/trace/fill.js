// Polygon fill and point-in-polygon as OpenCV's fillPoly (LINE_8, integer vertices) and
// pointPolygonTest (float32 contour, no distance) compute them.
const XY_SHIFT = 16, XY_ONE = 1 << XY_SHIFT;
// a span starts at the left edge rounded up (rounding to nearest gives the same pixels here, since the
// outline itself is also drawn; both were checked against OpenCV)
const FILL_DELTA = XY_ONE - 1;

// 8-connected Bresenham line, left to right (OpenCV's LineIterator)
function line(img, w, h, x1, y1, x2, y2, v) {
  if (x1 > x2) { [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1]; }
  let dx = x2 - x1, dy = y2 - y1, sy = 1;
  if (dy < 0) { dy = -dy; sy = -1; }
  const steep = dy > dx;
  const major = steep ? dy : dx, minor = steep ? dx : dy;
  let err = major - (minor + minor), x = x1, y = y1;
  for (let i = 0; i <= major; i++) {
    if (x >= 0 && x < w && y >= 0 && y < h) img[y * w + x] = v;
    const plus = err < 0;
    err += -(minor + minor) + (plus ? major + major : 0);
    if (steep) { y += sy; if (plus) x += 1; } else { x += 1; if (plus) y += sy; }
  }
}

// pts: Int32Array x,y interleaved (one closed polygon)
export function fillPoly(img, w, h, pts, v) {
  const n = pts.length / 2, edges = [];
  let px = pts[2 * n - 2], py = pts[2 * n - 1];
  for (let i = 0; i < n; i++) {
    const x = pts[2 * i], y = pts[2 * i + 1];
    line(img, w, h, px, py, x, y, v);
    if (py !== y) {
      const X0 = px * XY_ONE, X1 = x * XY_ONE, dx = Math.trunc((X1 - X0) / (y - py));
      if (py < y) edges.push({ y0: py, y1: y, x: X0, dx }); else edges.push({ y0: y, y1: py, x: X1, dx });
    }
    px = x; py = y;
  }
  if (edges.length < 2) return;
  edges.sort((a, b) => a.y0 - b.y0 || a.x - b.x || a.dx - b.dx);
  let yMax = -Infinity; for (const e of edges) yMax = Math.max(yMax, e.y1); yMax = Math.min(yMax, h);
  let active = [], ei = 0;
  for (let y = edges[0].y0; y < yMax; y++) {
    active = active.filter(e => e.y1 !== y);
    while (ei < edges.length && edges[ei].y0 === y) active.push(edges[ei++]);
    active.sort((a, b) => a.x - b.x);
    for (let k = 0; k + 1 < active.length; k += 2) {
      const L = active[k], R = active[k + 1];
      if (y >= 0) {
        let x1 = Math.floor((L.x + FILL_DELTA) / XY_ONE), x2 = Math.floor(R.x / XY_ONE);
        if (x1 < w && x2 >= 0) { if (x1 < 0) x1 = 0; if (x2 >= w) x2 = w - 1; for (let x = x1; x <= x2; x++) img[y * w + x] = v; }
      }
    }
    for (const e of active) e.x += e.dx;
  }
}

// > 0 inside, < 0 outside, 0 on an edge
export function pointPolygonTest(xs, ys, x, y) {
  const f32 = Math.fround, n = xs.length, px = f32(x), py = f32(y);
  let counter = 0, vx = f32(xs[n - 1]), vy = f32(ys[n - 1]);
  for (let i = 0; i < n; i++) {
    const v0x = vx, v0y = vy; vx = f32(xs[i]); vy = f32(ys[i]);
    if ((v0y <= py && vy <= py) || (v0y > py && vy > py) || (v0x < px && vx < px)) {
      if (py === vy && (px === vx || (py === v0y && ((v0x <= px && px <= vx) || (vx <= px && px <= v0x))))) return 0;
      continue;
    }
    let dist = f32(py - v0y) * f32(vx - v0x) - f32(px - v0x) * f32(vy - v0y);
    if (dist === 0) return 0;
    if (vy < v0y) dist = -dist;
    if (dist > 0) counter++;
  }
  return counter % 2 === 0 ? -1 : 1;
}
