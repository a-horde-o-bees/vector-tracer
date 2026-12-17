// The ground truth of a traced image, read from the SVG it was rendered from: every shape's outline as dense
// samples in image pixels, which parts of those outlines can be seen once the shapes are painted in order, and where
// the outlines have sharp corners. Used by tools/measure/truth.mjs. Reads <path>, <rect> (with rx), <ellipse>,
// <circle>, <polygon> and <polyline>, filled (nonzero, or even-odd where fill-rule says so) or stroked with round
// caps and joins; fill, fill-opacity, stroke and stroke-width. No groups, no transforms on elements, no gradients.

const DEG = Math.PI / 180;
const attr = (tag, k) => { const m = tag.match(new RegExp(`\\s${k}="([^"]*)"`)); return m ? m[1] : null; };
const hex = h => { if (!h || h === 'none') return null; h = h.replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };

// Path data to a list of subpaths, each a list of segments in SVG units: {k:'L',p0,p1} | {k:'C',p0,c1,c2,p1} |
// {k:'A',p0,p1,cx,cy,rx,ry,phi,t0,dt}. Closed subpaths get a closing L when the last point is not the first.
export function parsePath(d) {
  const tok = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g), subs = [];
  let i = 0, cmd = '', cur = [0, 0], start = [0, 0], segs = null, lastC = null;
  const num = () => +tok[i++], isNum = () => i < tok.length && !/[a-zA-Z]/.test(tok[i]);
  while (i < tok.length) {
    if (!isNum()) cmd = tok[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase(), o = p => rel ? [cur[0] + p[0], cur[1] + p[1]] : p;
    if (C === 'Z') { if (segs) { if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 1e-9) segs.push({ k: 'L', p0: cur, p1: start }); segs.closed = true; } cur = start; lastC = null; continue; }
    if (C === 'M') { const p = o([num(), num()]); segs = []; subs.push(segs); cur = start = p; cmd = rel ? 'l' : 'L'; lastC = null; continue; }
    if (C === 'L') { const p = o([num(), num()]); segs.push({ k: 'L', p0: cur, p1: p }); cur = p; lastC = null; continue; }
    if (C === 'H') { const x = num(), p = [rel ? cur[0] + x : x, cur[1]]; segs.push({ k: 'L', p0: cur, p1: p }); cur = p; lastC = null; continue; }
    if (C === 'V') { const y = num(), p = [cur[0], rel ? cur[1] + y : y]; segs.push({ k: 'L', p0: cur, p1: p }); cur = p; lastC = null; continue; }
    if (C === 'C' || C === 'S') {
      const c1 = C === 'C' ? o([num(), num()]) : lastC ? [2 * cur[0] - lastC[0], 2 * cur[1] - lastC[1]] : cur;
      const c2 = o([num(), num()]), p = o([num(), num()]);
      segs.push({ k: 'C', p0: cur, c1, c2, p1: p }); cur = p; lastC = c2; continue;
    }
    if (C === 'A') {
      let rx = Math.abs(num()), ry = Math.abs(num()); const phi = num() * DEG, fa = num(), fs = num(), p = o([num(), num()]);
      segs.push(arcSeg(cur, p, rx, ry, phi, fa, fs)); cur = p; lastC = null; continue;
    }
    throw new Error(`path command ${cmd} not read`);
  }
  return subs;
}

// SVG arc endpoint parameters to centre parameters (SVG spec, appendix F.6).
function arcSeg(p0, p1, rx, ry, phi, fa, fs) {
  const c = Math.cos(phi), s = Math.sin(phi), dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = c * dx + s * dy, y1 = -s * dx + c * dy, L = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
  if (L > 1) { rx *= Math.sqrt(L); ry *= Math.sqrt(L); }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const k = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, num / den)), cx1 = k * rx * y1 / ry, cy1 = -k * ry * x1 / rx;
  const cx = c * cx1 - s * cy1 + (p0[0] + p1[0]) / 2, cy = s * cx1 + c * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t0 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI; else if (fs && dt < 0) dt += 2 * Math.PI;
  return { k: 'A', p0, p1, cx, cy, rx, ry, phi, t0, dt };
}

