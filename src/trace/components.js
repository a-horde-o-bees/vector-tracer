// Connected components as OpenCV's connectedComponentsWithStats numbers them. Labels are 1..n-1 in
// the order OpenCV's default algorithms give: for 8-connectivity (block-based) the order in which
// each component's first 2 x 2 block is met, scanning block rows top to bottom; for 4-connectivity
// the order of each component's first pixel in raster order. 0 is the background.
export function connectedComponents(mask, w, h, conn) {
  const lab = new Int32Array(w * h), parent = [0], area = [0];
  const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a, b) => { a = find(a); b = find(b); if (a === b) return a; if (a < b) { parent[b] = a; return a; } parent[a] = b; return b; };
  // provisional labels in raster order, merged with union-find (smallest root wins)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!mask[i]) continue;
    let l = 0;
    const look = (xx, yy) => { if (xx < 0 || yy < 0 || xx >= w) return; const q = lab[yy * w + xx]; if (q) l = l ? union(l, q) : find(q); };
    look(x - 1, y); look(x, y - 1);
    if (conn === 8) { look(x - 1, y - 1); look(x + 1, y - 1); }
    if (!l) { l = parent.length; parent.push(l); }
    lab[i] = l;
  }
  // final numbering
  const rank = new Int32Array(parent.length); let n = 1;
  if (conn === 8) {
    for (let by = 0; by < h; by += 2) for (let x = 0; x < w; x += 2)
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const xx = x + dx, yy = by + dy; if (xx >= w || yy >= h) continue; const q = lab[yy * w + xx]; if (!q) continue;
        const r = find(q); if (!rank[r]) rank[r] = n++;
      }
  } else for (let i = 0; i < w * h; i++) { const q = lab[i]; if (q) { const r = find(q); if (!rank[r]) rank[r] = n++; } }
  const stats = new Int32Array(n * 5);   // left, top, width, height, area (as cv2.CC_STAT_*)
  for (let k = 1; k < n; k++) { stats[k * 5] = w; stats[k * 5 + 1] = h; stats[k * 5 + 2] = -1; stats[k * 5 + 3] = -1; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, q = lab[i]; if (!q) continue; const k = rank[find(q)]; lab[i] = k; const o = k * 5;
    if (x < stats[o]) stats[o] = x; if (y < stats[o + 1]) stats[o + 1] = y; if (x > stats[o + 2]) stats[o + 2] = x; if (y > stats[o + 3]) stats[o + 3] = y; stats[o + 4]++;
  }
  for (let k = 1; k < n; k++) { const o = k * 5; stats[o + 2] -= stats[o] - 1; stats[o + 3] -= stats[o + 1] - 1; }
  return { n, labels: lab, stats };
}
