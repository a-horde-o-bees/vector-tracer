// Number helpers that reproduce numpy / Python arithmetic exactly where results are rounded or summed.

// round half to even (numpy rint, Python round(x), OpenCV cvRound)
export function rint(v) { const r = Math.round(v); return (r - v === 0.5 && r % 2 !== 0) ? r - 1 : r; }
// numpy's np.round(x, d): multiply, round half to even, divide
export function npRound(v, d) { const m = 10 ** d; return rint(v * m) / m; }
// Python's round(x, d): the exact binary value rounded half to even at d decimals, read back as a double
export function pyRound(v, d) {
  if (!Number.isFinite(v) || v === 0) return v;
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, v);
  const hi = dv.getUint32(0), lo = dv.getUint32(4), neg = hi >>> 31, eb = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo), e;
  if (eb === 0) e = -1074; else { mant |= 1n << 52n; e = eb - 1075; }
  let num = mant * 10n ** BigInt(d), den = 1n;
  if (e >= 0) num <<= BigInt(e); else den <<= BigInt(-e);
  let q = num / den; const r2 = 2n * (num - q * den);
  if (r2 > den || (r2 === den && (q & 1n))) q += 1n;
  let s = q.toString();
  if (d > 0) { s = s.padStart(d + 1, '0'); s = s.slice(0, -d) + '.' + s.slice(-d); }
  const out = parseFloat(s);
  return neg ? -out : out;
}

// exact products and sums (Dekker / Knuth), for correctly rounded hypot and cube
const SPLIT = 134217729;   // 2^27 + 1
function twoProd(a, b) {
  const p = a * b, A = SPLIT * a, ah = A - (A - a), al = a - ah, B = SPLIT * b, bh = B - (B - b), bl = b - bh;
  return [p, ((ah * bh - p) + ah * bl + al * bh) + al * bl];
}
function twoSum(a, b) { const s = a + b, bb = s - a; return [s, (a - (s - bb)) + (b - bb)]; }
// sqrt(x^2 + y^2) as glibc's hypot computes it (Borges' corrected algorithm, no-FMA kernel)
export function hypot(x, y) {
  x = Math.abs(x); y = Math.abs(y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return (x === Infinity || y === Infinity) ? Infinity : NaN;
  const ax = x < y ? y : x, ay = x < y ? x : y, EPS = 2 ** -54, SCALE = 2 ** -600;
  if (ax > 2 ** 511) { if (ay <= ax * EPS) return ax + ay; return kernel(ax * SCALE, ay * SCALE) / SCALE; }
  if (ay < 2 ** -511) { if (ax >= ay / EPS) return ax + ay; return kernel(ax / SCALE, ay / SCALE) * SCALE; }
  if (ay <= ax * EPS) return ax + ay;
  return kernel(ax, ay);
}
function kernel(ax, ay) {
  let h = Math.sqrt(ax * ax + ay * ay), t1, t2;
  if (h <= 2.0 * ay) { const delta = h - ay; t1 = ax * (2.0 * delta - ax); t2 = (delta - 2.0 * (ax - ay)) * delta; }
  else { const delta = h - ax; t1 = 2.0 * delta * (ax - 2.0 * ay); t2 = (4.0 * delta - ay) * ay + delta * delta; }
  h -= (t1 + t2) / (2.0 * h);
  return h;
}
// x^3 correctly rounded (numpy's x**3 calls libm pow)
export function cube(x) {
  const [p, e] = twoProd(x, x), [q, f] = twoProd(p, x);
  return q + (f + e * x);
}
// numpy's sum of a contiguous float64 run (pairwise summation)
function pairwise(a, o, n) {
  if (n < 8) { let r = -0; for (let i = 0; i < n; i++) r += a[o + i]; return r; }
  if (n <= 128) {
    const r = [a[o], a[o + 1], a[o + 2], a[o + 3], a[o + 4], a[o + 5], a[o + 6], a[o + 7]]; let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[o + i + j];
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += a[o + i];
    return res;
  }
  let n2 = Math.floor(n / 2); n2 -= n2 % 8;
  return pairwise(a, o, n2) + pairwise(a, o + n2, n - n2);
}
export function npSum(a, o = 0, n = a.length - o) { return n <= 0 ? 0 : pairwise(a, o, n); }
export function npMean(a) { return npSum(a) / a.length; }
export function npMedian(v) {
  const s = Float64Array.from(v).sort(), n = s.length, h = n >> 1;
  return n % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
// numpy linspace(start, stop, num)
export function linspace(a, b, num) {
  const out = new Float64Array(num), div = num - 1, step = (b - a) / div;
  for (let i = 0; i < num; i++) out[i] = step === 0 ? (i / div) * (b - a) + a : i * step + a;
  if (num > 1) out[num - 1] = b;
  return out;
}
// Python's a % n for integers (always >= 0 for n > 0)
export const mod = (a, n) => ((a % n) + n) % n;
// Python's floor division for integers
export const fdiv = (a, b) => Math.floor(a / b);