// A point and its direction of travel at t in [0,1] on a segment, in SVG units.
export function at(g, t, near = true) {
  if (g.k === 'L') return { p: [g.p0[0] + t * (g.p1[0] - g.p0[0]), g.p0[1] + t * (g.p1[1] - g.p0[1])], d: [g.p1[0] - g.p0[0], g.p1[1] - g.p0[1]] };
  if (g.k === 'C') {
    const u = 1 - t, P = [g.p0, g.c1, g.c2, g.p1], b = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    const db = [-3 * u * u, 3 * u * u - 6 * u * t, 6 * u * t - 3 * t * t, 3 * t * t];
    const p = [0, 1].map(j => P.reduce((a, q, k) => a + b[k] * q[j], 0)), d = [0, 1].map(j => P.reduce((a, q, k) => a + db[k] * q[j], 0));
    if (Math.hypot(...d) < 1e-9 && near) { const e = t < 0.5 ? at(g, t + 1e-4, false) : at(g, t - 1e-4, false); return { p, d: e.d }; }   // (once: a piece of no length has no direction)
    return { p, d };
  }
  const a = g.t0 + t * g.dt, c = Math.cos(g.phi), s = Math.sin(g.phi), ex = g.rx * Math.cos(a), ey = g.ry * Math.sin(a);
  const dx = -g.rx * Math.sin(a) * g.dt, dy = g.ry * Math.cos(a) * g.dt;
  return { p: [g.cx + c * ex - s * ey, g.cy + s * ex + c * ey], d: [c * dx - s * dy, s * dx + c * dy] };
}

const rectPath = (x, y, w, h, rx, ry) => {
  rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
  if (!rx || !ry) return `M${x},${y} L${x + w},${y} L${x + w},${y + h} L${x},${y + h} Z`;
  return `M${x + rx},${y} L${x + w - rx},${y} A${rx},${ry} 0 0 1 ${x + w},${y + ry} L${x + w},${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} ` +
    `L${x + rx},${y + h} A${rx},${ry} 0 0 1 ${x},${y + h - ry} L${x},${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`;
};
const ellipsePath = (cx, cy, rx, ry) => `M${cx + rx},${cy} A${rx},${ry} 0 0 1 ${cx - rx},${cy} A${rx},${ry} 0 0 1 ${cx + rx},${cy} Z`;

// The shapes of an SVG in paint order: { i, tag, fill:[r,g,b]|null, alpha, stroke, width, subs }.
export function readSVG(text) {
  const shapes = [];
  for (const m of text.matchAll(/<(path|rect|ellipse|circle|polygon|polyline)\b[^>]*>/g)) {
    const tag = m[0], kind = m[1];
    let d;
    if (kind === 'path') d = attr(tag, 'd');
    else if (kind === 'rect') { const n = k => +(attr(tag, k) ?? 0); const rx = attr(tag, 'rx') ?? attr(tag, 'ry') ?? 0, ry = attr(tag, 'ry') ?? rx; d = rectPath(n('x'), n('y'), n('width'), n('height'), +rx, +ry); }
    else if (kind === 'ellipse' || kind === 'circle') { const n = k => +(attr(tag, k) ?? 0); d = ellipsePath(n('cx'), n('cy'), kind === 'circle' ? n('r') : n('rx'), kind === 'circle' ? n('r') : n('ry')); }
    else { const pts = attr(tag, 'points').trim().split(/[\s,]+/).map(Number); d = 'M' + pts.join(' ') + (kind === 'polygon' ? 'Z' : ''); }
    const fill = attr(tag, 'fill'), stroke = attr(tag, 'stroke');
    shapes.push({
      i: shapes.length, tag: kind, fill: fill === null ? [0, 0, 0] : hex(fill), stroke: hex(stroke),
      alpha: +(attr(tag, 'fill-opacity') ?? 1) * +(attr(tag, 'opacity') ?? 1), evenodd: attr(tag, 'fill-rule') === 'evenodd', width: +(attr(tag, 'stroke-width') ?? 1), subs: parsePath(d),
    });
  }
  const vb = (attr(text.match(/<svg\b[^>]*>/)[0], 'viewBox') || '').split(/[\s,]+/).map(Number);
  return { shapes, viewBox: vb };
}

// An affine map from SVG units to image pixels: rotate by deg, scale, then move the SVG origin to (ox, oy).
export const similarity = ({ deg, scale, ox, oy }) => { const c = Math.cos(deg * DEG) * scale, s = Math.sin(deg * DEG) * scale; return { k: scale, f: ([x, y]) => [ox + c * x - s * y, oy + s * x + c * y], v: ([x, y]) => [c * x - s * y, s * x + c * y] }; };

