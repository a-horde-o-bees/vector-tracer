"""Trace a raster logo into smooth vector outlines with few points.

Pipeline
  1. mask     - pick the ink (alpha, or dark pixels), upscale, lightly blur, threshold
  2. contours - outline every shape and cut-out, resampled evenly and denoised
  3. corners  - where two sides of the outline cross, sharp or rounded as measured (see junctions)
  4. fit      - per shape, the best outline for every point count (see ShapeFit)

Choosing how many points each shape keeps is left to sweep.py and the explorer page.
"""
from dataclasses import dataclass, field
import math
import numpy as np
import cv2
from PIL import Image

UPSCALE = 4          # work at 4x source resolution so edges are sub-pixel accurate
STEP = 0.5           # contour sample spacing, source px


@dataclass
class Source:
    path: str
    ink: np.ndarray          # 0..255 coverage, cropped, source resolution
    height: float            # ink bounding-box height, source px (the size unit)
    width: float
    view_w: float            # cropped canvas size, source px
    view_h: float
    contours: list = field(default_factory=list)   # list of Contour
    rgba: np.ndarray = None  # cropped source image, uint8 RGBA
    palette: list = field(default_factory=list)    # detected colors, '#rrggbb'
    background: int = -1     # palette index of the background color, or -1 for transparent
    noise: float = 0.15      # edge roughness of the trace, px (see noise_floor)


@dataclass
class Contour:
    p: np.ndarray            # (n, 2) evenly spaced closed outline, source px, no repeat
    corners: list            # indices of sharp corners
    tin: dict                # corner index -> arriving tangent
    tout: dict               # corner index -> leaving tangent
    area: float
    parent: int = -1         # index of the shape this one sits directly inside, or -1
    depth: int = 0           # 0 = outermost; odd depths are cut-outs of the ink
    fill: int = -1           # index into Source.palette, or -1 for no fill (transparent)
    hidden: str = ''        # why this shape is left out of the result ('small'), or '' if shown
    lines: list = field(default_factory=list)   # straight runs: (start index, end index, dx, dy)
    z: int = 0               # paint order: lower is painted first (underneath)
    ell: dict = None         # set when the outline is a circle or an ellipse (see _ellipse)
    cand: list = field(default_factory=list)    # sample indices where a point may sit
    junc: list = field(default_factory=list)    # corners as crossings of their two sides (see junctions)


# ---------------------------------------------------------------- loading
def load(path, channel='auto', blur=0.001, corner_angle=50.0, min_area=0.00003):
    """channel 'auto': an image with one flat color on transparency is traced as ink; anything
    with more colors is traced as stacked color regions. 'alpha' or 'dark' force the ink trace
    (ink = opaque pixels, or dark pixels)."""
    rgba8 = np.array(Image.open(path).convert('RGBA'))
    if channel == 'auto':
        from . import regions
        an = regions.analyse(rgba8)
        cols, clear = an[0], an[1]
        if not (clear >= 0 and (cols[:, 3] >= 128).sum() == 1) and len(an[2]):
            return _finish(_load_regions(path, rgba8, an, blur, corner_angle, min_area))
    return _finish(_load_ink(path, channel, blur, corner_angle, min_area))


def _finish(src):
    src.noise = noise_floor(src)
    for ct in src.contours:
        if not ct.ell: ct.junc = junctions(ct.p, ct.corners, ct.lines, src.noise)
    return src


def _load_regions(path, rgba8, an, blur, corner_angle, min_area):
    from . import regions
    cols, clear, comps, background, lab, sec, t = an
    H, W = lab.shape
    fg = np.zeros((H, W), bool)
    for c in comps: fg |= c['mask']
    ys, xs = np.nonzero(fg)
    h = ys.max() - ys.min() + 1; w = xs.max() - xs.min() + 1
    if background < 0:      # transparent surround: crop to the artwork, with a margin
        pad = int(round(0.025 * max(h, w))) + 2
        y0, y1 = max(ys.min() - pad, 0), min(ys.max() + pad + 1, H)
        x0, x1 = max(xs.min() - pad, 0), min(xs.max() + pad + 1, W)
    else:
        y0, y1, x0, x1 = 0, H, 0, W
    src = Source(path, (fg[y0:y1, x0:x1] * 255).astype(np.uint8), float(h), float(w), float(x1 - x0), float(y1 - y0))
    src.rgba = rgba8[y0:y1, x0:x1]
    def hexof(k):
        c = cols[k]; a = max(c[3], 1.0)
        return '#%02x%02x%02x' % tuple(int(round(min(255, v * 255 / a))) for v in c[:3])
    pal = {}
    def pidx(k):
        if k not in pal: pal[k] = len(src.palette); src.palette.append(hexof(k))
        return pal[k]
    amin = min_area * h * h
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (UPSCALE + 1, UPSCALE + 1))
    shapes = []
    for z, comp in enumerate(comps):
        cov = regions.layer_coverage(z, comps, lab, sec, t)
        yy, xx = np.nonzero(cov > 0)
        by0, by1 = max(yy.min() - 4, 0), min(yy.max() + 5, H); bx0, bx1 = max(xx.min() - 4, 0), min(xx.max() + 5, W)
        c8 = np.zeros((by1 - by0 + 8, bx1 - bx0 + 8), np.uint8)      # zero margin so edges at the image border close
        c8[4:-4, 4:-4] = np.round(cov[by0:by1, bx0:bx1] * 255)
        big = cv2.resize(c8, None, fx=UPSCALE, fy=UPSCALE, interpolation=cv2.INTER_CUBIC)
        sig = blur * h * UPSCALE
        if sig > 0: big = cv2.GaussianBlur(big, (0, 0), sig)
        m = (big >= 128).astype(np.uint8)
        m = cv2.morphologyEx(cv2.morphologyEx(m, cv2.MORPH_OPEN, k), cv2.MORPH_CLOSE, k)
        cs, hier = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        made = {}
        for j in sorted(range(len(cs)), key=lambda j: hier[0][j][3] >= 0):      # outers first
            c = cs[j]; ca = cv2.contourArea(c); par = hier[0][j][3]
            if ca < 4 * UPSCALE * UPSCALE or len(c) < 16 * UPSCALE or (par >= 0 and par not in made): continue
            pts = (c.reshape(-1, 2).astype(float) + 0.5) / UPSCALE + (bx0 - 4 - x0, by0 - 4 - y0)
            p = np.round(_smooth(_resample(pts), 0.6 / STEP), 2)
            cor, tin, tout = _corners(p, corner_angle)
            ct = Contour(p, cor, tin, tout, ca / UPSCALE**2, hidden='small' if ca / UPSCALE**2 < amin else '',
                         lines=[], z=z, depth=0 if par < 0 else 1, fill=pidx(comp['color']) if par < 0 else -1)
            ct.ell = _ellipse(p, cor, [])
            if not ct.ell: ct.lines = _lines(p, cor)
            ct.cand = candidates(p, cor, ct.lines)
            ct._parent = made.get(par); made[j] = ct; shapes.append(ct)
    band = 0.05 * h
    shapes.sort(key=lambda ct: (round(ct.p[:, 1].min() / band), ct.p[:, 0].min()))
    index = {id(ct): i for i, ct in enumerate(shapes)}
    for ct in shapes:
        ct.parent = index[id(ct._parent)] if ct._parent is not None else -1; del ct._parent
    src.contours = shapes
    if background >= 0: src.background = pidx(background)
    return src


