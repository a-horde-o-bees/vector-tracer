// The fitter for an open stretch: part of an outline between two fixed ends (meeting points, where three or more
// colors meet). It is the closed-outline fitter (src/fit.js Shape) with the wrap-around taken out:
//   - both ends are fixed points, with given handle directions there (t0 leaving the first end, t1 arriving at
//     the last), so neighbouring stretches can share a direction where a line runs straight through
//   - the table of pieces only runs forward, and dynamic programming goes from the first end to the last
//     (Shape handles both through this.open)
//   - k counts pieces: k - 1 points between the ends, plus the end it arrives at. So the points of a closed
//     outline made of stretches add up to the points in its path, as for a closed shape.
// Everything else (candidates, straight runs, corners as crossings drawn sharp or rounded, pins, the error of a
// piece, the best-fit rule) is the closed fitter's own code. Shape itself is not changed.
import { Shape, KT, POLISH, fitQ } from './fit.js';

export class OpenShape extends Shape {
  // raw: as for Shape, plus t0, t1 (unit directions of travel at the first and last sample)
  constructor(i, raw, noise) {
    super(i, raw, noise);
    this.open = true; this.t0 = raw.t0; this.t1 = raw.t1; this.lock = raw.lock || [false, false]; this.perimeter = Math.max(this.n - 1, 1) * 0.5;
    this.ell = null; this.useEll = false; this.hidden = false; this.auto = ''; this.why = '';
  }
  prep() {
    super.prep();
    const n = this.n, x = this.x, y = this.y, tin = this.tin, tout = this.tout;
    const inLine = i => this.lines.some(([a, b]) => i >= a && i <= b);
    for (let i = 0; i < n; i++) {   // near the ends the closed rule would look past them: one-sided instead
      if (i >= KT && i <= n - 1 - KT) continue;
      if (this.model.has(i) || this.corners.has(i) || inLine(i)) continue;
      const a = Math.max(i - KT, 0), b = Math.min(i + KT, n - 1), d = this.unit(x[b] - x[a], y[b] - y[a]);
      tin[2 * i] = tout[2 * i] = d[0]; tin[2 * i + 1] = tout[2 * i + 1] = d[1];
    }
    tout[0] = tin[0] = this.t0[0]; tout[1] = tin[1] = this.t0[1];
    tin[2 * (n - 1)] = tout[2 * (n - 1)] = this.t1[0]; tin[2 * (n - 1) + 1] = tout[2 * (n - 1) + 1] = this.t1[1];
    this.fixed.add(0); this.fixed.add(n - 1);
    this.cs = [...new Set([0, n - 1, ...this.cs])].sort((a, b) => a - b); this.N = this.cs.length;
    this.fx = new Set(); this.cs.forEach((c, i) => { if (this.fixed.has(c) || this.must.has(c)) this.fx.add(i); });
  }
  // where a line runs straight through an end (lock), the piece there keeps the shared direction: a curve with its
  // handle along it, never a plain straight line whose direction would be its own chord
  seg(a, b) {
    const f = super.seg(a, b);
    if (!f.line || !((a === 0 && this.lock[0]) || (b === this.n - 1 && this.lock[1]))) return f;
    const m = this.load(a, b), T = this.tout, U_ = this.tin;
    return fitQ(m, T[2 * a], T[2 * a + 1], -U_[2 * b], -U_[2 * b + 1]);
  }
  refine(k) {
    k = this.kk(k); if (this.ref[k]) return this.ref[k];
    const ns = this.sol[k].nodes.slice(), m = ns.length, has = new Set(ns), seg = [], cut = this.sol[k].cut ?? Infinity;
    for (let i = 0; i < m - 1; i++) seg.push(this.seg(ns[i], ns[i + 1]));
    for (let pass = 0; pass < 2; pass++) { let moved = false;
      for (let i = 1; i < m - 1; i++) { const v = ns[i]; if (this.fixed.has(v) || this.apex.has(v)) continue;
        const a = ns[i - 1], b = ns[i + 1], gA = v - a, gB = b - v; let bestT = seg[i - 1].E + seg[i].E, best = null;
        for (const d of POLISH) { if (d > 0 ? gB - d < 2 : gA + d < 2) continue; const c = v + d; if (has.has(c) || this.apex.has(c) || this.model.has(c) !== this.model.has(v) || this.zone.has(c) !== this.zone.has(v)) continue;
          const f1 = this.seg(a, c), f2 = this.seg(c, b), tot = f1.E + f2.E; if (f1.px > cut || f2.px > cut) continue;
          if (tot < bestT * (1 - 1e-6) - 1e-9) { bestT = tot; best = [c, f1, f2]; } }
        if (best) { has.delete(v); has.add(best[0]); ns[i] = best[0]; seg[i - 1] = best[1]; seg[i] = best[2]; moved = true; } }
      if (!moved) break; }
    let E = 0, px = 0; const segs = [];
    for (let i = 0; i < m - 1; i++) { const b = ns[i + 1], f = seg[i]; E += f.E; if (f.px > px) px = f.px;
      segs.push({ c: f.c, line: !!f.line, kind: i === m - 2 ? 'end' : this.corners.has(b) ? 'corner' : this.pins.has(b) ? 'pin' : 'smooth' }); }
    return (this.ref[k] = { segs, rms: Math.sqrt(Math.max(E, 0) / this.perimeter), px });
  }
  npts() { return this.k; }
  curves() {
    if (this.cache && this.cache.k === this.k) return this.cache;
    const R_ = this.refine(this.k), segs = R_.segs, f2 = v => (Math.round(v * 100) / 100).toString();
    let d = `M${f2(segs[0].c[0])} ${f2(segs[0].c[1])}`;
    for (const s of segs) d += s.line ? `L${f2(s.c[6])} ${f2(s.c[7])}` : 'C' + [2, 3, 4, 5, 6, 7].map(j => f2(s.c[j])).join(' ');
    return (this.cache = { k: this.k, ell: false, segs, d, path: Shape.path(d), rms: R_.rms, px: R_.px, match: null });
  }
}