// Flattened outlines in image pixels, sampled every `step` px: each a list of { x, y, tx, ty } (unit tangent) with
// a `corners` list of sample indices where the direction jumps by more than `turnDeg`, each with its turn in degrees.
// A filled shape's outlines are its closed subpaths; a stroke's is the boundary of the line drawn with round caps.
export function outlines(shape, X, { step = 0.05, turnDeg = 20 } = {}) {
  const out = [];
  const flatten = (segs, closed) => {
    const S = [], cornersAt = [];
    segs.forEach((g, si) => {
      const len = arcLength(g, X), n = Math.max(1, Math.ceil(len / step));
      if (si > 0 || closed) {
        const prev = segs[(si - 1 + segs.length) % segs.length], a = X.v(at(prev, 1).d), b = X.v(at(g, 0).d);
        const turn = Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) / DEG;
        if (turn > turnDeg) cornersAt.push({ k: S.length, turn });
      }
      for (let j = 0; j < n; j++) { const e = at(g, j / n), p = X.f(e.p), d = X.v(e.d), l = Math.hypot(...d) || 1; S.push({ x: p[0], y: p[1], tx: d[0] / l, ty: d[1] / l }); }
    });
    if (!closed) { const g = segs[segs.length - 1], e = at(g, 1), p = X.f(e.p), d = X.v(e.d), l = Math.hypot(...d) || 1; S.push({ x: p[0], y: p[1], tx: d[0] / l, ty: d[1] / l }); }
    S.corners = cornersAt; S.closed = closed; return S;
  };
  for (const segs of shape.subs) {
    if (!segs.length) continue;
    const line = flatten(segs, !!segs.closed);
    if (shape.fill && !shape.stroke) { out.push(line); continue; }
    // Stroke: offset both sides by half the width and join them with half circles at the ends.
    const r = shape.width / 2 * X.k, S = [];
    const side = (pts, sgn) => pts.map(q => ({ x: q.x - sgn * q.ty * r, y: q.y + sgn * q.tx * r, tx: q.tx * sgn, ty: q.ty * sgn }));
    const cap = (q, sgn) => { const n = Math.ceil(Math.PI * r / step), a0 = Math.atan2(sgn * q.tx, -sgn * q.ty); const C = []; for (let j = 1; j < n; j++) { const a = a0 - Math.PI * j / n; C.push({ x: q.x + r * Math.cos(a), y: q.y + r * Math.sin(a), tx: Math.sin(a), ty: -Math.cos(a) }); } return C; };
    const L = side(line, 1), R = side(line.slice().reverse(), -1);
    S.push(...L, ...cap(line[line.length - 1], 1), ...R, ...cap(line[0], -1));
    S.corners = []; S.closed = true; S.stroke = { line, r };
    out.push(S);
  }
  return out;
}

function arcLength(g, X) { let L = 0, q = X.f(at(g, 0).p); for (let j = 1; j <= 64; j++) { const p = X.f(at(g, j / 64).p); L += Math.hypot(p[0] - q[0], p[1] - q[1]); q = p; } return L; }

// Paint the shapes in order and answer the colour at any point (image pixels), exactly, without rasterising.
export function painter(shapes, X, background = [0, 0, 0]) {
  const tests = shapes.map(sh => {
    const O = outlines(sh, X, { step: 0.25 });
    if (sh.stroke) {
      const lines = O.map(o => o.stroke), segs = [];
      for (const { line, r } of lines) for (let j = 1; j < line.length; j++) segs.push([line[j - 1], line[j], r]);
      const box = bbox(O.flat());
      return p => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3] && segs.some(([a, b, r]) => segDist(p, a, b) <= r);
    }
    // Winding (nonzero, or odd for even-odd), with the edges bucketed in 1 px bands of y.
    const band = new Map(), box = bbox(O.flat());
    for (const o of O) for (let j = 0; j < o.length; j++) {
      const a = o[j], b = o[(j + 1) % o.length]; if (a.y === b.y) continue;
      for (let y = Math.floor(Math.min(a.y, b.y)); y <= Math.floor(Math.max(a.y, b.y)); y++) { if (!band.has(y)) band.set(y, []); band.get(y).push([a, b]); }
    }
    return p => {
      if (p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3]) return false;
      let w = 0; for (const [a, b] of band.get(Math.floor(p[1])) || []) {
        if ((a.y <= p[1]) !== (b.y <= p[1])) { const x = a.x + (p[1] - a.y) / (b.y - a.y) * (b.x - a.x); if (x > p[0]) w += b.y > a.y ? 1 : -1; }
      }
      return sh.evenodd ? (w & 1) !== 0 : w !== 0;
    };
  });
  return p => {
    let c = background.slice();
    shapes.forEach((sh, k) => { if (tests[k](p)) { const col = sh.stroke || sh.fill, a = sh.stroke ? 1 : sh.alpha; c = c.map((v, j) => v * (1 - a) + col[j] * a); } });
    return c;
  };
}

const bbox = pts => pts.reduce((b, q) => [Math.min(b[0], q.x), Math.min(b[1], q.y), Math.max(b[2], q.x), Math.max(b[3], q.y)], [Infinity, Infinity, -Infinity, -Infinity]);
function segDist(p, a, b) { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / L)) : 0; return Math.hypot(p[0] - a.x - t * dx, p[1] - a.y - t * dy); }