def _load_ink(path, channel, blur, corner_angle, min_area):
    """blur: pre-smoothing sigma as a fraction of artwork height.
    min_area: shapes smaller than this fraction of height squared are still traced but marked
    hidden ('small'), so the explorer can offer them; under 4 px^2 they are discarded."""
    im = Image.open(path)
    rgba = np.array(im.convert('RGBA')).astype(np.float32)
    a = rgba[:, :, 3]
    if channel == 'auto':
        channel = 'alpha' if (a < 250).mean() > 0.02 else 'dark'
    if channel == 'alpha':
        ink = a
    else:  # dark ink on light ground
        lum = rgba[:, :, :3] @ np.array([0.299, 0.587, 0.114], np.float32)
        ink = (255 - lum) * (a / 255)
    on = ink >= 128
    if not on.any():
        raise ValueError('no ink found')
    ys, xs = np.nonzero(on)
    h = ys.max() - ys.min() + 1; w = xs.max() - xs.min() + 1
    pad = int(round(0.025 * max(h, w))) + 2
    y0, y1 = max(ys.min() - pad, 0), min(ys.max() + pad + 1, ink.shape[0])
    x0, x1 = max(xs.min() - pad, 0), min(xs.max() + pad + 1, ink.shape[1])
    ink = ink[y0:y1, x0:x1]
    src = Source(path, ink.astype(np.uint8), float(h), float(w), float(x1 - x0), float(y1 - y0))
    src.rgba = rgba[y0:y1, x0:x1].astype(np.uint8)

    big = cv2.resize(ink, None, fx=UPSCALE, fy=UPSCALE, interpolation=cv2.INTER_CUBIC)
    sig = blur * h * UPSCALE
    if sig > 0:
        big = cv2.GaussianBlur(big, (0, 0), sig)
    m = (big >= 128).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (UPSCALE + 1, UPSCALE + 1))
    m = cv2.morphologyEx(cv2.morphologyEx(m, cv2.MORPH_OPEN, k), cv2.MORPH_CLOSE, k)
    cs, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    amin = min_area * h * h * UPSCALE * UPSCALE
    for c in cs:
        ca = cv2.contourArea(c)
        if ca < 4 * UPSCALE * UPSCALE or len(c) < 16 * UPSCALE:
            continue
        # pixel-centre contour -> pixel-edge (half a hi-res pixel outward is negligible)
        pts = (c.reshape(-1, 2).astype(float) + 0.5) / UPSCALE
        p = _smooth(_resample(pts), 0.6 / STEP)
        p = np.round(p, 2)                                   # same precision the explorer page gets
        cor, tin, tout = _corners(p, corner_angle)
        src.contours.append(Contour(p, cor, tin, tout, ca / UPSCALE**2, hidden='small' if ca < amin else '',
                                    lines=[]))
        ct = src.contours[-1]; ct.ell = _ellipse(p, cor, [])
        if not ct.ell: ct.lines = _lines(p, cor)
        ct.cand = candidates(p, cor, ct.lines)
    # stable reading order (top to bottom in bands, then left to right) so shape numbers mean something
    band = 0.05 * h
    src.contours.sort(key=lambda ct: (round(ct.p[:, 1].min() / band), ct.p[:, 0].min()))
    _nest(src)
    for c in src.contours: c.z = c.depth
    _detect_colors(src, background=None if channel == 'alpha' else 'auto')
    return src


def _nest(src):
    """parent = the smallest shape that contains this one."""
    cs = src.contours
    polys = [c.p.astype(np.float32).reshape(-1, 1, 2) for c in cs]
    for i, c in enumerate(cs):
        x, y = float(c.p[0, 0]), float(c.p[0, 1]); best = -1
        for j, d in enumerate(cs):
            if j != i and d.area > c.area and cv2.pointPolygonTest(polys[j], (x, y), False) > 0:
                if best < 0 or d.area < cs[best].area:
                    best = j
        c.parent = best
    for c in cs:
        d, q = 0, c
        while q.parent >= 0:
            d += 1; q = cs[q.parent]
        c.depth = d


def _lab(rgb):
    return cv2.cvtColor(np.float32(rgb).reshape(1, -1, 3) / 255, cv2.COLOR_RGB2LAB).reshape(-1, 3)


def _detect_colors(src, background=None, merge=10.0):
    """Average source color inside each shape (excluding the shapes nested in it). Shapes that
    are mostly transparent, or match the paper color of an image without transparency, get no
    fill. Colors closer than `merge` (CIE Lab distance) share one palette entry."""
    cs = src.contours; H, W = src.rgba.shape[:2]
    rgb = src.rgba[:, :, :3].astype(np.float32); al = src.rgba[:, :, 3].astype(np.float32) / 255
    poly = [np.round(c.p).astype(np.int32) for c in cs]
    bg = None
    if background == 'auto':
        off = src.ink < 128
        bg = np.median(rgb[off], axis=0) if off.any() else None
    means = []
    for i, c in enumerate(cs):
        m = np.zeros((H, W), np.uint8); cv2.fillPoly(m, [poly[i]], 1)
        for j, d in enumerate(cs):
            if d.parent == i: cv2.fillPoly(m, [poly[j]], 0)
        e = cv2.erode(m, np.ones((3, 3), np.uint8))
        m = (e if e.sum() >= 4 else m).astype(bool)
        if c.hidden or not m.any() or al[m].mean() < 0.5:
            means.append(None); continue
        col = (rgb[m] * al[m][:, None]).sum(0) / al[m].sum()
        if bg is not None and np.linalg.norm(_lab(col)[0] - _lab(bg)[0]) < merge:
            means.append(None); continue
        means.append(col)
    groups = []   # [lab centre, [shape indices]]
    for i in sorted(range(len(cs)), key=lambda i: -cs[i].area):
        if means[i] is None: continue
        L = _lab(means[i])[0]
        for g in groups:
            if np.linalg.norm(g[0] - L) < merge:
                g[1].append(i); break
        else:
            groups.append([L, [i]])
    src.palette = []
    for gi, (_, idx) in enumerate(groups):
        w = np.array([cs[i].area for i in idx]); col = (np.array([means[i] for i in idx]) * w[:, None]).sum(0) / w.sum()
        src.palette.append('#%02x%02x%02x' % tuple(int(round(v)) for v in col))
        for i in idx: cs[i].fill = gi
    if bg is not None:   # an image without transparency: its paper color is the background
        src.palette.append('#%02x%02x%02x' % tuple(int(round(v)) for v in bg))
        src.background = len(src.palette) - 1


ELL_TOL = 0.4      # an outline is an ellipse if it stays within this of the fitted one, px


def _ellipse(p, corners, lines):
    """A circle or ellipse matching the whole outline, or None. Geometry is rounded to 2
    decimals, with the two ends of the first axis worked out here so every writer agrees."""
    if len(corners) or len(lines) or len(p) < 24: return None
    (cx, cy), (d1, d2), ang = cv2.fitEllipse(p.astype(np.float32))
    a, b = d1 / 2, d2 / 2
    if not np.isfinite([cx, cy, a, b, ang]).all() or min(a, b) < 2.5: return None
    th = np.radians(ang); c, s_ = np.cos(th), np.sin(th)
    dx, dy = p[:, 0] - cx, p[:, 1] - cy
    ux, uy = dx * c + dy * s_, -dx * s_ + dy * c
    rho = np.sqrt((ux / a)**2 + (uy / b)**2); r = np.hypot(ux, uy)
    dist = np.abs(r - r / np.maximum(rho, 1e-9))
    if dist.max() > ELL_TOL: return None
    if abs(a - b) <= 0.3: a = b = (a + b) / 2; ang = 0.0
    r2 = lambda v: round(float(v), 2)
    cx, cy, a, b, ang = r2(cx), r2(cy), r2(a), r2(b), r2(ang)
    th = math.radians(ang)
    return {'cx': cx, 'cy': cy, 'rx': a, 'ry': b, 'rot': ang, 'circle': a == b,
            'x1': r2(cx + a * math.cos(th)), 'y1': r2(cy + a * math.sin(th)),
            'x2': r2(cx - a * math.cos(th)), 'y2': r2(cy - a * math.sin(th)),
            'rms': round(float(np.sqrt((dist**2).mean())), 3), 'mx': round(float(dist.max()), 3)}


LINE_TOL = 0.3     # a straight run stays within this of its chord, px
LINE_MIN = 4.0     # shortest straight run, px
LINE_EDGE = 0.15   # a run's ends are trimmed to where the outline leaves the line by this, px


