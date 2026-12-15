"""Find shapes in an image with several flat colors, as stacked layers.

1. palette  - the image's flat colors, from pixels whose neighbourhood is uniform (so blended
              edge pixels do not invent colors); transparency counts as a color
2. labels   - every pixel belongs to one palette color; an edge pixel also records which
              neighbouring color it blends toward and by how much, for sub-pixel edges
3. regions  - connected areas of one color; the area covering most of the image border is the
              background
4. stacking - regions are ordered by the area they enclose, largest at the bottom. Each
              region's shape is itself plus every region above it that it touches, so a lower
              shape always runs underneath the ones painted over it and no gaps can open
              between neighbours. Holes are kept only where something lower shows through.
"""
import numpy as np
import cv2

UNIFORM = 12       # a pixel is flat color when its 3x3 neighbourhood varies by less than this
MERGE = 28.0       # colors closer than this (premultiplied RGBA distance) are one color
MAX_COLORS = 16


def palette(pm, core):
    """Dominant flat colors, as premultiplied RGBA vectors, most common first."""
    px = pm[core]
    if len(px) < 16: px = pm.reshape(-1, 4)
    q = (px.astype(np.int32) >> 4)
    key = (q[:, 0] << 12) | (q[:, 1] << 8) | (q[:, 2] << 4) | q[:, 3]
    keys, inv, counts = np.unique(key, return_inverse=True, return_counts=True)
    sums = np.zeros((len(keys), 4)); np.add.at(sums, inv, px)
    need = max(12, 0.0002 * pm.shape[0] * pm.shape[1])
    cols, wts = [], []
    for j in np.argsort(-counts, kind='stable'):
        if counts[j] < need: break
        c = sums[j] / counts[j]
        for i, e in enumerate(cols):
            if np.linalg.norm(e - c) < MERGE:
                cols[i] = (e * wts[i] + c * counts[j]) / (wts[i] + counts[j]); wts[i] += counts[j]; break
        else:
            if len(cols) < MAX_COLORS: cols.append(c); wts.append(counts[j])
    return np.array(cols)


def label(pm, core, cols):
    """Per pixel: its color index, the neighbouring color it blends toward (-1 if none) and
    the blend fraction t in [0, 0.5]."""
    H, W = pm.shape[:2]; K = len(cols)
    d = np.stack([np.linalg.norm(pm - c, axis=2) for c in cols], axis=2)            # H, W, K
    lab0 = d.argmin(2)
    k7 = np.ones((7, 7), np.uint8)      # flat pixels of a color start 3 px from a blended edge
    near = np.stack([cv2.dilate(((lab0 == k) & core).astype(np.uint8), k7) > 0 for k in range(K)], axis=2)
    dn = np.where(near, d, np.inf)
    has = near.any(2)
    lab = np.where(core | ~has, lab0, dn.argmin(2))
    # second color: nearest other color present nearby
    d2 = dn.copy(); np.put_along_axis(d2, lab[:, :, None], np.inf, axis=2)
    sec = np.where(np.isfinite(d2.min(2)), d2.argmin(2), -1)      # also for flat pixels: a 95% covered edge pixel still blends
    A = cols[lab]; B = cols[np.maximum(sec, 0)]
    ab = B - A; den = (ab * ab).sum(2)
    t = np.where((sec >= 0) & (den > 1e-6), ((pm - A) * ab).sum(2) / np.maximum(den, 1e-6), 0.0)
    return lab, sec, np.clip(t, 0.0, 0.5)


def components(lab, K, min_px):
    """Connected areas of one color. Specks are absorbed into the color around them."""
    for _ in range(2):
        changed = False
        for k in range(K):
            n, cc, st, _ = cv2.connectedComponentsWithStats((lab == k).astype(np.uint8), connectivity=8)
            for j in range(1, n):
                if st[j, cv2.CC_STAT_AREA] >= min_px: continue
                m = cc == j
                ring = cv2.dilate(m.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & ~m
                if not ring.any(): continue
                lab[m] = np.bincount(lab[ring]).argmax(); changed = True
        if not changed: break
    out = []
    for k in range(K):
        n, cc, st, _ = cv2.connectedComponentsWithStats((lab == k).astype(np.uint8), connectivity=8)
        for j in range(1, n):
            out.append({'color': k, 'mask': cc == j, 'area': int(st[j, cv2.CC_STAT_AREA])})
    return out


def analyse(rgba, min_px=6):
    """Returns (colors as premultiplied RGBA, index of the transparent color or -1, regions in
    stacking order bottom to top, background color index or -1, labels, second, t)."""
    a = rgba[:, :, 3:4].astype(np.float32)
    pm = np.concatenate([rgba[:, :, :3].astype(np.float32) * a / 255, a], axis=2)
    k3 = np.ones((3, 3), np.uint8)
    spread = np.max([cv2.dilate(pm[:, :, c], k3) - cv2.erode(pm[:, :, c], k3) for c in range(4)], axis=0)
    core = spread < UNIFORM
    cols = palette(pm, core)
    lab, sec, t = label(pm, core, cols)
    K = len(cols)
    clear = int(np.argmin(cols[:, 3])) if cols[:, 3].min() < 128 else -1
    comps = components(lab, K, min_px)
    # background: the region that covers most of the image border
    border = np.zeros(lab.shape, bool); border[0, :] = border[-1, :] = border[:, 0] = border[:, -1] = True
    nb = border.sum(); bgi, best = -1, 0.5 * nb
    for i, c in enumerate(comps):
        s = (c['mask'] & border).sum()
        if s > best: bgi, best = i, s
    background = -1
    if bgi >= 0:
        background = comps[bgi]['color']; comps.pop(bgi)
        if background == clear: background = -1
    comps = [c for c in comps if c['color'] != clear]
    for c in comps:   # area enclosed by the outer edge: an enclosing region is always larger
        cs, _ = cv2.findContours(c['mask'].astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        c['filled'] = sum(cv2.contourArea(x) for x in cs) + c['area'] * 1e-6
    comps.sort(key=lambda c: -c['filled'])
    return cols, clear, comps, background, lab, sec, t


def layer_coverage(i, comps, lab, sec, t):
    """Soft coverage (0..1) of region i's shape: itself plus every region above that it touches."""
    U = comps[i]['mask'].copy()
    for c in comps[i + 1:]: U |= c['mask']
    n, cc = cv2.connectedComponents(U.astype(np.uint8), connectivity=8)
    ys, xs = np.nonzero(comps[i]['mask'])
    M = cc == cc[ys[0], xs[0]]
    k3 = np.ones((3, 3), np.uint8)
    sec_in = np.zeros(M.shape, bool)
    for b in np.unique(lab[M]):
        sec_in |= (cv2.dilate((M & (lab == b)).astype(np.uint8), k3) > 0) & (sec == b)
    return M * (1 - t) + sec_in * t
