"""Seam measurement (not part of the test suite). After `node tools/measure/seams.mjs NAME DIR`:
    python3 tools/measure/seams.py NAME DIR
Renders the plain and the seam-closed SVG with rsvg-convert and with headless Chrome at 1x and 2x and compares
them with the source image along shared boundaries (where two regions meet) and along the background:
  seam px     - boundary pixels darker or lighter than both neighbouring colors allow: the background showing
                through between two shapes (a hairline seam)
  leak        - mean share of the background color mixed into boundary pixels (0 = none)
  bg edge     - mean change along the background edge between plain and seam-closed (fattening; 0 = none)
"""
import json, os, subprocess, sys, asyncio
import numpy as np
from PIL import Image
NAME, DIR = sys.argv[1], sys.argv[2]
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
info = json.load(open(f'{DIR}/{NAME}.boundary.json'))
hexrgb = lambda h: np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], float)
pal = [hexrgb(h) for h in info['palette']]; bgc = pal[info['background']] if info['background'] >= 0 else np.zeros(3)

def rsvg(svg, sc, out):
    subprocess.run(['rsvg-convert', '-z', str(sc), '-b', 'none', svg, '-o', out], check=True)
    return np.array(Image.open(out).convert('RGB'), float)

async def chrome(jobs):
    from playwright.async_api import async_playwright
    res = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-background-networking'])
        for svg, sc, out in jobs:
            ctx = await b.new_context(viewport={'width': info['w'], 'height': info['h']}, device_scale_factor=sc); pg = await ctx.new_page()
            await pg.set_content(f'<html><body style="margin:0;background:#fff">{open(svg).read()}</body></html>')
            await pg.screenshot(path=out, clip={'x': 0, 'y': 0, 'width': info['w'], 'height': info['h']}); await ctx.close()
            res[(svg, sc)] = np.array(Image.open(out).convert('RGB'), float)
        await b.close()
    return res

def measure(img, sc):
    S = info['scales'][str(sc)]; W = info['w'] * sc; flat = img.reshape(-1, 3)
    seam, leak = 0, []
    for q, a, b in S['inner']:
        c = flat[q]; A, B = pal[a], pal[b]
        if min(np.linalg.norm(A - bgc), np.linalg.norm(B - bgc)) < 60: continue   # a color close to the background: a leak would not show
        # c ~ t A + (1 - t) B + l * bg: least squares on t, l, both in [0, 1]
        M = np.stack([A - B, bgc - B], 1); sol, *_ = np.linalg.lstsq(M, c - B, rcond=None); l = float(np.clip(sol[1], 0, 1))
        r = c - B - M @ np.clip(sol, 0, 1); leak.append(l)
        if l > 0.15: seam += 1
    return seam, float(np.mean(leak)) if leak else 0.0, len(leak)

plain, closed = f'{DIR}/{NAME}.plain.svg', f'{DIR}/{NAME}.seams.svg'
rows = []
imgs = {}
for sc in (1, 2):
    for svg in (plain, closed): imgs[('rsvg', svg, sc)] = rsvg(svg, sc, f'{DIR}/rsvg-{os.path.basename(svg)}-{sc}x.png')
ch = asyncio.run(chrome([(svg, sc, f'{DIR}/chrome-{os.path.basename(svg)}-{sc}x.png') for sc in (1, 2) for svg in (plain, closed)]))
for (svg, sc), im in ch.items(): imgs[('chrome', svg, sc)] = im
print(f'{NAME}: boundary pixels where two regions meet (both colors unlike the background): 1x {measure(imgs[("rsvg", plain, 1)], 1)[2]}, 2x {measure(imgs[("rsvg", plain, 2)], 2)[2]}')
print('renderer scale  seams: plain -> closed (pixels with >15% background mixed in)   mean background share   background-edge change')
for r in ('rsvg', 'chrome'):
    for sc in (1, 2):
        a, b = imgs[(r, plain, sc)], imgs[(r, closed, sc)]
        s0, l0, n = measure(a, sc); s1, l1, _ = measure(b, sc)
        o = info['scales'][str(sc)]['outer']; fat = float(np.mean(np.abs(a.reshape(-1, 3)[o] - b.reshape(-1, 3)[o]))) if o else 0
        if r == 'rsvg': base = measure(rsvg(f'{ROOT}/test/fixtures/{NAME}.baseline.svg', sc, f'{DIR}/base-{sc}x.png'), sc) if os.path.exists(f'{ROOT}/test/fixtures/{NAME}.baseline.svg') else None
        else: base = None
        print(f'{r:7s} {sc}x     {s0:5d} -> {s1:5d}                                              {l0:.3f} -> {l1:.3f}        {fat:.2f} (0-255)' + (f'   [main, stacked: {base[0]} px, {base[1]:.3f}]' if base else ''))