def _lines(p, corners):
    """Straight runs of the outline, as (start, end, dx, dy) with a unit direction.

    A run counts only if the outline bends away sharply at BOTH ends (a letter stroke between
    two corners). A piece of a curve also stays close to its chord, but so do the pieces next to
    it, so it is left to the curve fitter. That comparison works at any size, which is why there
    is no need for a long minimum length."""
    n = len(p)
    if n * STEP < 3 * LINE_MIN: return []
    P = np.vstack([p, p, p])           # index i+n is sample i
    def dev(i, L):                     # max distance from the chord, for samples i..i+L (i may be negative)
        q = P[i + n:i + n + L + 1]; a, v = q[0], q[-1] - q[0]; ln = np.hypot(*v)
        if ln < 1e-9: return 9.0
        return float(np.abs((q[:, 0] - a[0]) * v[1] - (q[:, 1] - a[1]) * v[0]).max() / ln)
    lmin = int(LINE_MIN / STEP); lmax = n // 2
    reach = np.zeros(n, int)
    for i in range(n):
        if dev(i, lmin) >= LINE_TOL: continue
        lo, hi = lmin, lmax
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if dev(i, mid) < LINE_TOL: lo = mid
            else: hi = mid - 1
        reach[i] = lo
    used = np.zeros(n, bool); out = []
    for i in np.argsort(-reach, kind='stable'):
        L = int(reach[i])
        if L < lmin: break
        if used[(i + np.arange(L + 1)) % n].any(): continue
        e = max(int(3 / STEP), int(0.15 * L))
        # least-squares line through the middle, then trim the ends to where the outline leaves it
        m0, m1 = i + int(0.15 * L), i + int(0.85 * L)
        q = P[m0 + n:m1 + n + 1]; c = q.mean(0); _, _, vt = np.linalg.svd(q - c); d = vt[0]
        if d @ (q[-1] - q[0]) < 0: d = -d
        off = lambda k: abs((P[k + n, 0] - c[0]) * d[1] - (P[k + n, 1] - c[1]) * d[0])
        a, b = m0, m1
        while a > i - e and off(a - 1) < LINE_EDGE: a -= 1
        while b < i + L + e and off(b + 1) < LINE_EDGE: b += 1
        if (b - a) * STEP < LINE_MIN or used[(a + np.arange(b - a + 1)) % n].any(): continue
        # a line or a piece of a curve? Slide the same window half its length each way. Along a curve the
        # neighbouring windows bow about as much as this one; beside a real straight stroke they bow far more.
        Lt = b - a; s0 = dev(a, Lt); side = min(dev(a - Lt // 2, Lt), dev(a + Lt - Lt // 2, Lt))
        if side < LINE_TOL or s0 > 0.4 * side: continue
        used[(a + np.arange(b - a + 1)) % n] = True
        out.append([a % n, b % n, round(float(d[0]), 5), round(float(d[1]), 5)])
    # an end that lands next to a sharp corner belongs on the corner
    for ln in out:
        for j in (0, 1):
            for cnr in corners:
                if min((ln[j] - cnr) % n, (cnr - ln[j]) % n) <= 1: ln[j] = cnr
    return sorted((int(a), int(b), dx, dy) for a, b, dx, dy in out if a != b)


def _resample(c):
    c = np.vstack([c, c[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]
    s = np.arange(0, d[-1], STEP)
    return np.c_[np.interp(s, d, c[:, 0]), np.interp(s, d, c[:, 1])]


def _smooth(p, sig):
    r = int(3 * sig) + 1; t = np.arange(-r, r + 1); w = np.exp(-t**2 / (2 * sig**2)); w /= w.sum()
    pp = np.vstack([p[-r:], p, p[:r]])
    return np.c_[np.convolve(pp[:, 0], w, 'valid'), np.convolve(pp[:, 1], w, 'valid')]


def _unit(v):
    n = np.hypot(*v); return v / n if n > 1e-12 else v


def _corners(p, cang):
    n = len(p); k = max(2, int(1.5 / STEP))
    v1 = p - np.roll(p, k, 0); v2 = np.roll(p, -k, 0) - p
    ang = np.degrees(np.abs(np.arctan2(v1[:, 0]*v2[:, 1] - v1[:, 1]*v2[:, 0], (v1*v2).sum(1))))
    cor = [i for i in range(n) if ang[i] >= cang and ang[i] >= ang[(i-1) % n] and ang[i] >= ang[(i+1) % n]]
    # keep the sharpest of any corners closer than k samples
    cor.sort(key=lambda i: -ang[i]); keep = []
    for i in cor:
        if all(min((i - j) % n, (j - i) % n) > k for j in keep):
            keep.append(i)
    keep.sort()
    tin = {i: _unit(p[i] - p[(i - k) % n]) for i in keep}
    tout = {i: _unit(p[(i + k) % n] - p[i]) for i in keep}
    return keep, tin, tout


# ---------------------------------------------------------------- Schneider fitting
def _bez(c, t):
    t = t[:, None]; mt = 1 - t
    return mt**3*c[0] + 3*mt**2*t*c[1] + 3*mt*t**2*c[2] + t**3*c[3]
def _bez1(c, t):
    t = t[:, None]; mt = 1 - t
    return 3*mt**2*(c[1]-c[0]) + 6*mt*t*(c[2]-c[1]) + 3*t**2*(c[3]-c[2])
def _bez2(c, t):
    t = t[:, None]
    return 6*(1-t)*(c[2]-2*c[1]+c[0]) + 6*t*(c[3]-2*c[2]+c[1])
def _chord(p):
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]; return d / d[-1]
def _gen(p, u, t1, t2):
    a1 = t1[None] * (3*(1-u)**2*u)[:, None]; a2 = t2[None] * (3*(1-u)*u**2)[:, None]
    c00 = np.sum(a1*a1); c01 = np.sum(a1*a2); c11 = np.sum(a2*a2)
    tmp = p - _bez(np.array([p[0], p[0], p[-1], p[-1]]), u)
    x0 = np.sum(a1*tmp); x1 = np.sum(a2*tmp)
    det = c00*c11 - c01*c01; seg = np.hypot(*(p[-1]-p[0]))
    if abs(det) > 1e-12:
        al1 = (x0*c11 - x1*c01) / det; al2 = (c00*x1 - c01*x0) / det
    else:
        al1 = al2 = seg / 3
    if al1 < 1e-6*seg or al2 < 1e-6*seg or al1 > 2*seg or al2 > 2*seg:
        al1 = al2 = seg / 3
    return np.array([p[0], p[0] + t1*al1, p[-1] + t2*al2, p[-1]])
def _reparam(c, p, u):
    d = _bez(c, u) - p; d1 = _bez1(c, u); d2 = _bez2(c, u)
    num = (d*d1).sum(1); den = (d1*d1 + d*d2).sum(1)
    with np.errstate(divide='ignore', invalid='ignore'):
        nu = np.where(np.abs(den) > 1e-12, u - num/den, u)
    return np.clip(nu, 0, 1)
def _err(c, p, u):
    e = np.hypot(*(_bez(c, u) - p).T); i = int(np.argmax(e)); return e[i], i

def fit_cubic(p, t1, t2, tol):
    """Fewest cubics through p (open polyline) within tol, tangents t1 (out of start) and
    t2 (into end, pointing backward). Joins share tangents, so the result is smooth."""
    if len(p) > 6 and np.hypot(*(p[-1]-p[0])) < 1e-6:        # closed loop
        s = len(p) // 2; tc = _unit(p[s-1] - p[s+1])
        return fit_cubic(p[:s+1], t1, tc, tol) + fit_cubic(p[s:], -tc, t2, tol)
    if len(p) <= 3:
        d = np.hypot(*(p[-1]-p[0])) / 3
        return [np.array([p[0], p[0]+t1*d, p[-1]+t2*d, p[-1]])]
    u = _chord(p); c = _gen(p, u, t1, t2); e, s = _err(c, p, u)
    if e < tol: return [c]
    if e < tol * 4:
        for _ in range(20):
            u = _reparam(c, p, u); c = _gen(p, u, t1, t2); e, s = _err(c, p, u)
            if e < tol: return [c]
    s = min(max(s, 2), len(p) - 3)
    tc = _unit(p[s-1] - p[s+1])
    return fit_cubic(p[:s+1], t1, tc, tol) + fit_cubic(p[s:], -tc, t2, tol)


# ---------------------------------------------------------------- output
def _num(v, prec=2, minify=False):
    """A number as JavaScript would print it after rounding to prec decimals."""
    m = 10 ** prec; r = math.floor(float(v) * m + 0.5) / m
    t = str(int(r)) if r == int(r) else repr(r)
    if minify:
        if t.startswith('0.'): t = t[1:]
        elif t.startswith('-0.'): t = '-' + t[2:]
    return t


def _join(a, minify=False):
    if not minify: return ' '.join(a)
    return ''.join((' ' if i and v[0] != '-' else '') + v for i, v in enumerate(a))


def shape_d(segs, prec=2, minify=False):
    """segs: (cubic, ends at a sharp corner, is a straight line)."""
    n = lambda v: _num(v, prec, minify)
    if segs[0] == 'ell':       # a circle or ellipse: two half arcs
        e = segs[1]; arc = [n(e['rx']), n(e['ry']), n(e['rot']), '1', '0']
        return ('M' + _join([n(e['x1']), n(e['y1'])], minify) + 'A' + _join(arc + [n(e['x2']), n(e['y2'])], minify)
                + 'A' + _join(arc + [n(e['x1']), n(e['y1'])], minify) + 'Z')
    c0 = segs[0][0][0]
    d = ['M' + _join([n(c0[0]), n(c0[1])], minify)]
    for c, _, line in segs:
        d.append('L' + _join([n(c[3][0]), n(c[3][1])], minify) if line else 'C' + _join([n(v) for pt in c[1:] for v in pt], minify))
    return ''.join(d) + 'Z'


def paint_groups(src, fills, hidden, order, ids=False):
    """[(fill index, [shape indices], first shape index)] in paint order (z, nesting depth, index).
    A filled shape is painted with its unfilled direct children cut out of it; filled children
    are painted on top afterwards. Shapes with the same z and depth never overlap, so
    same-colored ones share a path unless shapes are named."""
    cs = src.contours; live = [i not in hidden for i in range(len(cs))]
    nofill = lambda j: fills[j] is None or fills[j] < 0
    out = []
    for i in sorted(range(len(cs)), key=lambda i: (order[i], cs[i].depth, i)):
        if not live[i] or nofill(i): continue
        members = [i] + [j for j, k in enumerate(cs) if k.parent == i and live[j] and nofill(j)]
        g = None if ids else next((g for g in out if g[3] == (order[i], cs[i].depth, fills[i])), None)
        if g: g[1].extend(members)
        else: out.append((fills[i], members, i, (order[i], cs[i].depth, fills[i])))
    return [(f, m, i) for f, m, i, _ in out]


EXPORT = {'crop': 'image', 'pad': 0, 'square': False, 'title': '', 'ids': False, 'prec': 2, 'minify': False, 'inherit': None}


def frame(src, fills, hidden, opts):
    """Export canvas (x, y, width, height): the source frame or a tight box around the filled
    shapes, plus padding, optionally square."""
    r2 = lambda v: math.floor(v * 100 + 0.5) / 100
    x0, y0, x1, y1 = 0.0, 0.0, r2(src.view_w), r2(src.view_h)
    L = [c for i, c in enumerate(src.contours) if i not in hidden and fills[i] is not None and fills[i] >= 0]
    if opts['crop'] == 'tight' and L:
        x0 = min(c.p[:, 0].min() for c in L); y0 = min(c.p[:, 1].min() for c in L)
        x1 = max(c.p[:, 0].max() for c in L); y1 = max(c.p[:, 1].max() for c in L)
    pad = opts['pad'] / 100 * max(x1 - x0, y1 - y0); x0 -= pad; y0 -= pad; x1 += pad; y1 += pad
    if opts['square']:
        w, h = x1 - x0, y1 - y0; sd = max(w, h); x0 -= (sd - w) / 2; y0 -= (sd - h) / 2; x1 = x0 + sd; y1 = y0 + sd
    return r2(x0), r2(y0), r2(x1 - x0), r2(y1 - y0)


def to_svg(src, fitted, fills=None, palette=None, title=None, hidden=None, background='auto', order=None, opacity=None, opts=None):
    """background: a palette index for a full-canvas rectangle behind everything, None for
    transparent, or 'auto' for the detected one. opts: export options (see EXPORT)."""
    cs = src.contours
    o = dict(EXPORT); o.update(opts or {})
    if title: o['title'] = title
    palette = src.palette if palette is None else palette
    opacity = [1.0] * len(palette) if opacity is None else opacity
    fills = [c.fill for c in cs] if fills is None else list(fills)
    order = [c.z for c in cs] if order is None else list(order)
    hidden = {i for i, c in enumerate(cs) if c.hidden} if hidden is None else set(hidden)
    if background == 'auto': background = src.background if src.background >= 0 else None
    esc = lambda t: str(t).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')
    def paint(f):
        hx = palette[f]; ok = len(hx) == 7 and hx[0] == '#' and all(ch in '0123456789abcdefABCDEF' for ch in hx[1:])
        col = 'currentColor' if o['inherit'] == f else hx if ok else '#000000'
        return f'fill="{col}"' + (f' fill-opacity="{_num(opacity[f])}"' if opacity[f] < 1 else '')
    nl = '' if o['minify'] else '\n'
    fx, fy, fw, fh = frame(src, fills, hidden, o); n = _num
    t = o['title'].strip()
    out = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{n(fx)} {n(fy)} {n(fw)} {n(fh)}" width="{n(fw)}" height="{n(fh)}"' + (f' role="img" aria-label="{esc(t)}"' if t else '') + f'>{nl}'
    if t: out += f'<title>{esc(t)}</title>{nl}'
    if background is not None and background >= 0:
        pos = '' if fx == 0 and fy == 0 else f'x="{n(fx)}" y="{n(fy)}" '
        out += f'<rect {pos}width="{n(fw)}" height="{n(fh)}" {paint(background)}/>{nl}'
    for f, members, first in paint_groups(src, fills, hidden, order, o['ids']):
        d = ''.join(shape_d(fitted[j], o['prec'], o['minify']) for j in members)
        out += '<path ' + (f'id="shape-{first + 1}" ' if o['ids'] else '') + f'{paint(f)} fill-rule="evenodd" d="{d}"/>{nl}'
    return out + f'</svg>{nl}'


def count(fitted):
    return sum(len(s) for s in fitted)


# ---------------------------------------------------------------- fitting
# For each shape, the best outline with k points is found from scratch for every k:
#   1. candidates - places a point may sit: every 1 px where the outline bends, sparser where it
#                   is gentle, plus every corner, stroke end and inflection. None of these is
#                   forced; only pins are
#   2. segments   - the error of joining each pair of candidates with one piece, a straight line
#                   where that fits at least as well as a curve; handle directions follow the
#                   outline (or the stroke, next to a straight stroke)
#   3. counts     - dynamic programming over those segment errors gives, for every k at once, the
#                   set of k points with the least total error. No count builds on another, so
#                   adding a point is free to move all the others.
# Error is the mismatch between piece and outline weighted by its thickness (squared distance
# summed along the edge), so a hairline sliver costs almost nothing and a thick scoop a lot.
KT = max(2, int(1.5 / STEP))   # half-window for a tangent, in samples
KLIM = 300                     # most points considered for one shape
PRUNE = 40                     # a single piece further off than PRUNE x noise is never used
WIN = 32                       # noise is measured on pieces this many samples long (16 px)
POLISH = (1, -1, 2, -2)        # sample steps tried when nudging a point off the candidate grid


def _tangents(p, w):
    n = len(p)
    return np.array([_unit(p[(i + w) % n] - p[(i - w) % n]) for i in range(n)])


def _fit_sq(q, t1, t2, iters=6):
    """One cubic with fixed end tangents. Returns (cubic, squared error, largest shift px)."""
    if len(q) < 3:
        d = np.hypot(*(q[-1] - q[0])) / 3
        return np.array([q[0], q[0] + t1 * d, q[-1] + t2 * d, q[-1]]), 0.0, 0.0
    u = _chord(q); c = _gen(q, u, t1, t2)
    for _ in range(iters):
        u = _reparam(c, q, u); c = _gen(q, u, t1, t2)
    e = np.hypot(*(_bez(c, u) - q).T)
    # and back: a curve that loops away between outline samples is penalised too
    cs = _bez(c, np.linspace(0, 1, 48))
    step = max(1, len(q) // 400); qq = q[::step]
    back = np.sqrt(((cs[:, None, :] - qq[None, :, :])**2).sum(-1).min(1))
    back = np.maximum(back - (step * STEP if step > 1 else 0), 0)
    L = np.hypot(*np.diff(cs, axis=0).T).sum()
    return c, float((e**2).sum() * STEP + (back**2).sum() * L / 48), float(max(e.max(), back.max()))


def candidates(p, corners, lines):
    """Sample indices where a point may sit."""
    n = len(p); w = 6
    a = p - np.roll(p, w, 0); b = np.roll(p, -w, 0) - p
    dot = (a * b).sum(1); la = np.hypot(a[:, 0], a[:, 1]) * np.hypot(b[:, 0], b[:, 1])
    detail = dot < 0.9781476 * la                      # turns more than 12 degrees over +-3 px
    G = int(min(16, max(4, 2 * round(n * STEP / 400))))
    out = set(); i = 0
    while i < n:
        out.add(i); i += 2 if detail[i] else G
    # inflections: where the outline changes from bending one way to bending the other. Measured over
    # +-8 px so pixel noise on a straight edge does not count, and only next to a real bend.
    w2 = 16; a2 = p - np.roll(p, w2, 0); b2 = np.roll(p, -w2, 0) - p
    cr = a2[:, 0] * b2[:, 1] - a2[:, 1] * b2[:, 0]; l2 = np.hypot(a2[:, 0], a2[:, 1]) * np.hypot(b2[:, 0], b2[:, 1])
    bend = np.abs(cr) > 0.1045 * l2                    # more than 6 degrees over +-8 px
    for i in range(n):
        if cr[i - 1] * cr[i] < 0 and bend[(i - w2) % n] and bend[(i + w2) % n]: out.add(i)
    keep = set(int(c) for c in corners) | {int(v) for l in lines for v in l[:2]}
    out = {i for i in out if all(min((i - c) % n, (c - i) % n) > 1 for c in keep)} | keep
    if len(out) < 4: out |= {0, n // 4, n // 2, 3 * n // 4}
    return sorted(out)


# ---- corners as crossings
# A corner is where two sides meet. Each side is laid over the outline away from the corner (the straight
# run next to it, or a parabola through the nearby samples), both are extended, and the corner sits where
# they cross. The outline's own tip is never used for this: tracing always rounds it off.
# A radius is then fitted to the rounding actually found between the sides:
#   sharp   - no more rounding than the trace alone gives a sharp corner
#   rounded - a real fillet
# That is only the starting choice: every corner can be drawn either way (see ShapeFit).
#   drawn sharp   - one point, at the crossing; the rounded-off samples are put back on the two sides
#   drawn rounded - two points, one on each side where the rounding leaves it, with the rounding as one curve
BLUNT = 1.3      # radius the trace gives a sharp right angle, px (measured on drawn test shapes)
SHARP = 1.3      # a corner is sharp if its radius is within SHARP x what the trace alone would give it
JUNC_TURN = 25.0     # two straight runs meet in a corner if their directions differ by at least this, degrees
JUNC_GAP = 60.0      # ...and the bend between them is no longer than this, px


def _blunt(phi):
    """Radius the trace alone gives a sharp corner of interior angle phi."""
    return min(1.5, max(0.5, BLUNT * math.tan(phi / 2) ** 0.7))


class _Side:
    """One side of a corner as y = k0 + k1 x + k2 x^2 in its own frame; x grows toward the corner."""
    def __init__(self, q=None, line=None, end=None, length=0.0):
        if line is not None:
            self.o = np.array(line[0], float); self.ex = _unit(np.array(line[1], float)); self.k = (0.0, 0.0, 0.0)
            self.ey = np.array([-self.ex[1], self.ex[0]]); self.x1 = float((end - self.o) @ self.ex); self.res = 0.0
            self.length = length; self.line = True; return
        self.o = q[-1].copy(); self.ex = _unit(q[-1] - q[0]); self.ey = np.array([-self.ex[1], self.ex[0]])
        x = (q - self.o) @ self.ex; y = (q - self.o) @ self.ey
        deg = 2 if len(q) >= 12 else 1
        co = np.polyfit(x, y, deg); self.k = (float(co[-1]), float(co[-2]), float(co[-3]) if deg == 2 else 0.0)
        self.x1 = 0.0; self.res = float(np.sqrt(np.mean((np.polyval(co, x) - y)**2)))
        self.length = (len(q) - 1) * STEP; self.line = False
    def y(self, x): return self.k[0] + self.k[1] * x + self.k[2] * x * x
    def at(self, x): return self.o + np.multiply.outer(x, self.ex) + np.multiply.outer(self.y(x), self.ey)
    def dir(self, x): return _unit(self.ex + (self.k[1] + 2 * self.k[2] * x) * self.ey)
    def xy(self, pts): return (pts - self.o) @ self.ex, (pts - self.o) @ self.ey


def _cross(A, B, reach):
    """Where the two sides, extended toward the corner, first cross: (point, x on A, x on B) or None."""
    if A.line and B.line:
        den = A.ex[0] * B.ex[1] - A.ex[1] * B.ex[0]
        if abs(den) < 1e-9: return None
        w = B.o - A.o; xa = (w[0] * B.ex[1] - w[1] * B.ex[0]) / den; xb = (w[0] * A.ex[1] - w[1] * A.ex[0]) / den
        return A.o + xa * A.ex, float(xa), float(xb)
    h = 0.05; m = int((reach + 1) / h) + 1
    xa = A.x1 - 1.0 + np.arange(m) * h; xb = B.x1 - 1.0 + np.arange(m) * h; pa = A.at(xa); pb = B.at(xb)
    a0 = pa[:-1, None, :]; r = pa[1:, None, :] - a0; b0 = pb[None, :-1, :]; s = pb[None, 1:, :] - b0
    den = r[..., 0] * s[..., 1] - r[..., 1] * s[..., 0]; w = b0 - a0
    with np.errstate(divide='ignore', invalid='ignore'):
        t = (w[..., 0] * s[..., 1] - w[..., 1] * s[..., 0]) / den; u = (w[..., 0] * r[..., 1] - w[..., 1] * r[..., 0]) / den
    ok = (np.abs(den) > 1e-12) & (t >= 0) & (t <= 1) & (u >= 0) & (u <= 1)
    if not ok.any(): return None
    ij = np.argwhere(ok); i, j = ij[np.argmin(ij.sum(1))]
    return a0[i, 0] + t[i, j] * r[i, 0], float(xa[i] + t[i, j] * h), float(xb[j] + u[i, j] * h)


def _fillet(before, after, A, xa, B, xb, X, u, v, phi, rmax, ca, cb):
    """Radius of the rounding between two sides: (radius, rms distance from sides plus arc of the samples
    between the sides' ends: the last ca of before and the first cb of after)."""
    ax, ay = A.xy(before); bx, by = B.xy(after); da = np.abs(ay - A.y(ax)); db = np.abs(by - B.y(bx))
    bis = _unit(v - u); tn = math.tan(phi / 2); sn = math.sin(phi / 2); cnt = len(before) + len(after)
    def err(r, core=False):
        t = r / tn; C = X + bis * (r / sn)
        ea = np.where(ax <= xa - t, da, np.abs(np.hypot(*(before - C).T) - r))
        eb = np.where(bx <= xb - t, db, np.abs(np.hypot(*(after - C).T) - r))
        if core: return math.sqrt(float(((ea[len(ea) - ca:]**2).sum() + (eb[:cb]**2).sum()) / (ca + cb)))
        return float(((ea**2).sum() + (eb**2).sum()) / cnt)
    rs = np.linspace(0, rmax, 81); es = [err(r) for r in rs]; i = int(np.argmin(es))
    fine = np.linspace(rs[max(i - 1, 0)], rs[min(i + 1, 80)], 41); ef = [err(r) for r in fine]; j = int(np.argmin(ef))
    return float(fine[j]), err(float(fine[j]), True)


def junctions(p, corners, lines, noise):
    """Corners of one outline as crossings of their sides. Each is a dict:
    m (sample index), x, y (the crossing), u, v (directions arriving and leaving), r (fitted radius),
    sharp (no more rounded than the trace makes a sharp corner), c (the detected corner it replaces, or -1),
    la, lb (index of the straight run on each side, or -1),
    ka, sa, da: the first sample on the arriving side is ka samples before m; sa are positions on that side
                for that sample and the ones before it, da the side's direction at each
    kb, sb, db: the same for the leaving side, going forward
    one (a single curve can follow the rounding)
    zp: for a sharp corner, the samples between (m - ka, m + kb), spread along the two sides to the crossing."""
    n = len(p); out = []
    if n * STEP < 12: return out
    def ls(a, b):
        L = (b - a) % n; q = p[(a + np.arange(int(0.15 * L), int(0.85 * L) + 1)) % n]; return q.mean(0)
    runs = [(int(a), int(b), ls(a, b), np.array([dx, dy], float)) for a, b, dx, dy in lines]
    spots = []; used = set()
    if len(runs) >= 2:
        for i in range(len(runs)):
            j = (i + 1) % len(runs); b, a2 = runs[i][1], runs[j][0]; gap = (a2 - b) % n
            turn = math.degrees(math.acos(max(-1.0, min(1.0, float(runs[i][3] @ runs[j][3])))))
            if turn < JUNC_TURN or gap * STEP > min(JUNC_GAP, 0.25 * n * STEP): continue
            inside = [c for c in corners if (c - b) % n <= gap]
            if len(inside) > 1: continue
            m = inside[0] if inside else None
            if m is None:       # the bend's middle: the sample nearest to where the two strokes cross
                A = _Side(line=(runs[i][2], runs[i][3]), end=p[b]); B = _Side(line=(runs[j][2], -runs[j][3]), end=p[a2]); cr = _cross(A, B, 0)
                if cr is None: continue
                idx = (b + np.arange(gap + 1)) % n; m = int(idx[np.argmin(np.hypot(*(p[idx] - cr[0]).T))])
            spots.append((m, i, j)); used |= set(inside)
    for c in corners:
        if c in used: continue
        ra = next((i for i, r in enumerate(runs) if (c - r[1]) % n <= 6), -1)
        rb = next((i for i, r in enumerate(runs) if (r[0] - c) % n <= 6), -1)
        if ra >= 0 and ra == rb: continue
        spots.append((int(c), ra, rb))
    others = sorted(set(int(c) for c in corners) | {s[0] for s in spots})
    for m, ra, rb in sorted(spots):
        c0 = m if m in corners else -1
        room = [min([(m - o) % n for o in others if o != m] or [n]), min([(o - m) % n for o in others if o != m] or [n])]
        def side(run, sgn, g):
            if run >= 0:
                a, b, c0, d = runs[run]
                return _Side(line=(c0, d if sgn < 0 else -d), end=p[b if sgn < 0 else a], length=((b - a) % n) * STEP)
            lim = min(60, room[0 if sgn < 0 else 1] - g - 2, n // 3); W = 10; best = None
            while W <= lim:
                s = _Side(p[(m + sgn * (g + np.arange(W, -1, -1))) % n])
                if best is not None and s.res > max(1.5 * noise, 1.3 * best.res): break
                best = s; W += 6
            return best
        g = 4; J = None
        for _ in range(4):
            A = side(ra, -1, g); B = side(rb, +1, g)
            if A is None or B is None: J = None; break
            gA = (m - runs[ra][1]) % n if ra >= 0 else g; gB = (runs[rb][0] - m) % n if rb >= 0 else g
            cr = _cross(A, B, 12.0)
            if cr is None: J = None; break
            X, xa, xb = cr; u = A.dir(xa); v = -B.dir(xb)
            phi = math.acos(max(-1.0, min(1.0, float(-u @ v))))
            if phi < math.radians(3) or phi > math.radians(180 - JUNC_TURN) or xa < A.x1 - 1 or xb < B.x1 - 1: J = None; break
            Z = int(min(max(gA, gB) + 16, n // 4))
            # the corner's own sample is the one nearest the crossing (a rounded tip's middle)
            near = (m + np.arange(-max(gA, 6), max(gB, 6) + 1)) % n; m2 = int(near[np.argmin(np.hypot(*(p[near] - X).T))])
            gA += (m2 - m + n // 2) % n - n // 2; gB -= (m2 - m + n // 2) % n - n // 2
            if gA < 1 or gB < 1: J = None; break
            before = p[(m2 - np.arange(Z, 0, -1)) % n]; after = p[(m2 + np.arange(1, Z + 1)) % n]
            r, res = _fillet(before, after, A, xa, B, xb, X, u, v, phi, Z * STEP * math.tan(phi / 2), min(gA, Z), min(gB, Z))
            t = r / math.tan(phi / 2)
            A.far = ((m2 - runs[ra][0]) % n) // 2 if ra >= 0 else gA + int(A.length / STEP)
            B.far = ((runs[rb][1] - m2) % n) // 2 if rb >= 0 else gB + int(B.length / STEP)
            J = dict(X=X, u=u, v=v, r=r, res=res, t=t, phi=phi, A=A, B=B, xa=xa, xb=xb, Z=Z, m=m2)
            g2 = int(min(16, max(4, math.ceil(1.3 * t / STEP) + 1)))
            if (ra >= 0 and rb >= 0) or g2 == g: break
            g = g2
        if J is None: continue
        A, B, X, r, t, Z, m = J['A'], J['B'], J['X'], J['r'], J['t'], J['Z'], J['m']
        # a corner, not a long gentle bend between two strokes, and the sides-plus-arc picture has to hold
        if t > 0.5 * min(A.length, B.length) or J['res'] > max(1.75 * noise, 0.06 * r): continue
        # where the outline leaves each side: walking away from the corner, the first sample back on it
        # (kept near where a fillet of the fitted radius would leave it: strokes wobble a little on their own)
        tol = max(0.15, noise); dv = []; k0 = max(1, math.ceil(t / STEP) - 1); k1 = math.ceil(1.5 * t / STEP) + 2
        for S, xc, sgn in ((A, J['xa'], -1), (B, J['xb'], 1)):
            idx = (m + sgn * np.arange(1, Z + 1)) % n; x, y = S.xy(p[idx]); on = (np.abs(y - S.y(x)) <= tol) & (x <= xc)
            k = next((i for i in range(len(on) - 3) if on[i:i + 4].all()), len(on))
            dv.append(int(min(max(k + 1, k0), k1)))
        kA, kB = dv                                         # samples from the corner to the first one on each side
        # a fillet may leave each side there or a little further out: points placed on the side itself
        def along(S, xc, sgn, k0):
            reach = min(int(min(max(round(0.5 * t / STEP), 2), 8)), S.far - k0)
            if reach < 0: return None
            idx = (m + sgn * (k0 + np.arange(reach + 1))) % n; x = np.minimum(S.xy(p[idx])[0], xc)
            pos = np.round(S.at(x), 2); d = np.array([S.dir(v) for v in x]) * (-sgn)
            return idx, pos, d
        sA = along(A, J['xa'], -1, kA); sB = along(B, J['xb'], 1, kB)
        if sA is None or sB is None: continue
        ia, pa, da = sA; ib, pb, db = sB
        # for a sharp corner: the samples between, spread evenly along the two sides up to the crossing
        xa0 = float(A.xy(pa[0])[0]); xb0 = float(B.xy(pb[0])[0])
        za = A.at(xa0 + (J['xa'] - xa0) * np.arange(1, kA) / kA); zb = B.at(J['xb'] + (xb0 - J['xb']) * np.arange(1, kB) / kB)
        zp = np.round(np.vstack([za.reshape(-1, 2), X[None, :], zb.reshape(-1, 2)]), 2)
        r5 = lambda w: [round(float(w[0]), 5), round(float(w[1]), 5)]
        # can one curve between the two sides follow the rounding? If not, points inside it stay on offer
        q = p[(m - kA + np.arange(kA + kB + 1)) % n].copy(); q[0] = pa[0]; q[-1] = pb[0]
        one = _fit_sq(q, da[0], -db[0])[2] <= max(0.3, 2 * noise)
        out.append(dict(one=bool(one),
            m=int(m), x=round(float(X[0]), 2), y=round(float(X[1]), 2), u=r5(J['u']), v=r5(J['v']), r=round(float(r), 2),
            sharp=bool(r <= SHARP * _blunt(J['phi'])), c=int(c0), la=int(ra), lb=int(rb), ka=int(kA), kb=int(kB),
            sa=[[float(a), float(b)] for a, b in pa], da=[r5(w) for w in da], sb=[[float(a), float(b)] for a, b in pb], db=[r5(w) for w in db],
            zp=[[float(a), float(b)] for a, b in zp]))
    # corners whose reach runs into each other are left to the plain fitter
    bad = set()
    for i, a in enumerate(out):
        b = out[(i + 1) % len(out)]
        if len(out) > 1 and (b['m'] - a['m']) % n <= a['kb'] + len(a['sb']) + b['ka'] + len(b['sa']): bad |= {i, (i + 1) % len(out)}
    return [j for i, j in enumerate(out) if i not in bad]


def shape_noise(ct):
    """Edge roughness of one outline: plain 16 px curve pieces laid end to end, and the median of
    their RMS errors (pieces that happen to straddle a corner fit badly and are ignored that way)."""
    p = ct.p; n = len(p)
    if n < 3 * WIN: return None
    tg = _tangents(p, KT); v = []
    for a in range(0, n - WIN + 1, WIN):
        q = p[np.arange(a, a + WIN + 1) % n]
        v.append(np.sqrt(_fit_sq(q, tg[a], -tg[(a + WIN) % n])[1] / (WIN * STEP)))
    return float(np.median(v))


def noise_floor(src):
    """One number per image: the median edge roughness of its shapes."""
    v = [x for x in (shape_noise(c) for c in src.contours if not c.hidden) if x is not None]
    return float(np.median(v)) if v else 0.15


def corner_states(ct, corners=None):
    """How each corner of a shape is drawn: a list of booleans, True = sharp. corners: None or 'auto' (as
    measured), 'sharp', 'round', or one 's' or 'r' per corner (a string or a list)."""
    meas = [bool(j['sharp']) for j in ct.junc]
    if corners is None or corners == 'auto': return meas
    if corners == 'sharp': return [True] * len(meas)
    if corners == 'round': return [False] * len(meas)
    return [(corners[i] in ('s', True)) if i < len(corners) else meas[i] for i in range(len(meas))]


class ShapeFit:
    """Best outlines of one shape for every point count. pins: sample indices that must be points.
    corners: how each corner is drawn (see corner_states)."""
    def __init__(self, ct, noise, pins=(), corners=None):
        p = ct.p.copy(); n = len(p); self.p = p; self.n = n; self.perimeter = n * STEP; self.noise = noise
        self.corner = set(int(c) for c in ct.corners); self.pins = {int(i) % n for i in pins}
        self.fixed = set(self.pins)      # only pins and sharp corners are forced
        cand = set(int(c) for c in ct.cand); between = lambda a, b: {(a + o) % n for o in range(1, (b - a) % n)}
        # Corners are crossings of their two sides, each drawn one of two ways (the user's choice, not the fit's):
        #   sharp   - one point at the crossing; the rounded-off samples are put back on the sides
        #   rounded - a fillet between a point on each side, chosen from a few offered along it
        # Model points take position and handle directions from the sides, not from the traced samples.
        self.model = {}; self.apex = set(); self.role = {}; self.firstA = {}; self.lastB = {}; self.must = set(); pre = {}; post = {}; pts = 0
        self.states = corner_states(ct, corners)
        # a straight stroke between two corners is one piece: no points inside it, nor between it and a corner
        la = {j['la'] for j in ct.junc}; lb = {j['lb'] for j in ct.junc}
        for k, (a, b, _, _) in enumerate(ct.lines):
            if k in la and k in lb: cand -= between(a, b)
        for jid, j in enumerate(ct.junc):
            m = j['m']; ka, kb = j['ka'], j['kb']; sharp = self.states[jid]
            if j['c'] >= 0: self.corner.discard(j['c'])
            A = [(m - ka - o) % n for o in range(len(j['sa']))]; B = [(m + kb + o) % n for o in range(len(j['sb']))]
            if j['la'] >= 0 and (A[0] - ct.lines[j['la']][1]) % n < n // 2: cand -= between((ct.lines[j['la']][1] - 1) % n, A[0])
            if j['lb'] >= 0 and (ct.lines[j['lb']][0] - B[0]) % n < n // 2: cand -= between(B[0], (ct.lines[j['lb']][0] + 1) % n)
            if sharp:
                zp = np.array(j['zp']); p[(m - ka + 1 + np.arange(len(zp))) % n] = zp
                cand -= between(A[0], B[0]); cand.add(m); self.must.add(m); self.corner.add(m); self.apex.add(m)
                self.model[m] = (np.array([j['x'], j['y']]), np.array(j['u']), np.array(j['v']))
                if j['la'] >= 0: post.setdefault(j['la'], []).append(m)
                if j['lb'] >= 0: pre.setdefault(j['lb'], []).append(m)
            else:
                inner = between(A[0], B[0]); cand -= set(A) | set(B)
                if j['one']: cand -= inner                                # the fillet is one piece
                for i in cand & inner: self.role[i] = (jid, 'I')
                for I, S, Dr, tag in ((A, j['sa'], j['da'], 'A'), (B, j['sb'], j['db'], 'B')):
                    for o, i in enumerate(I):
                        self.model[i] = (np.array(S[o]), np.array(Dr[o]), np.array(Dr[o]))
                        if o % 2 == 0: cand.add(i); self.role[i] = (jid, tag)
                if j['la'] >= 0: post.setdefault(j['la'], []).extend(A)
                if j['lb'] >= 0: pre.setdefault(j['lb'], []).extend(B)
            pts += 1 if sharp else 2
        self.role = {i: r for i, r in self.role.items() if i in cand}
        for i, (jid, tag) in self.role.items():      # the offered points nearest the corner on the arriving side, furthest on the leaving side
            m = ct.junc[jid]['m']
            if tag == 'A' and (jid not in self.firstA or (m - i) % n < (m - self.firstA[jid]) % n): self.firstA[jid] = i
            if tag == 'B' and (jid not in self.lastB or (i - m) % n > (self.lastB[jid] - m) % n): self.lastB[jid] = i
        tg = _tangents(p, KT); self.tin = tg.copy(); self.tout = tg.copy()
        for c in self.corner:
            self.tin[c] = _unit(p[c] - p[(c - KT) % n]); self.tout[c] = _unit(p[(c + KT) % n] - p[c])
        self.runs = []
        for k, (a, b, dx, dy) in enumerate(ct.lines):      # along a straight stroke, handles follow the stroke
            L = (b - a) % n; d = np.array([dx, dy]); xs = (a + np.arange(L + 1)) % n
            self.tout[xs[:-1]] = d; self.tin[xs[1:]] = d
            if a not in self.corner: self.tin[a] = d
            if b not in self.corner: self.tout[b] = d
            # the stroke reaches on to the corners at its ends: a piece between any two points on it is a line
            out = lambda e: (e - a) % n > L
            s0 = max([(a - e) % n for e in pre.get(k, []) if out(e)] + [0]); e1 = max([(e - a) % n for e in post.get(k, []) if out(e)] + [L])
            self.runs.append((int(a), int(L), int((a - s0) % n), int(s0 + e1), set(pre.get(k, [])) | set(post.get(k, []))))
        for i, (xy, ti, to) in self.model.items(): self.tin[i] = ti; self.tout[i] = to
        ordinary = self.corner - self.apex
        self.struct = len((self.fixed - self.apex) | ordinary) + pts
        self.zone = set()        # samples a point may not be nudged into or out of
        for j in ct.junc:
            a = (j['m'] - j['ka'] - len(j['sa']) + 1) % n; self.zone |= {(a + o) % n for o in range(j['ka'] + len(j['sa']) + j['kb'] + len(j['sb']) - 1)}
        self.cs = sorted(cand | self.pins); self.N = len(self.cs)
        self.ref = {}
        self._table(); self._solve()

    def _span(self, a, b):
        L = (b - a) % self.n or self.n
        q = self.p[(np.arange(a, a + L + 1)) % self.n]
        if a in self.model or b in self.model:
            q = q.copy()
            if a in self.model: q[0] = self.model[a][0]
            if b in self.model: q[-1] = self.model[b][0]
        return q

    def in_run(self, a, b):
        n = self.n
        for ra, L, s, Le, extra in self.runs:
            if not (((a - ra) % n <= L or a in extra) and ((b - ra) % n <= L or b in extra)): continue
            oa, ob = (a - s) % n, (b - s) % n
            if oa < ob <= Le: return True
        return False

    @staticmethod
    def line_fit(q):
        v = q[-1] - q[0]; ln = np.hypot(*v)
        e = np.abs((q[:, 0] - q[0, 0]) * v[1] - (q[:, 1] - q[0, 1]) * v[0]) / ln
        return np.array([q[0], q[0] + v / 3, q[0] + 2 * v / 3, q[-1]]), float((e**2).sum() * STEP), float(e.max()), True

    def seg(self, a, b):
        """The piece from sample a to sample b: (cubic form, squared error, largest shift, is a line)."""
        q = self._span(a, b)
        if self.in_run(a, b): return self.line_fit(q)
        c, E, px = _fit_sq(q, self.tout[a], -self.tin[b])
        L = self.line_fit(q)
        if L[2] <= LINE_TOL and L[1] <= E: return L
        return c, E, px, False

    def _table(self):
        """For each candidate, the error of a piece to each following candidate, until pieces get hopeless."""
        N, cs = self.N, self.cs; lim = PRUNE * self.noise; fx = {i for i, c in enumerate(cs) if c in self.fixed or c in self.must}
        self.TE, self.TP = [], []; role = self.role
        for a in range(N):
            E, P = [], []; bad = 0; ra = role.get(cs[a])
            for sp in range(1, N):
                j = (a + sp) % N; rj = role.get(cs[j])
                own = rj is not None and ra is not None and ra[0] == rj[0] and ra[1] in 'AI'     # this piece set out from that corner's arriving side
                if rj is not None and rj[1] == 'I' and not own:      # a point inside a fillet is reached only from the side it leaves
                    E.append(np.inf); P.append(np.inf); continue
                _, e, px, _ = self.seg(cs[a], cs[j]); E.append(e); P.append(px)
                if px > lim:
                    bad += 1
                    if bad >= 3: break
                else: bad = 0
                if j in fx: break          # a piece may end at a pin or a sharp corner, never pass one
                if rj is not None and ((rj[1] == 'A' and not own and cs[j] == self.firstA.get(rj[0])) or (own and cs[j] == self.lastB.get(rj[0]))): break     # a rounded corner: stop on its arriving side, then one fillet to its leaving side
            self.TE.append(np.array(E)); self.TP.append(P)
        self.fx = fx

    def _layers(self, s):
        """Dynamic programme from start candidate s: yields (k, total error, back-pointers) for k = 1, 2, ..."""
        N = self.N; prev = np.full(N + 1, np.inf); prev[0] = 0.0
        for k in range(1, min(N, KLIM) + 1):
            cur = np.full(N + 1, np.inf); bk = np.full(N + 1, -1, int)
            for i in range(k - 1, N):
                b = prev[i]
                if b == np.inf: continue
                te = self.TE[(s + i) % N]; lim = min(len(te), N - i)
                v = b + te[:lim]; m = v < cur[i + 1:i + 1 + lim]
                cur[i + 1:i + 1 + lim][m] = v[m]; bk[i + 1:i + 1 + lim][m] = i
            yield k, float(cur[N]), bk
            prev = cur

    def _solve(self):
        N, cs = self.N, self.cs
        if self.fx: starts = [min(self.fx)]
        elif self.firstA:      # every outline holds a point on the arriving side of each rounded corner: try each for one corner
            by = {}
            for c, (jid, tag) in sorted(self.role.items()):
                if tag == 'A': by.setdefault(jid, []).append(cs.index(c))
            starts = sorted(by[min(sorted(by), key=lambda q: len(by[q]))])
        else:
            first = cs.index(self.runs[0][0]) if self.runs and self.runs[0][0] in cs else 0
            starts = list(dict.fromkeys([first, N // 4, N // 2, 3 * N // 4]))
        klim = min(N, KLIM); kneed = min(klim, max(self.struct + 2, 6))
        sol = {}; K = None
        def walk(bks, s, k):
            nodes, px, j = [], 0.0, N
            for kk in range(k, 0, -1):
                i = int(bks[kk][j]); a = (s + i) % N
                nodes.append(cs[a]); px = max(px, self.TP[a][j - i - 1]); j = i
            return nodes, px
        for si, s in enumerate(starts):
            bks = {}; Es = {}; until = None
            for k, E, bk in self._layers(s):
                bks[k] = bk; Es[k] = E
                if si == 0:
                    done = False
                    if E < np.inf and k >= kneed:
                        if np.sqrt(max(E, 0) / self.perimeter) <= 0.9 * self.noise: done = True
                        elif k - 8 in Es and Es[k - 8] < np.inf and E > 0.97 * Es[k - 4]: done = True
                    if done and walk(bks, s, k)[1] > 2.5 * self.noise:      # a few more counts while some part still misses visibly
                        if until is None: until = k + 12
                        done = k >= until
                    if done or k == klim: K = k; break
                elif k == K: break
            for k in range(1, K + 1):
                if Es[k] == np.inf or (k in sol and not Es[k] < sol[k][0]): continue
                nodes, px = walk(bks, s, k)
                sol[k] = (Es[k], px, sorted(nodes))
        self.sol = sol
        self.kmin = max(min(sol), 3) if min(sol) <= 3 and 3 in sol else min(sol)
        top = self.kmin
        while top < K and top + 1 in sol: top += 1
        self.kmax = top

    # ---- by point count
    def _k(self, k): return min(max(k, self.kmin), self.kmax)
    def rms(self, k): return float(np.sqrt(max(self.sol[self._k(k)][0], 0) / self.perimeter))
    def mx(self, k): return self.sol[self._k(k)][1]

    def refine(self, k):
        """The best k points, each then nudged off the candidate grid where that lowers the error."""
        k = self._k(k)
        if k in self.ref: return self.ref[k]
        n = self.n; ns = list(self.sol[k][2]); m = len(ns); has = set(ns)
        seg = [self.seg(ns[i], ns[(i + 1) % m]) for i in range(m)]
        for _ in range(2):
            moved = False
            for i in range(m):
                v = ns[i]
                if v in self.fixed or v in self.apex: continue
                a, b = ns[(i - 1) % m], ns[(i + 1) % m]; gA, gB = (v - a) % n, (b - v) % n
                best_t = seg[(i - 1) % m][1] + seg[i][1]; best = None
                for d in POLISH:
                    if (gB - d < 2) if d > 0 else (gA + d < 2): continue
                    c = (v + d) % n
                    if c in has or c in self.apex or (c in self.model) != (v in self.model) or (c in self.zone) != (v in self.zone): continue
                    f1 = self.seg(a, c); f2 = self.seg(c, b); tot = f1[1] + f2[1]
                    if tot < best_t * (1 - 1e-6) - 1e-9: best_t = tot; best = (c, f1, f2)
                if best:
                    c, f1, f2 = best; has.discard(v); has.add(c); ns[i] = c; seg[(i - 1) % m] = f1; seg[i] = f2; moved = True
            if not moved: break
        E = sum(s[1] for s in seg)
        out = {'segs': [(seg[i][0], ns[(i + 1) % m] in self.corner, seg[i][3]) for i in range(m)],
               'rms': float(np.sqrt(max(E, 0) / self.perimeter)), 'px': max(s[2] for s in seg)}
        self.ref[k] = out
        return out

    def curves_k(self, k):
        return self.refine(k)['segs']


def build(src, noise=None, pins=None, progress=None, corners=None):
    """corners: {shape index: 'sharp', 'round' or one 's'/'r' per corner}."""
    pins = pins or {}; corners = corners or {}; noise = src.noise if noise is None else noise
    out = []
    for i, ct in enumerate(src.contours):
        out.append(ShapeFit(ct, noise, pins.get(i, ()), corners.get(i)))
        if progress: progress(i + 1, len(src.contours))
    return out
