// cv2.fitEllipse for float32 points (OpenCV's fitEllipseNoDirect): centre and scale the points in
// float32, fit the general conic by least squares, solve for the centre, refit the quadratic terms
// about it, then read off axes and angle. Returns { cx, cy, w, h, angle } as float32 values.
const f32 = Math.fround;

// least squares solution of A c = b (rows of A given), by Householder QR in double
function lstsq(rows, b) {
  const m = rows.length, n = rows[0].length, A = [];
  for (let j = 0; j < n; j++) { const col = new Float64Array(m); for (let i = 0; i < m; i++) col[i] = rows[i][j]; A.push(col); }
  const r = Float64Array.from(b), diag = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let nrm = 0; for (let i = j; i < m; i++) nrm += A[j][i] * A[j][i]; nrm = Math.sqrt(nrm);
    if (nrm === 0) { diag[j] = 0; continue; }
    if (A[j][j] > 0) nrm = -nrm;
    for (let i = j; i < m; i++) A[j][i] /= -nrm;
    A[j][j] += 1;
    for (let k = j + 1; k < n; k++) { let s = 0; for (let i = j; i < m; i++) s += A[j][i] * A[k][i]; s = -s / A[j][j]; for (let i = j; i < m; i++) A[k][i] += s * A[j][i]; }
    let s = 0; for (let i = j; i < m; i++) s += A[j][i] * r[i]; s = -s / A[j][j]; for (let i = j; i < m; i++) r[i] += s * A[j][i];
    diag[j] = nrm;
  }
  const c = new Float64Array(n);
  for (let j = n - 1; j >= 0; j--) { let s = r[j]; for (let k = j + 1; k < n; k++) s -= A[k][j] * c[k]; c[j] = diag[j] ? s / diag[j] : 0; }
  return c;
}

export function fitEllipse(xs, ys) {
  const n = xs.length, px32 = Float32Array.from(xs), py32 = Float32Array.from(ys);
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx = f32(cx + px32[i]); cy = f32(cy + py32[i]); }
  cx = f32(cx / n); cy = f32(cy / n);
  let s = 0;
  const dx = new Float64Array(n), dy = new Float64Array(n);
  for (let i = 0; i < n; i++) { dx[i] = f32(px32[i] - cx); dy[i] = f32(py32[i] - cy); s += f32(Math.abs(dx[i]) + Math.abs(dy[i])); }
  const scale = 100 / (s > 1.1920928955078125e-7 ? s : 1.1920928955078125e-7);
  const rows = [], b = [];
  for (let i = 0; i < n; i++) { const x = dx[i] * scale, y = dy[i] * scale; rows.push([-x * x, -y * y, -x * y, x, y]); b.push(10000.0); }
  const g = lstsq(rows, b);
  const rp = lstsq([[2 * g[0], g[2]], [g[2], 2 * g[1]]], [g[3], g[4]]);
  const rows2 = [], b2 = [];
  for (let i = 0; i < n; i++) { const x = dx[i] * scale - rp[0], y = dy[i] * scale - rp[1]; rows2.push([x * x, y * y, x * y]); b2.push(1.0); }
  const q = lstsq(rows2, b2);
  const ang = -0.5 * Math.atan2(q[2], q[1] - q[0]);
  const t = Math.abs(q[2]) > 1e-8 ? q[2] / Math.sin(-2.0 * ang) : q[1] - q[0];
  let r2 = Math.abs(q[0] + q[1] - t); if (r2 > 1e-8) r2 = Math.sqrt(2.0 / r2);
  let r3 = Math.abs(q[0] + q[1] + t); if (r3 > 1e-8) r3 = Math.sqrt(2.0 / r3);
  const out = { cx: f32(f32(rp[0] / scale) + cx), cy: f32(f32(rp[1] / scale) + cy), w: f32(r2 * 2 / scale), h: f32(r3 * 2 / scale), angle: f32(ang * 180 / Math.PI) };
  if (out.w > out.h) { const tmp = out.w; out.w = out.h; out.h = tmp; out.angle = f32(90 + ang * 180 / Math.PI); }
  if (out.angle < -180) out.angle = f32(out.angle + 360);
  if (out.angle > 360) out.angle = f32(out.angle - 360);
  return out;
}
