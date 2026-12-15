"""Regenerate the test fixtures from the Python reference (the retired tracer, kept as the oracle).

    python3 reference/make_fixtures.py            # trace data, planar maps, OpenCV cases, image hashes
    python3 reference/make_fixtures.py --svg      # also the old page's SVGs (needs Playwright and Chrome)

Needs Python 3.9+ with numpy, opencv-python-headless and pillow (the reference's own dependencies).
Results depend slightly on the machine: OpenCV dispatches to CPU-specific code and numpy may use
vectorised math (see docs/NOTES.md), which is why the fixtures are checked in rather than made on the fly.
"""
import asyncio, gzip, hashlib, json, os, sys, tempfile
import numpy as np, cv2
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE); FX = os.path.join(ROOT, 'test', 'fixtures')
sys.path.insert(0, HERE)
from vector_tracer import core, explore, planar   # noqa: E402

IMAGES = {'cat': 'No-Kill Cat Collective logo: shape fitting', 'bee': 'Bee icon: shape fitting', 'shapes': 'Test shapes: shape fitting'}
img = lambda name: os.path.join(ROOT, 'test', 'images', name + '.png')


def dump(path, obj):
    with gzip.open(path, 'wt') as f: json.dump(obj, f, separators=(',', ':'))


def trace_data():
    pages = {}
    for name, title in IMAGES.items():
        src = core.load(img(name)); html, d = explore.build_page(src, title); pages[name] = html
        d = dict(d); d.pop('ink'); d.pop('src'); dump(os.path.join(FX, f'{name}.pagedata.json.gz'), d)
        print(name, len(d['shapes']), 'shapes, noise', d['noise'])
    # the single-ink trace with dark ink on a light ground, which none of the images reach on its own
    d = explore.page_data(core.load(img('bee'), channel='dark')); d.pop('ink'); d.pop('src')
    dump(os.path.join(FX, 'bee.dark.pagedata.json.gz'), d)
    return pages


def image_hashes():
    out = {}
    for name in IMAGES:
        a = np.array(Image.open(img(name)).convert('RGBA')); out[name] = {'w': a.shape[1], 'h': a.shape[0], 'sha256': hashlib.sha256(a.tobytes()).hexdigest()}
    json.dump(out, open(os.path.join(FX, 'images.json'), 'w'), indent=1)


def planar_maps():
    for name in ('shapes', 'bee'):
        rgba = np.array(Image.open(img(name)).convert('RGBA'))
        L, regs, cols = planar.partition(rgba); verts, edges = planar.planar_map(L)
        E = [{'a': int(e['a']), 'b': int(e['b']), 'left': int(e['left']), 'right': int(e['right']), 'n': len(e['pts']), 'first': e['pts'][0].tolist(), 'last': e['pts'][-1].tolist(),
              'sum': [float(e['pts'][:, 0].sum()), float(e['pts'][:, 1].sum())]} for e in edges]
        dump(os.path.join(FX, f'{name}.planar.json.gz'), {'L_md5': hashlib.md5(L.astype(np.int32).tobytes()).hexdigest(), 'shape': list(L.shape), 'regions': regs, 'cols': cols.tolist(), 'vertices': verts.tolist(), 'edges': E})
        print(name, 'planar:', len(regs), 'regions', len(verts), 'vertices', len(edges), 'edges')


