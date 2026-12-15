// Border following as OpenCV's findContours does it (Suzuki & Abe), with CHAIN_APPROX_NONE: every
// border pixel, starting where the raster scan first meets the border, in OpenCV's direction and
// output order. Outside the image counts as background (OpenCV 5 pads; older versions cleared the edge).
//   mode 'list'     - every border (RETR_LIST)
//   mode 'external' - outer borders of the outermost shapes only (RETR_EXTERNAL)
//   mode 'ccomp'    - outer borders and their holes, two levels (RETR_CCOMP); returns parent per contour
// Returns { contours: [Int32Array of x,y interleaved], parent: [index or -1], hole: [bool] }.

// direction s: 0 right, 1 up-right, 2 up, 3 up-left, 4 left, 5 down-left, 6 down, 7 down-right
const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, -1, -1, -1, 0, 1, 1, 1];

export function findContours(mask, w0, h0, mode) {
  // work image with a 1 px frame and marks: 0 background, 1 unvisited, label > 1 visited, -label visited
  // with background to its right
  const w = w0 + 2, h = h0 + 2, img = new Int32Array(w * h);
  for (let y = 0; y < h0; y++) for (let x = 0; x < w0; x++) img[(y + 1) * w + x + 1] = mask[y * w0 + x] ? 1 : 0;
  const delta = []; for (let s = 0; s < 16; s++) delta.push(DY[s & 7] * w + DX[s & 7]);
  const found = [];   // {pts, hole, parent (found index or -1), label}
  const byLabel = new Map();
  let nextLabel = 2;
  const fetch = (start, hole, label) => {
    const pts = []; let px = start % w, py = (start - px) / w; px--; py--;
    let s, sEnd; s = sEnd = hole ? 0 : 4;
    let i1;
    do { s = (s - 1) & 7; i1 = start + delta[s]; } while (img[i1] === 0 && s !== sEnd);
    if (s === sEnd) { img[start] = -label; pts.push(px, py); return pts; }
    let i3 = start, i4;
    for (;;) {
      sEnd = s;
      for (;;) { i4 = i3 + delta[++s]; if (img[i4] !== 0) break; if (s >= 15) break; }
      s &= 7;
      if ((s - 1) >>> 0 < sEnd >>> 0) img[i3] = -label;
      else if (img[i3] === 1) img[i3] = label;
      pts.push(px, py); px += DX[s]; py += DY[s];
      if (i4 === start && i3 === i1) break;
      i3 = i4; s = (s + 4) & 7;
    }
    return pts;
  };
  for (let y = 1; y < h - 1; y++) {
    let prev = 0, lnbd = 0;   // lnbd: index of the last border pixel met on this row, 0 = the frame
    for (let x = 1; x < w; x++) {
      const i = y * w + x, p = img[i];
      if (p === prev) continue;
      let hole = false, ok = true;
      if (!(prev === 0 && p === 1)) {
        if (p !== 0 || prev < 1) ok = false;
        else { if (prev & -2) lnbd = i - 1; hole = true; }
      }
      if (ok && mode === 'external' && (hole || (lnbd && img[lnbd] > 0))) ok = false;
      if (ok) {
        let parent = -1;
        if (mode === 'ccomp' && hole && lnbd) {
          const lab = Math.abs(img[lnbd]); let par = byLabel.get(lab);
          if (par !== undefined && found[par].hole === hole) par = found[par].parent;
          parent = par === undefined ? -1 : par;
        }
        const label = mode === 'ccomp' ? nextLabel++ : 2;
        const start = hole ? i - 1 : i;
        const pts = fetch(start, hole, label);
        found.push({ pts, hole, parent, label });
        if (mode === 'ccomp') byLabel.set(label, found.length - 1);
        prev = img[i];   // re-read: the start pixel may now be marked; lnbd is not moved onto it
        continue;
      }
      prev = p;
      if (prev & -2) lnbd = i;
    }
  }
  return order(found, mode);
}

// OpenCV lists contours by walking its contour tree: each new contour goes first among its siblings
function order(found, mode) {
  const out = { contours: [], parent: [], hole: [] }, idx = new Map();
  const tops = found.map((f, i) => i).filter(i => mode !== 'ccomp' || found[i].parent < 0 || !found[i].hole).reverse();
  const kids = new Map();
  if (mode === 'ccomp') for (let i = found.length - 1; i >= 0; i--) if (found[i].hole && found[i].parent >= 0) { const p = found[i].parent; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(i); }
  const emit = (i, parent) => { idx.set(i, out.contours.length); out.contours.push(Int32Array.from(found[i].pts)); out.parent.push(parent); out.hole.push(found[i].hole); };
  for (const t of tops) { emit(t, -1); const me = idx.get(t); for (const k of kids.get(t) || []) emit(k, me); }
  return out;
}

// cv2.contourArea: |shoelace| / 2 over integer points
export function contourArea(pts) {
  const n = pts.length / 2; if (n < 3) return 0;
  let a = 0, px = pts[2 * n - 2], py = pts[2 * n - 1];
  for (let k = 0; k < n; k++) { const x = pts[2 * k], y = pts[2 * k + 1]; a += px * y - py * x; px = x; py = y; }
  return Math.abs(a * 0.5);
}
