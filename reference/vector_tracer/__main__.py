"""vector_tracer: trace a raster logo into smooth vector outlines.

  python3 -m vector_tracer explore logo.png                    -> "logo explorer.html"
  python3 -m vector_tracer export logo.png                     -> SVG, each shape at its own best fit
  python3 -m vector_tracer export logo.png --settings s.json   -> SVG with choices saved from the explorer
  python3 -m vector_tracer shapes logo.png                     -> noise floor and each shape's best fit
"""
import argparse, json, os, sys
from . import core, sweep


def main(argv=None):
    ap = argparse.ArgumentParser(prog='vector_tracer', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    for name in ('explore', 'export', 'shapes'):
        p = sub.add_parser(name)
        p.add_argument('image')
        p.add_argument('--channel', choices=['auto', 'alpha', 'dark'], default='auto', help='what counts as ink (default: alpha if the image has transparency, else dark pixels)')
        p.add_argument('--blur', type=float, default=0.001, help='pre-smoothing, fraction of artwork height (default 0.001)')
        p.add_argument('--corner-angle', type=float, default=50, help='turn in degrees that counts as a sharp corner (default 50)')
        p.add_argument('-o', '--out')
        if name == 'export':
            g = p.add_mutually_exclusive_group()
            g.add_argument('--settings', help='JSON copied from the explorer (per-shape choices and pins)')
            p.add_argument('--fill', help='one color for every filled shape, overriding detected colors (e.g. "#fff")')
            p.add_argument('--title', help='title read out by screen readers')
            p.add_argument('--crop', choices=['image', 'tight'], default='image', help='canvas: same as the source, or tight around the shapes')
            p.add_argument('--pad', type=float, default=0, help='padding, %% of the larger side')
            p.add_argument('--square', action='store_true', help='make the canvas square')
            p.add_argument('--precision', type=int, choices=[0, 1, 2], default=2, help='decimal places')
            p.add_argument('--minify', action='store_true')
            p.add_argument('--ids', action='store_true', help='one named path per shape')
        if name == 'explore':
            p.add_argument('--title')
    a = ap.parse_args(argv)
    src = core.load(a.image, a.channel, a.blur, a.corner_angle)
    stem = os.path.splitext(a.image)[0]; cs = src.contours
    auto = {i for i, c in enumerate(cs) if c.hidden}

    if a.cmd == 'explore':
        from .explore import build_page
        html, _ = build_page(src, a.title)
        out = a.out or f'{stem} explorer.html'
        open(out, 'w').write(html)
        print(f'wrote {out}: {len(cs)} shapes', file=sys.stderr)
        return

    noise = src.noise
    def fit(i, pins=(), corners=None):
        print(f'\rfitting shape {i + 1} of {len(cs)}...', end='', file=sys.stderr, flush=True)
        return core.ShapeFit(cs[i], noise, pins, corners)

    if a.cmd == 'shapes':
        rows, total = [], 0
        for i, ct in enumerate(cs):
            note = ' (hidden: too small)' if i in auto else ''
            if ct.ell:
                e = ct.ell; rows.append(f'shape {i+1:2d}: {"circle" if e["circle"] else "ellipse"}, 2 pts (largest shift {e["mx"]:.2f}px){note}'); total += 0 if i in auto else 2; continue
            h = fit(i); k = sweep.best_k(h); r = h.refine(k); total += 0 if i in auto else k
            rows.append(f'shape {i+1:2d}: best fit {k:3d} pts ({r["rms"]/noise:.2f}x noise, largest shift {r["px"]:.2f}px, {sum(1 for x in r["segs"] if x[2])} lines), {h.kmin} to {h.kmax}{note}')
        print(file=sys.stderr)
        print(f'noise floor {noise:.3f}px RMS edge error'); print(f'best fit total: {total} points'); print('\n'.join(rows))

    else:
        pts, off, pins, hidden, as_curves, corners = {}, {}, {}, auto, set(), {}
        palette, fills = list(src.palette), [c.fill for c in cs]
        background = src.background if src.background >= 0 else None
        opacity, order = None, None
        opts = {'crop': a.crop, 'pad': a.pad, 'square': a.square, 'title': a.title or '', 'ids': a.ids, 'prec': a.precision, 'minify': a.minify}
        if a.settings:
            s = json.load(open(a.settings))
            if s.get('shapes') not in (None, len(cs)):
                sys.exit(f'settings are for {s["shapes"]} shapes, this image traces to {len(cs)}: use the same options as the explorer')
            pts = {int(k) - 1: int(v) for k, v in s.get('points', {}).items()}      # absolute counts, from older settings
            off = {int(k) - 1: int(v) for k, v in s.get('offset', {}).items()}      # points added to or taken from each best fit
            pins = {int(k) - 1: v for k, v in s.get('pins', {}).items()}
            corners = {int(k) - 1: v for k, v in s.get('corners', {}).items()}
            if 'hidden' in s or 'dropped' in s:       # dropped: the name in older settings
                hidden = {int(v) - 1 for v in s.get('hidden', s.get('dropped', []))}
            if 'colors' in s and 'fill' in s:
                palette, fills = s['colors'], [-1 if v is None else int(v) for v in s['fill']]
                bgi = s.get('background'); background = bgi if bgi is not None and bgi >= 0 else None
                opacity = s.get('opacity')
            if 'order' in s: order = s['order']
            as_curves = {int(v) - 1 for v in s.get('curves', [])}
            if 'export' in s: opts = s['export']
        f = []
        for i, ct in enumerate(cs):
            if i in hidden: f.append(None)                       # not written, so not fitted
            elif ct.ell and i not in as_curves: f.append(('ell', ct.ell))
            else:
                h = fit(i, pins.get(i, ()), corners.get(i)); f.append(h.curves_k(sweep.best_k(h) + off[i] if i in off else pts[i] if i in pts else sweep.best_k(h)))
        print(file=sys.stderr)
        if a.fill:
            palette, fills, opacity = [a.fill], [0 if v >= 0 else -1 for v in fills], None
            background = 0 if background is not None else None
        n = sum(len(x) for x in f if x is not None)
        out = a.out or f'{stem} {n}pts.svg'
        open(out, 'w').write(core.to_svg(src, f, fills, palette, a.title, hidden, background, order, opacity, opts))
        print(f'wrote {out}: {n} points', file=sys.stderr)


if __name__ == '__main__':
    main()