def opencv_cases():
    """Small random inputs and what OpenCV makes of them, for the JavaScript ports in src/trace/."""
    rng = np.random.default_rng(1); out = {'resize': [], 'gauss': [], 'contours': [], 'cc': [], 'ellipse': [], 'fill': []}
    for h, w in [(7, 9), (13, 37), (40, 41), (5, 70)]:
        a = rng.integers(0, 256, (h, w)).astype(np.uint8); a[rng.random((h, w)) < .4] = 0; a[rng.random((h, w)) < .3] = 255
        out['resize'].append({'w': w, 'h': h, 'in': a.ravel().tolist(), 'u8': cv2.resize(a, None, fx=4, fy=4, interpolation=cv2.INTER_CUBIC).ravel().tolist(),
                              'f32': cv2.resize(a.astype(np.float32), None, fx=4, fy=4, interpolation=cv2.INTER_CUBIC).ravel().tolist()})
    for h, w, s in [(30, 40, 1.9), (50, 60, 3.46), (40, 33, 2.4), (40, 50, 0.7)]:
        a = rng.integers(0, 256, (h, w)).astype(np.uint8); a[rng.random((h, w)) < .5] = 0
        b = (rng.random((h, w)) * 255).astype(np.float32)
        out['gauss'].append({'w': w, 'h': h, 's': s, 'u8in': a.ravel().tolist(), 'u8': cv2.GaussianBlur(a, (0, 0), s).ravel().tolist(), 'f32in': b.ravel().tolist(), 'f32': cv2.GaussianBlur(b, (0, 0), s).ravel().tolist()})
    for i in range(40):
        h, w = (int(v) for v in rng.integers(5, 40, 2)); m = (rng.random((h, w)) < rng.uniform(.2, .8)).astype(np.uint8)
        if i % 3 == 0: m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        c = {'w': w, 'h': h, 'm': m.ravel().tolist()}
        for mode, M in (('list', cv2.RETR_LIST), ('external', cv2.RETR_EXTERNAL), ('ccomp', cv2.RETR_CCOMP)):
            cs, hi = cv2.findContours(m.copy(), M, cv2.CHAIN_APPROX_NONE)
            c[mode] = {'pts': [x.reshape(-1).tolist() for x in cs], 'parent': [int(v[3]) for v in hi[0]] if hi is not None else [], 'area': [cv2.contourArea(x) for x in cs]}
        out['contours'].append(c)
    for i in range(30):
        h, w = (int(v) for v in rng.integers(3, 60, 2)); m = (rng.random((h, w)) < rng.uniform(.1, .6)).astype(np.uint8)
        out['cc'].append({'w': w, 'h': h, 'm': m.ravel().tolist(), '4': cv2.connectedComponents(m, connectivity=4)[1].ravel().tolist(), '8': cv2.connectedComponents(m, connectivity=8)[1].ravel().tolist()})
    for i in range(30):
        a, b = rng.uniform(3, 200, 2); th = rng.uniform(0, np.pi); cx, cy = rng.uniform(0, 900, 2); n = int(rng.integers(30, 800))
        t = np.linspace(0, 2 * np.pi, n, endpoint=False)
        if i % 4 == 0: b = a
        p = np.round(np.c_[cx + a * np.cos(t) * np.cos(th) - b * np.sin(t) * np.sin(th) + rng.normal(0, .1, n), cy + a * np.cos(t) * np.sin(th) + b * np.sin(t) * np.cos(th) + rng.normal(0, .1, n)], 2)
        (ex, ey), (ew, eh), ang = cv2.fitEllipse(p.astype(np.float32))
        out['ellipse'].append({'x': p[:, 0].tolist(), 'y': p[:, 1].tolist(), 'r': [ex, ey, ew, eh, ang]})
    for i in range(30):
        n = int(rng.integers(3, 60)); t = np.sort(rng.uniform(0, 2 * np.pi, n)); r = rng.uniform(5, 22, n)
        pts = np.round(np.c_[30 + r * np.cos(t), 25 + r * np.sin(t)]).astype(np.int32)
        m = np.zeros((50, 60), np.uint8); cv2.fillPoly(m, [pts], 1); q = rng.uniform(0, 60, (20, 2))
        out['fill'].append({'pts': pts.ravel().tolist(), 'm': m.ravel().tolist(), 'q': q.tolist(),
                            'inside': [cv2.pointPolygonTest(pts.astype(np.float32).reshape(-1, 1, 2), (float(a), float(b)), False) for a, b in q]})
    dump(os.path.join(FX, 'opencv.json.gz'), out)


async def old_page_svgs(pages):
    """The old explorer page (reference/vector_tracer/explorer.html), driven in headless Chrome: its SVG with every
    shape at best fit, and its SVG after opening an older choices-only working file."""
    from playwright.async_api import async_playwright
    tmp = tempfile.mkdtemp()
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox', '--disable-background-networking'])
        ctx = await b.new_context(viewport={'width': 1400, 'height': 1000}); await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        for name, html in pages.items():
            path = os.path.join(tmp, name + '.html'); open(path, 'w').write(html)
            pg = await ctx.new_page(); await pg.goto('file://' + path); await pg.wait_for_function('window.__ready', timeout=600000)
            await pg.click('#cpSvg'); open(os.path.join(FX, f'{name}.baseline.svg'), 'w').write(await pg.evaluate('navigator.clipboard.readText()'))
            print(name, 'old page total', await pg.inner_text('#tPts'))
            if name == 'shapes':
                await pg.set_input_files('#workFile', os.path.join(FX, 'shapes.legacy-work.json')); await pg.wait_for_timeout(800)
                await pg.click('#cpSvg'); open(os.path.join(FX, 'shapes.legacy-work.svg'), 'w').write(await pg.evaluate('navigator.clipboard.readText()'))
            await pg.close()
        await b.close()


if __name__ == '__main__':
    pages = trace_data(); image_hashes(); planar_maps(); opencv_cases()
    if '--svg' in sys.argv: asyncio.run(old_page_svgs(pages))
