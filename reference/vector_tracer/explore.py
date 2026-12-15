"""Build the self-contained explorer page for one image.

The page gets the traced outlines (evenly spaced samples and sharp corners) and the noise floor,
and runs the curve fitting itself, one shape at a time. The fitting code in the page mirrors core.py.
"""
import base64, io, json, os
from importlib.resources import files
import numpy as np
from PIL import Image
from . import core


def ink_png(src):
    h, w = src.ink.shape
    im = Image.new('RGBA', (w, h), (150, 150, 150, 255)); im.putalpha(Image.fromarray(src.ink))
    b = io.BytesIO(); im.save(b, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()


def src_png(src):
    b = io.BytesIO(); Image.fromarray(src.rgba, 'RGBA').save(b, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()


def _junction(j):
    """One corner for the page: positions as source px x100, x,y interleaved."""
    c = lambda pts: [int(round(v * 100)) for xy in pts for v in xy]
    f = lambda ds: [v for d in ds for v in d]
    return {'m': j['m'], 'x': int(round(j['x'] * 100)), 'y': int(round(j['y'] * 100)), 'u': j['u'], 'v': j['v'], 'r': j['r'], 's': int(j['sharp']),
            'c': j['c'], 'la': j['la'], 'lb': j['lb'], 'ka': j['ka'], 'kb': j['kb'], 'sa': c(j['sa']), 'da': f(j['da']), 'sb': c(j['sb']), 'db': f(j['db']),
            'zp': c(j['zp']), 'one': int(j['one'])}


def page_data(src):
    shapes = []
    for ct in src.contours:
        shapes.append({
            'p': [int(round(v * 100)) for v in ct.p.ravel()],      # source px x100, x,y interleaved
            'c': [int(i) for i in ct.corners], 'cand': [int(i) for i in ct.cand],
            'parent': int(ct.parent), 'fill': int(ct.fill), 'hidden': ct.hidden, 'z': int(ct.z), 'ell': ct.ell, 'lines': [list(l) for l in ct.lines], 'j': [_junction(j) for j in ct.junc],
        })
    stem = os.path.splitext(os.path.basename(src.path))[0]
    return {
        'source': os.path.basename(src.path), 'stem': stem,
        'w': round(src.view_w, 2), 'h': round(src.view_h, 2), 'ink': ink_png(src), 'src': src_png(src), 'palette': list(src.palette), 'background': int(src.background),
        'step': core.STEP, 'noise': src.noise, 'shapes': shapes,
    }


def build_page(src, title=None):
    """The page fits the shapes itself, so building it needs only the traced outlines."""
    data = page_data(src)
    tpl = files('vector_tracer').joinpath('explorer.html').read_text()
    title = title or f'{data["stem"]}: shape fitting'
    return tpl.replace('__TITLE__', title).replace('__DATA__', json.dumps(data, separators=(',', ':'))), data
