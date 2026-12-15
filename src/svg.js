// SVG output: one path per color at each stacking level, in paint order (or one per shape, when shapes are
// named). Moved from the original explorer page; the text it writes is unchanged.
//
// state: { shapes (fitted Shape objects with .fill (palette entry or null), .hidden, .z, .depth, .kids),
//          bg: { fill }, X: export options, w, h: the source frame }
// A palette entry is { hex, op } (op: opacity 0..1).
export const EXPORT_DEFAULTS = { crop: 'image', pad: 0, square: false, title: '', ids: false, prec: 2, minify: false, inherit: null };

export const okHex = h => /^#[0-9a-f]{6}$/i.test(h);
export const r2 = v => Math.round(v * 100) / 100;
export const paintOrder = shapes => shapes.slice().sort((a, b) => a.z - b.z || a.depth - b.depth || a.i - b.i);

// export canvas: the source frame or a tight box around the filled shapes, plus padding, optionally square
export function frame(st) {
  const X = st.X; let x0 = 0, y0 = 0, x1 = st.w, y1 = st.h;
  const L = st.shapes.filter(s => s.fill && !s.hidden);
  if (X.crop === 'tight' && L.length) { x0 = Math.min(...L.map(s => s.bbox[0])); y0 = Math.min(...L.map(s => s.bbox[1])); x1 = Math.max(...L.map(s => s.bbox[2])); y1 = Math.max(...L.map(s => s.bbox[3])); }
  const pad = X.pad / 100 * Math.max(x1 - x0, y1 - y0); x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  if (X.square) { const w = x1 - x0, h = y1 - y0, sd = Math.max(w, h); x0 -= (sd - w) / 2; y0 -= (sd - h) / 2; x1 = x0 + sd; y1 = y0 + sd; }
  return [r2(x0), r2(y0), r2(x1 - x0), r2(y1 - y0)];
}

// numbers and path data at the export precision
export function num(v, X) { const m = 10 ** X.prec; let t = (Math.round(v * m) / m).toString(); if (t === '-0') t = '0';
  if (X.minify) t = t.replace(/^(-?)0\./, '$1.'); return t; }
const join = (a, X) => X.minify ? a.reduce((t, v, i) => t + (i && v[0] !== '-' ? ' ' : '') + v, '') : a.join(' ');
export function dOf(s, X) {
  const n = v => num(v, X);
  if (s.ell && s.useEll) { const e = s.ell, arc = [n(e.rx), n(e.ry), n(e.rot), '1', '0'];
    return 'M' + join([n(e.x1), n(e.y1)], X) + 'A' + join([...arc, n(e.x2), n(e.y2)], X) + 'A' + join([...arc, n(e.x1), n(e.y1)], X) + 'Z'; }
  const g = s.curves().segs; let d = 'M' + join([n(g[0].c[0]), n(g[0].c[1])], X);
  for (const q of g) d += q.line ? 'L' + join([n(q.c[6]), n(q.c[7])], X) : 'C' + join([2, 3, 4, 5, 6, 7].map(j => n(q.c[j])), X);
  return d + 'Z'; }
const escX = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function svgText(st) {
  const X = st.X, groups = [], nl = X.minify ? '' : '\n';
  for (const s of paintOrder(st.shapes)) { if (!s.fill || s.hidden) continue;
    const d = dOf(s, X) + s.kids.filter(c => !c.fill && !c.hidden).map(c => dOf(c, X)).join('');
    const g = X.ids ? null : groups.find(g => g.z === s.z && g.depth === s.depth && g.c === s.fill);
    if (g) g.d += d; else groups.push({ z: s.z, depth: s.depth, c: s.fill, d, id: s.i + 1 }); }
  const [fx, fy, fw, fh] = frame(st), whole = fx === 0 && fy === 0;
  const paint = c => `fill="${c === X.inherit ? 'currentColor' : okHex(c.hex) ? c.hex : '#000000'}"` + (c.op < 1 ? ` fill-opacity="${r2(c.op)}"` : '');
  const t = X.title.trim(), bg = st.bg;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fx} ${fy} ${fw} ${fh}" width="${fw}" height="${fh}"${t ? ` role="img" aria-label="${escX(t)}"` : ''}>${nl}` +
    (t ? `<title>${escX(t)}</title>${nl}` : '') +
    (bg.fill ? `<rect ${whole ? '' : `x="${fx}" y="${fy}" `}width="${fw}" height="${fh}" ${paint(bg.fill)}/>${nl}` : '') +
    groups.map(g => `<path ${X.ids ? `id="shape-${g.id}" ` : ''}${paint(g.c)} fill-rule="evenodd" d="${g.d}"/>${nl}`).join('') + `</svg>${nl}`;
}
