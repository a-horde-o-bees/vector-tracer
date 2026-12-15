"""Cut an image with several flat colors into regions that share their boundaries.

Nothing is combined here. Every connected area of one color is a region, and the image is a map:
  regions  - connected areas of one color (the one covering most of the image border is the background)
  edges    - the line where two regions meet, traced once and used by both
  vertices - the points where three or more regions meet, so where one edge runs into others

Every region's outline is a loop of edges, so neighbours match exactly and each vertex is a corner of the
regions that end there.
"""
import numpy as np
import cv2
from . import regions as R

UP = 4      # the map is cut at this many times the source resolution, so edges are sub-pixel accurate


def partition(rgba, min_px=6):
    """Returns (label map at UP x source size, list of regions, palette colors as premultiplied RGBA).
    Each pixel of the label map holds the index of its region. A region is a dict: color (palette
    index), area (source px), background (covers most of the image border), clear (transparent)."""
    a = rgba[:, :, 3:4].astype(np.float32)
    pm = np.concatenate([rgba[:, :, :3].astype(np.float32) * a / 255, a], axis=2)
    k3 = np.ones((3, 3), np.uint8)
    spread = np.max([cv2.dilate(pm[:, :, c], k3) - cv2.erode(pm[:, :, c], k3) for c in range(4)], axis=0)
    core = spread < R.UNIFORM
    cols = R.palette(pm, core); lab, sec, t = R.label(pm, core, cols)
    comps = R.components(lab, len(cols), min_px)
    clear = int(np.argmin(cols[:, 3])) if cols[:, 3].min() < 128 else -1
    H, W = lab.shape
    border = np.zeros((H, W), bool); border[0, :] = border[-1, :] = border[:, 0] = border[:, -1] = True
    best = np.full((H * UP, W * UP), -1.0, np.float32); L = np.full((H * UP, W * UP), -1, np.int32)
    for i, c in enumerate(comps):
        M = c['mask']
        c['background'] = bool((M & border).sum() > 0.5 * border.sum()); c['clear'] = c['color'] == clear
        # soft coverage: the region's own pixels, less what each blends away, plus what neighbours blend toward it
        near = (cv2.dilate(M.astype(np.uint8), k3) > 0) & ~M & (sec == c['color'])
        cov = M * (1 - t) + near * t
        ys, xs = np.nonzero(cov > 0); y0, y1 = max(ys.min() - 2, 0), min(ys.max() + 3, H); x0, x1 = max(xs.min() - 2, 0), min(xs.max() + 3, W)
        big = cv2.resize(cov[y0:y1, x0:x1].astype(np.float32), None, fx=UP, fy=UP, interpolation=cv2.INTER_CUBIC)
        b = best[y0 * UP:y1 * UP, x0 * UP:x1 * UP]; l = L[y0 * UP:y1 * UP, x0 * UP:x1 * UP]
        m = big > b; b[m] = big[m]; l[m] = i
    # every region in one piece: stray bits go to whatever surrounds them
    for _ in range(2):
        for i in range(len(comps)):
            n, cc, st, _ = cv2.connectedComponentsWithStats((L == i).astype(np.uint8), connectivity=4)
            if n <= 2: continue
            keep = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
            for j in range(1, n):
                if j == keep: continue
                m = cc == j; ring = (cv2.dilate(m.astype(np.uint8), k3) > 0) & ~m
                if ring.any(): L[m] = np.bincount(L[ring] + 1).argmax() - 1
    for i, c in enumerate(comps): c['area'] = float((L == i).sum()) / UP / UP
    return L, [{k: c[k] for k in ('color', 'area', 'background', 'clear')} for c in comps], cols


def planar_map(L):
    """Edges and vertices of a label map. Returns (vertices, edges):
    vertices - (n, 2) points, source px
    edges    - dicts: pts (polyline in source px, from vertex a to vertex b, or a closed loop with a = b = -1),
               left, right (the regions on each side, walking along pts; -1 is outside the image)."""
    H, W = L.shape; P = np.full((H + 2, W + 2), -1, np.int32); P[1:-1, 1:-1] = L
    # cracks between pixels, as steps between grid corners (x, y); corner id = y * (W + 1) + x
    cid = lambda x, y: y * (W + 1) + x
    hy, hx = np.nonzero(P[:-1, 1:-1] != P[1:, 1:-1])          # crack under padded row hy: from corner (hx, hy) east
    vy, vx = np.nonzero(P[1:-1, :-1] != P[1:-1, 1:])          # crack right of padded col vx: from corner (vx, vy) south
    adj = {}
    def add(a, b, l, r):
        adj.setdefault(a, []).append((b, l, r)); adj.setdefault(b, []).append((a, r, l))
    for x, y in zip(hx.tolist(), hy.tolist()): add(cid(x, y), cid(x + 1, y), int(P[y, x + 1]), int(P[y + 1, x + 1]))      # east: left is above
    for x, y in zip(vx.tolist(), vy.tolist()): add(cid(x, y), cid(x, y + 1), int(P[y + 1, x + 1]), int(P[y + 1, x]))      # south: left is the right-hand pixel
    xy = lambda c: ((c % (W + 1)) / UP, (c // (W + 1)) / UP)
    verts = sorted(c for c, v in adj.items() if len(v) != 2); vid = {c: i for i, c in enumerate(verts)}
    seen = set(); edges = []
    def walk(a, step):
        b, l, r = step; pts = [xy(a), xy(b)]; seen.add((a, b)); seen.add((b, a)); prev = a
        while b not in vid and b != a0:
            nx = [s for s in adj[b] if s[0] != prev][0]; prev, b = b, nx[0]; seen.add((prev, b)); seen.add((b, prev)); pts.append(xy(b))
        return pts, l, r, b
    for a in verts:
        for step in adj[a]:
            if (a, step[0]) in seen: continue
            a0 = -1; pts, l, r, b = walk(a, step)
            edges.append({'a': vid[a], 'b': vid[b], 'pts': np.array(pts), 'left': l, 'right': r})
    for a in sorted(adj):       # what is left are loops that meet no vertex
        for step in adj[a]:
            if (a, step[0]) in seen: continue
            a0 = a; pts, l, r, b = walk(a, step)
            edges.append({'a': -1, 'b': -1, 'pts': np.array(pts[:-1]), 'left': l, 'right': r})
    return np.array([xy(c) for c in verts]).reshape(-1, 2), edges
