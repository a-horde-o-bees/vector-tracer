"""UI test of the built page in headless Chrome (Python Playwright).

    node build.mjs && node build.mjs --image test/images/cat.png --out dist/cat.html && node build.mjs --image test/images/bee.png --out dist/bee.html
    python3 test/browser/ui_test.py [--chrome /usr/bin/google-chrome] [--no-shots]

Covers the page as laid out in dockview panels (src/ui/dock.js): the empty page and the guide (a page of its own, or
over the page when a new tab cannot open); Source (open image, open working file, the source view); Shapes (the target
selector: one, several, All shapes and its warning, Zoom all (every shape fills the frame), Zoom to shape on several;
the selector and the colors editor taking over the Shapes panel (buttons fixed at the top, the rest
scrolls, Done or Esc puts the panel back where it was scrolled); drag to reorder with mouse (the drop line shows while
dragging), touch and keys (arrows alone, and Space / arrows / Space through dnd-kit), the eye; a shape dragged with its
cut-out, the elbow joining them, "Cut out of shape 21"; Points − and + and the lit Best fit button, counts below best
fit worked out ahead; Corners on one shape and on several; Fill, the opacity on a block and the colors editor behind
the pencil; Show); Export (the groups in order on both tabs, each button at the bottom of its group, stats,
Save SVG, Copy SVG; Save image as PNG, WebP and JPG: file type, pixel size, the artwork touching the limiting side and
centred, the margin band, backgrounds and transparency read from the saved pixels, the settings each format shows;
Save working file and opening it again for an identical SVG and the same image settings; an older working file
without them; export settings). On the bee: join regions from the selector, delete the shape, pick a line and
change its points. Pinch zoom (two touch pointers, and a trackpad pinch as ctrl+wheel), wheel zoom, drag to pan
and clicks. The panels: the default layout (three tabs on the right), a tab dragged to dock left and at the bottom, a
divider dragged, the layout kept over a reload, Reset layout, the canvas still sharp, fitting and hit-testing after
each change, the fixed arrangement on a narrow screen, the old panel setting carried over. Stop and Best fit all.
dist/cat.html opens straight into the cat with workers running; dist/bee.html gives the same SVG as the command line.
Fails on any page error. Screenshots of every tab (cat and bee, light and dark, desktop, phone, panels at the
bottom), panels docked left and at the bottom, a layer drag in progress and the nested cut-outs go to
/tmp/vector-tracer-ui/; timings are printed.
"""
import asyncio, json, os, struct, subprocess, sys, tempfile, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CHROME = sys.argv[sys.argv.index('--chrome') + 1] if '--chrome' in sys.argv else '/usr/bin/google-chrome'
SHOTS = '/tmp/vector-tracer-ui'
page_url = lambda name: 'file://' + os.path.join(ROOT, 'dist', name)
failures = []
WING = [2, 26, 4, 5, 7]   # the left wing of the bee: region numbers in the map
CAT_PTS = 391             # the cat at best fit (test/fixtures/cat.baseline.svg)


def check(ok, what):
    print(('  ok   ' if ok else '  FAIL ') + what)
    if not ok: failures.append(what)


async def ready(pg, t=300000):
    await pg.wait_for_function('window.__ready', timeout=t)


async def settled(pg, t=300000):   # no detection change waiting or under way, nothing fitting
    await pg.wait_for_function('window.__settled && window.__settled()', timeout=t)


async def tab(pg, name):
    await pg.click(f'#tab-{name}'); await pg.wait_for_timeout(60)


async def top_rows(pg):   # the selector's rows with a handle (cut-outs are listed under the shape they are in)
    return [r['name'] for r in await pg.evaluate('window.__rows()') if r['level'] == 0]
async def objs(pg): return await pg.evaluate('window.__objs()')
async def by_name(pg, name): return next(o for o in await objs(pg) if o['name'] == name)
async def kval(pg): return int((await pg.inner_text('#sKVal')).split()[0])


async def open_list(pg):
    if await pg.get_attribute('#sPick', 'aria-expanded') != 'true': await pg.click('#sPick'); await pg.wait_for_timeout(60)


async def close_list(pg):   # Done in the selector's bar: back to the Shapes tab as it was
    if await pg.get_attribute('#sPick', 'aria-expanded') == 'true': await pg.click('#listDone'); await pg.wait_for_timeout(60)


async def row(pg, key):   # key: 'all', 'bg' or an object's index
    await open_list(pg); return pg.locator(f'#list .srow[data-k="{key}"]')


async def pick(pg, i):   # select only object i by clicking its row's body
    r = await row(pg, i); await r.locator('.name').click(); await pg.wait_for_timeout(80)


async def tick(pg, i):
    r = await row(pg, i); await r.locator('input[type=checkbox]').click(); await pg.wait_for_timeout(80)


async def click_at(pg, xy):
    box = await pg.locator('#stage').bounding_box(); await pg.mouse.click(box['x'] + xy[0], box['y'] + xy[1]); await pg.wait_for_timeout(120)


async def download(pg, sel):
    async with pg.expect_download() as d: await pg.click(sel)
    dl = await d.value; path = os.path.join(TMP, dl.suggested_filename); await dl.save_as(path); return path


async def pointers(pg, target, events):   # synthetic pointer events: [(type, id, x, y, pointerType)]
    await pg.evaluate('''([sel, evs]) => { const el = document.querySelector(sel);
      for (const [type, id, x, y, pt] of evs) el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: pt, isPrimary: id === 1, bubbles: true, cancelable: true, buttons: type === 'pointerup' ? 0 : 1 })); }''', [target, events])


async def dockinfo(pg): return await pg.evaluate('window.__dock()')
def arrangement(d): return sorted(map(tuple, d['groups']))   # the groups, whatever order dockview lists them in


async def drag_tab(pg, panel, to):   # drag a panel's tab with the mouse (HTML5 drag and drop) to a point
    t = await pg.locator(f'#tab-{panel}').bounding_box(); x0, y0 = t['x'] + t['width'] / 2, t['y'] + t['height'] / 2
    await pg.mouse.move(x0, y0); await pg.mouse.down()
    for k in range(1, 21): await pg.mouse.move(x0 + (to[0] - x0) * k / 20, y0 + (to[1] - y0) * k / 20); await pg.wait_for_timeout(15)
    await pg.wait_for_timeout(80); await pg.mouse.up(); await pg.wait_for_timeout(300)


async def sheets_ok(pg):   # the selector takes over the Shapes panel; Done or Esc puts it back as it was
    host = "document.querySelector('.panelbody[data-panel=shapes]')"
    t0 = await pg.evaluate(f"(() => {{ const h = {host}; h.scrollTop = 40; return h.scrollTop; }})()")
    await open_list(pg)
    g = await pg.evaluate(f"""(() => {{ const h = {host}, b = document.querySelector('#listSheet .sbody'), d = document.getElementById('listDone');
      const top = d.getBoundingClientRect().top; b.scrollTop = b.scrollHeight;
      return {{ hostScrolls: h.scrollHeight > h.clientHeight + 1, body: [b.scrollHeight, b.clientHeight], moved: Math.abs(d.getBoundingClientRect().top - top), inFrame: b.getBoundingClientRect().bottom <= h.getBoundingClientRect().bottom + 1 }}; }})()""")
    check(not g['hostScrolls'] and g['moved'] < 1 and g['inFrame'] and await pg.is_hidden('#ptsGroup'),
          f"the selector fills the panel: only its list scrolls, Done stays at the top ({g})")
    await pg.click('#listDone'); await pg.wait_for_timeout(60)
    t1 = await pg.evaluate(f"{host}.scrollTop")
    check(await pg.is_visible('#ptsGroup') and await pg.is_hidden('#listSheet') and t1 == t0, f'Done puts the Shapes tab back, scrolled where it was ({t0} / {t1})')
    await open_list(pg); await pg.keyboard.press('Escape'); await pg.wait_for_timeout(60)
    check(await pg.is_hidden('#listSheet') and await pg.get_attribute('#sPick', 'aria-expanded') == 'false', 'Esc closes the selector')


async def canvas_ok(pg, what):   # the canvas fills the artwork's frame at the screen's resolution, Fit frames the shapes, a click on an outline selects
    r = await pg.evaluate("(() => { const s = document.getElementById('stage'), c = document.getElementById('view'); return { w: s.clientWidth, h: s.clientHeight, cw: c.width, ch: c.height, d: devicePixelRatio || 1 }; })()")
    check(abs(r['cw'] - r['w'] * r['d']) <= 1 and abs(r['ch'] - r['h'] * r['d']) <= 1, f"{what}: the canvas is {r['cw']} x {r['ch']} for a {r['w']} x {r['h']} frame (sharp)")
    await pg.click('#zfit'); v = await pg.evaluate('window.__view()')
    x0, y0, x1, y1 = await pg.evaluate('window.__art()')   # the box around every shape shown
    cx, cy = v['x'] + (x0 + x1) / 2 * v['s'], v['y'] + (y0 + y1) / 2 * v['s']
    bw, bh = (x1 - x0) * v['s'], (y1 - y0) * v['s']
    check(abs(cx - r['w'] / 2) < 2 and abs(cy - r['h'] / 2) < 2 and bw <= r['w'] and bh <= r['h'] and (abs(bw - (r['w'] - 60)) < 2 or abs(bh - (r['h'] - 60)) < 2),
          f"{what}: Fit fills the frame with the shapes, centred ({cx:.0f}, {cy:.0f}; {bw:.0f} x {bh:.0f} in {r['w']} x {r['h']})")
    await tab(pg, 'shapes'); await pick(pg, 1); pt = await pg.evaluate('window.__outlinePoint()'); await pick(pg, 'all')
    await click_at(pg, pt); got = await pg.inner_text('#sTitle')
    check(got != 'All shapes', f"{what}: clicking the head's outline still selects ({got})")
    await pg.keyboard.press('Escape'); await pg.wait_for_timeout(60)


async def set_num(pg, sel, v):
    await pg.fill(sel, str(v)); await pg.dispatch_event(sel, 'input'); await pg.dispatch_event(sel, 'change'); await pg.wait_for_timeout(40)


async def group_titles(pg, pane):
    return await pg.evaluate(f"[...document.querySelectorAll('#pane-{pane} > .group')].filter(g => g.getClientRects().length).map(g => g.querySelector('.section-title').textContent.trim())")


async def at_bottom(pg, group, btn):   # the button sits in the group's last visible child, at the group's bottom
    return await pg.evaluate(f"""(() => {{ const g = document.getElementById('{group}'), b = document.getElementById('{btn}');
      const vis = [...g.children].filter(e => e.getClientRects().length), last = vis[vis.length - 1];
      const gb = g.getBoundingClientRect(), bb = b.getBoundingClientRect();
      return !!last && last.contains(b) && vis.every(e => e === last || e.getBoundingClientRect().bottom <= bb.top + 1) && gb.bottom - bb.bottom < 16; }})()""")


async def pixels(pg, path):   # a saved image decoded in the page: size, file type, the artwork's box, corner pixel
    data = open(path, 'rb').read(); kind = 'png' if data[:8] == b'\x89PNG\r\n\x1a\n' else 'webp' if data[:4] == b'RIFF' and data[8:12] == b'WEBP' else 'jpg' if data[:3] == b'\xff\xd8\xff' else '?'
    import base64
    r = await pg.evaluate("""async ([b64, bg]) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), W = bmp.width, H = bmp.height;
      const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = -1, y1 = -1, translucent = 0;
      const far = i => bg ? Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 60 : d[i + 3] > 24;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 4 * (y * W + x); if (d[i + 3] < 255) translucent++; if (far(i)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      return { W, H, box: [x0, y0, x1, y1], translucent, corner: Array.from(d.slice(0, 4)) }; }""", [base64.b64encode(data).decode(), None])
    r['kind'] = kind; r['bytes'] = len(data); return r


async def export_groups(pg):
    await tab(pg, 'export')
    t = await group_titles(pg, 'export'); check(t == ['Vector Tracer file', 'Canvas', 'SVG export', 'Image export'], f'Export groups in order ({t})')
    for g, btn in [('workGroup', 'svWork'), ('svgGroup', 'dlSvg'), ('svgGroup', 'cpSvg'), ('imageGroup', 'dlImg')]:
        check(await at_bottom(pg, g, btn), f'{btn} at the bottom of {g}')
    check(await pg.is_visible('#tPts') and await pg.evaluate("document.getElementById('svgGroup').contains(document.getElementById('tPts'))"), 'the point total is in SVG export')
    for c in ['xCrop', 'xPad', 'xSquare']: check(await pg.evaluate(f"document.getElementById('canvasGroup').contains(document.getElementById('{c}'))"), f'{c} is in Canvas')
    await tab(pg, 'source')
    t = await group_titles(pg, 'source'); check(t == ['Vector Tracer file', 'Image', 'Show', 'Detection'], f'Source groups in order ({t})')
    check(await at_bottom(pg, 'srcImageGroup', 'openImage') and await pg.evaluate("document.getElementById('srcWorkGroup').contains(document.getElementById('openWork'))"), 'Open image under Image, Open working file under the Vector Tracer file')
    check(await pg.inner_text('#title') == 'cat.png' and (await pg.title()).endswith(': Vector Tracer'), f'the page title names the app ({await pg.title()})')
    await tab(pg, 'export')


async def image_export(pg, svg):
    print('Export: image')
    cw = await pg.evaluate('window.__canWrite()'); check(cw == {'png': True, 'webp': True, 'jpg': True}, f'Chrome writes PNG, WebP and JPG ({cw})')
    fw, fh = [float(svg.split(f'{k}="')[1].split('"')[0]) for k in ('width', 'height')]
    sizes = {}
    for f in ['png', 'webp', 'jpg']:   # the cat at its default size (its artwork's size, 1 px per source px), each format
        await pg.click(f'#iFormat button[data-f="{f}"]')
        q = await pg.is_visible('#iQual'); bgm = await pg.is_visible('#iBgMode'); col = await pg.is_visible('#iBg')
        check(q == (f != 'png') and bgm == (f != 'jpg') and col == (f == 'jpg'), f'{f}: the settings shown swap (quality {q}, background choice {bgm}, color {col})')
        p = await pixels(pg, await download(pg, '#dlImg')); sizes[f] = p['bytes']
        check(p['kind'] == f and (p['W'], p['H']) == (round(fw), round(fh)), f"{f}: a {p['kind']} file, {p['W']} x {p['H']} (artwork {fw:g} x {fh:g}), {p['bytes']} bytes")
        if f == 'jpg': check(p['translucent'] == 0 and all(abs(a - 255) < 6 for a in p['corner'][:3]), f"jpg: no transparency, white background ({p['corner']})")
        else: check(p['corner'][3] == 0 and p['translucent'] > 0, f"{f}: transparent by default ({p['corner']})")
    await pg.uncheck('#iMatch'); await set_num(pg, '#iW', 1024); await set_num(pg, '#iH', 1024)
    for f in ['png', 'webp', 'jpg']:
        await pg.click(f'#iFormat button[data-f="{f}"]'); p = await pixels(pg, await download(pg, '#dlImg')); sizes[f + ' 1024'] = p['bytes']
        check((p['W'], p['H']) == (1024, 1024), f"{f} at the source image's size 1024 x 1024: {p['bytes']} bytes")
    print('        bytes', sizes)
    # a box of another shape: the artwork touches both ends of the limiting side, centred on the other
    await pg.click('#iFormat button[data-f="png"]'); await pg.select_option('#xCrop', 'tight'); await pg.dispatch_event('#xCrop', 'input')
    fr = await pg.evaluate('window.__raster()'); await set_num(pg, '#iW', 800); await set_num(pg, '#iH', 400)
    p = await pixels(pg, await download(pg, '#dlImg')); x0, y0, x1, y1 = p['box']; at = (await pg.evaluate('window.__raster()'))['at']
    check((p['W'], p['H']) == (800, 400), f"800 x 400 box ({p['W']} x {p['H']})")
    check(y0 <= 1 and y1 >= 398, f'margin 0: the artwork touches the top and bottom (the limiting side) ({y0}, {y1})')
    check(abs(x0 - (799 - x1)) <= 2 and abs((x1 - x0 + 1) - at['w']) <= 3, f"and is centred across ({x0} left, {799 - x1} right, {x1 - x0 + 1} wide, expected {at['w']:.1f})")
    await set_num(pg, '#iMargin', 10)
    p = await pixels(pg, await download(pg, '#dlImg')); x0, y0, x1, y1 = p['box']
    check(abs(y0 - 40) <= 2 and abs(399 - y1 - 40) <= 2 and abs(x0 - (799 - x1)) <= 2, f'margin 10%: a 40 px band (10% of 400) top and bottom ({y0}, {399 - y1}), centred across ({x0}, {799 - x1})')
    await pg.click('#iFormat button[data-f="jpg"]'); await pg.fill('#iBg', '#ff0000'); await pg.wait_for_timeout(60)
    p = await pixels(pg, await download(pg, '#dlImg'))
    check(p['kind'] == 'jpg' and p['translucent'] == 0 and p['corner'][0] > 245 and p['corner'][1] < 10 and p['corner'][2] < 10, f"jpg: the chosen background ({p['corner']})")
    await pg.click('#iFormat button[data-f="webp"]'); await pg.wait_for_timeout(40)
    check(await pg.input_value('#iBgMode') == 'clear', 'WebP stays transparent (the color is JPG\'s until chosen)')
    # back to the defaults for what follows
    await set_num(pg, '#iMargin', 0); await pg.check('#iMatch'); await pg.click('#iFormat button[data-f="jpg"]'); await pg.fill('#iBg', '#ffffff'); await pg.click('#iFormat button[data-f="png"]')
    await pg.select_option('#xCrop', 'image'); await pg.dispatch_event('#xCrop', 'input'); await set_num(pg, '#iW', round(fw)); await pg.wait_for_timeout(60)
    r = await pg.evaluate('window.__raster()'); check(await pg.evaluate('window.__svg()') == svg and (r['W'], r['H']) == (round(fw), round(fh)), 'image settings leave the SVG as it was')


def png_size(path):
    b = open(path, 'rb').read(32); return b[:8] == b'\x89PNG\r\n\x1a\n', struct.unpack('>II', b[16:24])


async def main():
    global TMP
    os.makedirs(SHOTS, exist_ok=True); TMP = tempfile.mkdtemp()
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--disable-background-networking', '--disable-component-update'])
        ctx = await b.new_context(viewport={'width': 1400, 'height': 900}, accept_downloads=True)
        await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)

        print('the empty page and the guide')
        await pg.goto(page_url('index.html'))
        check(await pg.is_visible('#drop') and await pg.is_visible('#pickImage') and await pg.is_visible('#pickWork'), 'opens empty, with Open image and Open working file')
        d = await dockinfo(pg); st = await pg.locator('#stage').bounding_box()
        check(d['groups'] == [['art'], ['source', 'shapes', 'export']] and d['active'][1] == 'source' and not d['narrow'], f"default layout: the artwork, then Source, Shapes, Export as tabs in one group ({d['groups']}, {d['active']})")
        check(d['boxes']['source']['x'] >= st['x'] + st['width'] - 1 and abs(d['boxes']['source']['w'] - 400) < 30 and st['width'] > 900, f"docked on the right, about 400 px wide ({d['boxes']['source']['w']:.0f}), the artwork the largest ({st['width']:.0f})")
        check(await pg.is_visible('#pane-source') and await pg.locator('.dv-tab[role=tab]').count() >= 3, 'Source in front; the tabs are tabs (role=tab)')
        await tab(pg, 'shapes'); check(await pg.is_visible('#pane-shapes .empty') and await pg.is_hidden('#ptsGroup'), 'Shapes says to open an image first'); await tab(pg, 'source')
        await pg.focus('.dv-tab:has(#tab-source)'); await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
        check(await pg.is_visible('#pane-export') and await pg.evaluate("document.activeElement.contains(document.getElementById('tab-export'))"), 'the keyboard: → → Enter on the tabs shows Export')
        await pg.keyboard.press('Delete'); await pg.wait_for_timeout(80)
        check((await dockinfo(pg))['groups'] == [['art'], ['source', 'shapes', 'export']], 'Delete on a tab does not close it')
        await tab(pg, 'source')
        check(await pg.locator('#app header.top #guideBtn').count() == 1 and await pg.is_visible('#resetLayout'), 'the header: the name, Reset layout and Guide')
        body = await pg.inner_text('body')
        check('Dropped' not in body and 'pin' not in body.lower(), 'no "Dropped" and no pins anywhere')
        async with ctx.expect_page() as gp: await pg.click('#guideBtn')
        g = await gp.value; await g.wait_for_load_state()
        check(g.url.endswith('/guide.html') and 'How it works' in await g.inner_text('body'), 'Guide opens guide.html in a new tab')
        await g.screenshot(path=f'{SHOTS}/guide.png', full_page=False); await g.close()
        await pg.evaluate('window.__noPopups = true'); await pg.click('#guideBtn'); await pg.wait_for_timeout(300)
        check(await pg.evaluate("document.getElementById('guideBox').open"), 'when a tab cannot open, the guide shows over the page')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100); await pg.evaluate('window.__noPopups = false')
        check(not await pg.evaluate("document.getElementById('guideBox').open"), 'Esc closes it')

        print('Source: open the cat')
        async with pg.expect_file_chooser() as fc: await pg.click('#pickImage')
        await (await fc.value).set_files(os.path.join(ROOT, 'test/images/cat.png')); await ready(pg)
        tm = await pg.evaluate('window.__timing'); print('        timing', tm)
        await tab(pg, 'source')
        check(await pg.inner_text('#fileName') == 'cat.png' and '×' in await pg.inner_text('#fileDims'), 'Source shows the file name and size')
        for k in ['original', 'none', 'gray']: await pg.click(f'#srcSeg button[data-k="{k}"]')
        check(await pg.get_attribute('#srcSeg button[data-k="gray"]', 'aria-pressed') == 'true', 'Show: None, Original, Grayscale')
        await tab(pg, 'export')
        check(await pg.inner_text('#tPts') == str(CAT_PTS), f'Export: {CAT_PTS} points at best fit')
        check(await pg.evaluate('window.__svg()') == open(os.path.join(ROOT, 'test/fixtures/cat.baseline.svg')).read(), 'cat SVG as recorded')
        await tab(pg, 'shapes')
        check(await pg.is_visible('#pane-shapes') and await pg.is_hidden('#pane-export'), 'tabs switch panes')

        print('Shapes: the target selector')
        check(await pg.inner_text('#sTitle') == 'All shapes' and await pg.is_visible('#allWarn'), 'All shapes by default, with its warning')
        v0 = await pg.evaluate('window.__view()'); await pg.click('#zin'); await pg.click('#zin')
        check(await pg.inner_text('#zsel') == 'Zoom all' and await pg.is_enabled('#zsel'), 'with All shapes the zoom button says Zoom all')
        await pg.click('#zsel'); v1 = await pg.evaluate('window.__view()')
        check(all(abs(v1[k] - v0[k]) < 1e-6 for k in 'sxy'), f'Zoom all is Fit: every shape fills the frame ({v0} / {v1})')
        check(await pg.is_disabled('#kMinus') and await pg.is_disabled('#kPlus'), '− and + need one shape')
        await pick(pg, 11)
        check(await pg.inner_text('#sTitle') == 'Shape 12' and await pg.is_hidden('#allWarn'), 'clicking a row selects only it')
        check(await pg.inner_text('#zsel') == 'Zoom to shape', 'one shape: Zoom to shape')
        await tick(pg, 17)
        check(await pg.inner_text('#sTitle') == '2 selected' and await pg.evaluate('window.__targets()') == ['Shape 12', 'Shape 18'], 'ticking a box adds a shape')
        check(await pg.is_visible('#listSheet') and await pg.is_hidden('#ptsGroup') and await pg.inner_text('#listTitle') == '2 selected', 'ticking keeps the selector open, its bar saying what is selected')
        await close_list(pg)
        await pg.click('#zsel'); v = await pg.evaluate('window.__view()'); x0, y0, x1, y1 = await pg.evaluate('window.__targetBox()')
        st = await pg.evaluate("[document.getElementById('stage').clientWidth, document.getElementById('stage').clientHeight]")
        bw, bh = (x1 - x0) * v['s'], (y1 - y0) * v['s']
        check(abs(v['x'] + (x0 + x1) / 2 * v['s'] - st[0] / 2) < 2 and abs(v['y'] + (y0 + y1) / 2 * v['s'] - st[1] / 2) < 2 and (abs(bw - (st[0] - 60)) < 2 or abs(bh - (st[1] - 60)) < 2 or abs(v['s'] - 10) < 1e-6),
              f'Zoom to shape on two shapes fills the frame with both ({bw:.0f} x {bh:.0f} in {st[0]} x {st[1]})')
        await sheets_ok(pg)
        check(await pg.is_disabled('#kPlus') and await pg.inner_text('#sBest') == 'Best fit all', 'several: no − and +, Best fit all')
        await pg.click('#cSharp'); await ready(pg)
        o12, o18 = await by_name(pg, 'Shape 12'), await by_name(pg, 'Shape 18')
        check(all(o12['sharp']) and all(o18['sharp']) and await pg.get_attribute('#cSharp', 'class') == 'on', 'Sharp on two shapes')
        await pg.click('#cRound'); await ready(pg)
        o12, o18 = await by_name(pg, 'Shape 12'), await by_name(pg, 'Shape 18')
        check(not any(o12['sharp']) and not any(o18['sharp']), 'Rounded on two shapes')
        await pick(pg, 'all'); check(await pg.inner_text('#sTitle') == 'All shapes', 'the All shapes row goes back to all')

        print('Shapes: points')
        await pick(pg, 11); k0 = await kval(pg); rec = (await by_name(pg, 'Shape 12'))['rec']
        bk, bm, bb = [await pg.locator(x).bounding_box() for x in ('#sKVal', '#sMatch', '#sBest')]
        check(bm['y'] > bk['y'] + bk['height'] - 2 and bb['y'] > bk['y'] + bk['height'] - 2, '% match and Best fit sit below − count +')
        fs = await pg.evaluate("['#sKVal', '#sMatch', '#sTitle'].map(s => getComputedStyle(document.querySelector(s)).fontSize)")
        check(fs[0] == fs[1] == fs[2] == '16px', f'the count and % match in the target selector\'s size ({fs})')
        check(k0 == rec and 'on' in (await pg.get_attribute('#sBest', 'class')), f'at best fit ({k0}): Best fit is lit')
        await pg.click('#kPlus'); await pg.click('#kPlus')
        check(await kval(pg) == k0 + 2 and 'on' not in (await pg.get_attribute('#sBest', 'class')), '+ + adds two points; Best fit is no longer lit')
        await pg.click('#kMinus'); check(await kval(pg) == k0 + 1, '− takes one away')
        await pg.click('#sBest'); check(await kval(pg) == k0 and 'on' in (await pg.get_attribute('#sBest', 'class')), 'Best fit returns it and lights up')
        check(await pg.is_visible('#matchW') and '%' in await pg.inner_text('#sMatch'), f'% match shown ({await pg.inner_text("#sMatch")})')
        t0 = time.time(); await pg.wait_for_function('window.__lowered', timeout=180000)
        print(f'        counts below best fit ready {time.time() - t0:.1f} s after this point; timing', await pg.evaluate('window.__timing'))
        await pick(pg, 1); b0 = await kval(pg); h = await by_name(pg, 'Shape 2')
        check(h['lowered'] and h['kmin'] < h['rec'], f"the head's counts below best fit are known ahead ({h['kmin']}..{h['rec']})")
        t0 = time.time(); await pg.click('#kMinus'); await pg.click('#kMinus'); took = (time.time() - t0) * 1000
        check(await kval(pg) == b0 - 2 and await pg.evaluate('window.__ready'), f'− twice below best fit, at once ({b0} -> {b0 - 2}, {took:.0f} ms, no refit)')
        await pg.click('#sBest')

        print('Shapes: corners on one shape')
        await pick(pg, 20)   # the A
        marks = await pg.evaluate('window.__marks()'); s0 = (await by_name(pg, 'Shape 21'))['sharp']
        check(len(marks) == 8, f'the A has 8 corner marks ({len(marks)})')
        await click_at(pg, marks[0]); await ready(pg)
        s1 = (await by_name(pg, 'Shape 21'))['sharp']
        check(s1[0] != s0[0] and s1[1:] == s0[1:], 'clicking a diamond switches that corner')
        await pg.click('#cSharp'); await ready(pg); check(all((await by_name(pg, 'Shape 21'))['sharp']), 'Sharp')
        await pg.click('#cRound'); await ready(pg); check(not any((await by_name(pg, 'Shape 21'))['sharp']), 'Rounded')
        await click_at(pg, (await pg.evaluate('window.__marks()'))[0]); await ready(pg)

        print('Shapes: fill and the colors editor')
        await pick(pg, 2)
        await pg.click('#fillRow button[data-f="-1"]'); check((await by_name(pg, 'Shape 3'))['fill'] is None, 'no fill')
        await pg.click('#fillRow button[data-f="0"]'); check((await by_name(pg, 'Shape 3'))['fill'] is not None, 'a color block fills it')
        n0 = await pg.locator('#fillRow button.c').count()   # the color blocks (Cut out / No fill is a labelled button)
        ed = await pg.evaluate("(() => { const b = document.getElementById('editColors'); return [b.textContent.trim(), b.getAttribute('aria-label'), b.title, !!b.querySelector('svg')]; })()")
        check(ed == ['', 'Edit colors', 'Edit colors', True], f'the colors editor button is a pencil icon ({ed})')
        await pg.click('#editColors'); check(await pg.is_visible('#colors') and await pg.is_hidden('#fillRow') and await pg.is_visible('#colorsClose'), 'the pencil opens the colors editor in the panel, Done at the top')
        check(await pg.locator('#fillRow .opn').count() == 0, 'no opacity number on a block at 100%')
        await set_num(pg, '#palette input[data-op="0"]', 50); await pg.click('#colorsClose'); await pg.wait_for_timeout(60)
        opn = await pg.locator('#fillRow button[data-f="0"] .opn').all_inner_texts()
        check(opn == ['50'], f'a color at 50% opacity shows "50" on its block ({opn})')
        await pg.locator('#fillRow').screenshot(path=f'{SHOTS}/fill-opacity.png')
        await pg.click('#editColors'); await set_num(pg, '#palette input[data-op="0"]', 100); await pg.click('#colorsClose')
        check(await pg.locator('#fillRow .opn').count() == 0, 'back at 100%: no number')
        await pg.click('#editColors')
        await pg.click('#addColor'); await pg.wait_for_timeout(80)
        check(await pg.locator('#palette .chip').count() == n0 + 1, 'Add color')
        await pg.screenshot(path=f'{SHOTS}/colors.png')
        await pg.click('#colorsClose')
        check(await pg.locator('#fillRow button.c').count() == n0 + 1, 'the new color is a fill block')
        await pg.click('#editColors'); await pg.click(f'#palette button[data-rm="{n0}"]'); await pg.click('#colorsClose')

        print('Shapes: show')
        await pg.click('#toggles button[data-k="infill"]'); await pg.click('#toggles button[data-k="diff"]')
        check(await pg.get_attribute('#toggles button[data-k="diff"]', 'aria-pressed') == 'true' and await pg.get_attribute('#toggles button[data-k="infill"]', 'aria-pressed') == 'false', 'Noise turns Infill off')
        await pg.click('#toggles button[data-k="infill"]')
        check(await pg.get_attribute('#toggles button[data-k="diff"]', 'aria-pressed') == 'false', 'and the other way round')
        await pg.click('#toggles button[data-k="outline"]'); await pg.click('#toggles button[data-k="outline"]')
        labels = await pg.locator('#toggles button').all_inner_texts()
        check(labels == ['Outline', 'Points', 'Infill', 'Noise'], f'Show: {labels}')

        print('Shapes: layer order and the eye')
        await tab(pg, 'export'); await pg.check('#xIds'); await tab(pg, 'shapes')
        ids = lambda svg: [int(x.split('"')[0]) for x in svg.split('id="shape-')[1:]]
        L0 = await pg.evaluate('window.__layers()'); svg0 = await pg.evaluate('window.__svg()')
        filled = {o['name'] for o in await objs(pg) if o['fill']}
        last = ids(svg0)[-1]   # a filled shape a few layers down, not painted last already, dragged to the top with the mouse
        mv = next(x for x in L0[2:] if x in filled and int(x.split()[1]) != last); mi = int(mv.split()[1]) - 1
        await (await row(pg, 'all')).scroll_into_view_if_needed()
        r1 = await row(pg, mi); h1 = await r1.locator('.handle').bounding_box()
        top = await (await row(pg, 'bg')).bounding_box()
        line = "(() => { const l = document.querySelector('#list .dropline'); return l && !l.hidden && l.isConnected ? l.getBoundingClientRect().top : null; })()"
        await pg.mouse.move(h1['x'] + 9, h1['y'] + 11); await pg.mouse.down()
        for y in range(int(h1['y']), int(top['y'] + top['height'] + 4), -8): await pg.mouse.move(h1['x'] + 9, y); await pg.wait_for_timeout(10)
        await pg.mouse.move(h1['x'] + 9, top['y'] + top['height'] + 4); await pg.wait_for_timeout(80)
        ly = await pg.evaluate(line); first = await pg.locator('#list .lblock:not([data-dnd-dragging]):not([data-dnd-placeholder])').first.bounding_box()
        check(ly is not None and abs(ly + 2 - first['y']) < 3, f'while dragging, a line shows where it will go: above the top layer ({ly}, {first["y"]})')
        check(await pg.locator('#list [data-dnd-dragging] .srow[data-k="%d"]' % mi).count() == 1, 'the row being dragged follows the pointer')
        await pg.screenshot(path=f'{SHOTS}/cat-list-dragging.png')
        await pg.mouse.up(); await pg.wait_for_timeout(150)
        check(await pg.evaluate(line) is None, 'the line goes when it is dropped')
        L1 = await pg.evaluate('window.__layers()'); svg1 = await pg.evaluate('window.__svg()')
        check(L1[0] == mv and L1[1:] == [x for x in L0 if x != mv], f'dragging {mv} by its handle puts it on top ({L0[:4]} -> {L1[:4]})')
        check(ids(svg1)[-1] == mi + 1 and ids(svg0)[-1] != mi + 1, 'and it is painted last in the SVG')
        t0 = await pg.inner_text('#sTitle'); r2 = await row(pg, mi); await r2.locator('.handle').click(); await pg.wait_for_timeout(80)
        check(await pg.evaluate('window.__layers()') == L1 and await pg.inner_text('#sTitle') == t0, 'a click on a handle neither drags nor selects')
        hd = (await row(pg, mi)).locator('.handle'); await hd.focus(); await pg.keyboard.press('ArrowDown'); await pg.wait_for_timeout(80)
        L2 = await top_rows(pg)
        check(L2[1] == mv and await pg.evaluate("document.activeElement.classList.contains('handle')"), 'ArrowDown on a focused handle moves it down one layer')
        # the keyboard through dnd-kit: Space picks it up, ↓ ↓ moves the line two gaps, Space drops it there
        await pg.keyboard.press('Space'); await pg.wait_for_timeout(80)
        for _ in range(2): await pg.keyboard.press('ArrowDown'); await pg.wait_for_timeout(80)
        kl = await pg.evaluate(line); await pg.keyboard.press('Space'); await pg.wait_for_timeout(150)
        L2b = await top_rows(pg)
        check(kl is not None and L2b.index(mv) == 3 and [x for x in L2b if x != mv] == [x for x in L2 if x != mv] and await pg.evaluate("document.activeElement.classList.contains('handle')"), f'Space, ↓ ↓, Space moves it two layers down, with the line on the way, and the handle keeps the focus ({L2[:4]} -> {L2b[:4]})')
        t0 = await pg.inner_text('#sTitle')
        await pg.keyboard.press('Enter'); await pg.keyboard.press('ArrowUp'); await pg.keyboard.press('Escape'); await pg.wait_for_timeout(150)
        check(await top_rows(pg) == L2b and await pg.inner_text('#sTitle') == t0, 'Escape cancels a keyboard drag')
        # touch: a finger held on the handle of a row a few layers down (250 ms), then dragged above the first shape row
        tn = L2b[4]; ti = int(tn.split()[1]) - 1
        await (await row(pg, 'all')).scroll_into_view_if_needed(); r3 = await row(pg, ti); hb = await r3.locator('.handle').bounding_box(); first = await (await row(pg, 'bg')).bounding_box()
        x, y0, y1 = hb['x'] + 9, hb['y'] + 11, first['y'] + first['height'] + 3
        await pointers(pg, f'#list .srow[data-k="{ti}"] .handle', [('pointerdown', 1, x, y0, 'touch')]); await pg.wait_for_timeout(320)
        await pointers(pg, '#list', [('pointermove', 1, x, y0 + (y1 - y0) * f / 6, 'touch') for f in range(1, 7)]); await pg.wait_for_timeout(60)
        tl = await pg.evaluate(line)
        await pointers(pg, '#list', [('pointerup', 1, x, y1, 'touch')])
        await pg.wait_for_timeout(150); L3 = await top_rows(pg)
        check(L3[0] == tn and tl is not None, f'a touch drag (after holding the finger still) reorders too, with the line ({tn}: {L3[:3]})')
        n_shown = int(await pg.evaluate("document.getElementById('tShown').textContent"))
        before = await pg.evaluate('window.__layers()')
        await (await row(pg, 1)).locator('.eye').click(); await pg.wait_for_timeout(80)
        r = await row(pg, 1)
        check((await by_name(pg, 'Shape 2'))['hidden'] and 'hid' in await r.get_attribute('class'), 'the eye hides Shape 2; its row shows it')
        check(await pg.evaluate('window.__layers()') == before, 'a hidden row stays in its place')
        check(int(await pg.evaluate("document.getElementById('tShown').textContent")) == n_shown - 1 and 'Shape 2' not in str(ids(await pg.evaluate('window.__svg()'))), 'it is left out')
        await pg.screenshot(path=f'{SHOTS}/cat-list.png')
        await (await row(pg, 1)).locator('.eye').click(); await pg.wait_for_timeout(80)
        check(not (await by_name(pg, 'Shape 2'))['hidden'], 'the eye shows it again')
        lend = await pg.locator('#list .lend').all_inner_texts()
        check(lend == ['Top', 'Bottom'], f'the layer list says which end is the top ({lend})')
        await tab(pg, 'export'); await pg.uncheck('#xIds')

        print('Export')
        check(await pg.inner_text('#tShown') == '34' and await pg.inner_text('#tHidden') == '0', 'stats: shown and hidden')
        svg = await pg.evaluate('window.__svg()')
        f = await download(pg, '#dlSvg'); check(open(f).read() == svg and f.endswith('.svg'), 'Save SVG downloads the SVG')
        await export_groups(pg)
        await image_export(pg, svg)
        await pg.click('#cpSvg'); await pg.wait_for_timeout(200)
        check(await pg.evaluate('navigator.clipboard.readText()') == svg, 'Copy SVG')
        await pg.fill('#xPad', '10'); await pg.dispatch_event('#xPad', 'input')
        check('viewBox="0 0' not in await pg.evaluate('window.__svg()'), 'padding changes the canvas')
        await pg.fill('#xPad', '0'); await pg.dispatch_event('#xPad', 'input')
        await pg.check('#xMin'); check(len(await pg.evaluate('window.__svg()')) < len(svg), 'minify makes it smaller'); await pg.uncheck('#xMin')
        await tab(pg, 'shapes'); await pick(pg, 11); await pg.click('#kPlus'); await tab(pg, 'export')
        await pg.click('#iFormat button[data-f="webp"]'); await set_num(pg, '#iW', 500); await set_num(pg, '#iMargin', 5); await set_num(pg, '#iQual', 70)
        await pg.select_option('#iBgMode', 'solid'); await pg.fill('#iBg', '#336699'); await pg.wait_for_timeout(60)
        rs = {k: v for k, v in (await pg.evaluate('window.__raster()')).items() if k not in ('at', 'W', 'H')}
        check(rs['format'] == 'webp' and rs['w'] == 500 and rs['margin'] == 5 and rs['quality'] == 70 and rs['solid'] and rs['bg'] == '#336699', f'image settings set ({rs})')
        svg_cat = await pg.evaluate('window.__svg()'); work = await download(pg, '#svWork')
        check(os.path.basename(work).endswith(' Vector Tracer.json'), f'the working file is named for the app ({os.path.basename(work)})')
        await pg.evaluate('localStorage.clear()'); await pg.reload()
        async with pg.expect_file_chooser() as fc: await pg.click('#openWork')
        await (await fc.value).set_files(work); await ready(pg)
        check(await pg.evaluate('window.__svg()') == svg_cat, 'Save working file, then Open working file: the same SVG')
        rs2 = {k: v for k, v in (await pg.evaluate('window.__raster()')).items() if k not in ('at', 'W', 'H')}
        check(rs2 == rs, 'and the same image settings')
        await tab(pg, 'export')
        check(await pg.get_attribute('#iFormat button[data-f="webp"]', 'aria-pressed') == 'true' and await pg.input_value('#iW') == '500' and await pg.input_value('#iQual') == '70', 'shown in the Image export group')
        old = json.load(open(work)); del old['export']['raster']; oldf = os.path.join(TMP, 'old cat.json'); json.dump(old, open(oldf, 'w'))
        await pg.evaluate('localStorage.clear()'); await pg.reload()
        async with pg.expect_file_chooser() as fc: await pg.click('#openWork')
        await (await fc.value).set_files(oldf); await ready(pg)
        check(await pg.evaluate('window.__svg()') == svg_cat, 'an older working file (no image settings) opens to the identical SVG')
        rs3 = await pg.evaluate('window.__raster()')
        check(rs3['format'] == 'png' and rs3['w'] is None and rs3['margin'] == 0 and not rs3['solid'] and rs3['quality'] == 90 and rs3['match'], 'with the image settings at their defaults')
        check(not errs, f'no page errors ({errs})')

        print('pinch, wheel, drag and click on the artwork')
        st = await pg.locator('#stage').bounding_box(); cx, cy = st['x'] + st['width'] / 2, st['y'] + st['height'] / 2
        v0 = await pg.evaluate('window.__view()'); ax, ay = (cx - st['x'] - v0['x']) / v0['s'], (cy - st['y'] - v0['y']) / v0['s']
        await pointers(pg, '#stage', [('pointerdown', 1, cx - 40, cy, 'touch'), ('pointerdown', 2, cx + 40, cy, 'touch')] +
                       [ev for k in range(1, 6) for ev in (('pointermove', 1, cx - 40 - 16 * k, cy + 6 * k, 'touch'), ('pointermove', 2, cx + 40 + 16 * k, cy + 6 * k, 'touch'))] +
                       [('pointerup', 1, cx - 120, cy + 30, 'touch'), ('pointerup', 2, cx + 120, cy + 30, 'touch')])
        await pg.wait_for_timeout(100); v1 = await pg.evaluate('window.__view()')
        mx, my = cx - st['x'], cy + 30 - st['y']
        check(abs(v1['s'] / v0['s'] - 3.0) < 0.05, f"two fingers spread 3x zoom in 3x ({v1['s'] / v0['s']:.2f})")
        check(abs(v1['x'] + ax * v1['s'] - mx) < 1 and abs(v1['y'] + ay * v1['s'] - my) < 1, 'about the fingers, and the picture follows them (pan)')
        check(await pg.inner_text('#sTitle') == 'All shapes', 'a pinch is not a click')
        await pg.evaluate(f'document.getElementById("stage").dispatchEvent(new WheelEvent("wheel", {{ deltaY: -50, ctrlKey: true, clientX: {cx}, clientY: {cy}, bubbles: true, cancelable: true }}))')
        v2 = await pg.evaluate('window.__view()'); check(abs(v2['s'] / v1['s'] - 1.6487) < 0.01, f"a trackpad pinch (ctrl + wheel) zooms ({v2['s'] / v1['s']:.3f})")
        await pg.mouse.move(cx, cy); await pg.mouse.wheel(0, 200); await pg.wait_for_timeout(100)
        v3 = await pg.evaluate('window.__view()'); check(v3['s'] < v2['s'], 'the wheel still zooms')
        await pg.mouse.move(cx, cy); await pg.mouse.down(); await pg.mouse.move(cx + 60, cy + 25, steps=5); await pg.mouse.up(); await pg.wait_for_timeout(80)
        v4 = await pg.evaluate('window.__view()'); check(abs(v4['x'] - v3['x'] - 60) < 1 and await pg.inner_text('#sTitle') == 'All shapes', 'drag pans, and is not a click')
        await pg.click('#zfit'); await tab(pg, 'shapes')
        o = await by_name(pg, 'Shape 2'); await pick(pg, 1); pt = await pg.evaluate('window.__outlinePoint()'); await pick(pg, 'all')
        await click_at(pg, [pt[0] + 0, pt[1] + 0]); check(await pg.inner_text('#sTitle') != 'All shapes', f"a click still selects ({await pg.inner_text('#sTitle')})")
        await pg.keyboard.press('Escape'); check(await pg.inner_text('#sTitle') == 'All shapes', 'Esc goes back to All shapes')

        print('the panels: dock, resize, keep, reset (dockview)')
        await canvas_ok(pg, 'default layout')
        dk = await pg.locator('#dock').bounding_box()
        await drag_tab(pg, 'source', (dk['x'] + 12, dk['y'] + dk['height'] / 2))
        d1 = await dockinfo(pg); sb = await pg.locator('#stage').bounding_box()
        check(['source'] in d1['groups'] and d1['boxes']['source']['x'] + d1['boxes']['source']['w'] <= sb['x'] + 1 and d1['boxes']['shapes']['x'] >= sb['x'] + sb['width'] - 1,
              f"Source's tab dragged to the left edge: docked left, Shapes and Export stay right ({d1['groups']})")
        await pg.screenshot(path=f'{SHOTS}/cat-docked-left.png')
        await canvas_ok(pg, 'Source docked left')
        await drag_tab(pg, 'export', (dk['x'] + dk['width'] / 2, dk['y'] + dk['height'] - 8))
        d2 = await dockinfo(pg); sb = await pg.locator('#stage').bounding_box(); e = d2['boxes']['export']
        check(['export'] in d2['groups'] and e['y'] >= sb['y'] + sb['height'] - 1 and e['w'] > dk['width'] - 2, f"Export's tab dragged to the bottom edge: docked along the bottom ({e['w']:.0f} wide)")
        await tab(pg, 'export'); await pg.screenshot(path=f'{SHOTS}/cat-docked-bottom.png')
        await canvas_ok(pg, 'Export docked at the bottom')
        # the divider between the artwork and the Shapes panel, dragged 100 px left
        sh = d2['boxes']['shapes']
        sash = await pg.evaluate(f"""[...document.querySelectorAll('.dv-sash')].map(e => e.getBoundingClientRect()).filter(r => r.height > 100 && Math.abs(r.x + r.width / 2 - {sh['x']}) < 6).map(r => [r.x + r.width / 2, r.y + r.height / 2])[0] || null""")
        check(sash is not None, f'the divider beside Shapes is there ({sash})')
        if sash:
            await pg.mouse.move(*sash); await pg.mouse.down(); await pg.mouse.move(sash[0] - 100, sash[1], steps=5); await pg.mouse.up(); await pg.wait_for_timeout(200)
            sh2 = (await dockinfo(pg))['boxes']['shapes']; check(abs(sh2['w'] - sh['w'] - 100) < 6, f"dragging the divider widens Shapes ({sh['w']:.0f} -> {sh2['w']:.0f})")
        await canvas_ok(pg, 'after resizing')
        d3 = await dockinfo(pg)
        await pg.reload(); await pg.wait_for_timeout(300); d4 = await dockinfo(pg)
        same = arrangement(d4) == arrangement(d3) and all(abs(d4['boxes'][k][q] - d3['boxes'][k][q]) < 2 for k in d3['boxes'] for q in 'xywh')
        check(same, f"the layout is kept over a reload ({d3['groups']} / {d4['groups']})")
        await pg.set_input_files('#imageFile', os.path.join(ROOT, 'test/images/cat.png')); await ready(pg)
        await canvas_ok(pg, 'after the reload')
        # a narrow screen: the fixed arrangement, and the layout comes back when it is wide again
        await pg.set_viewport_size({'width': 600, 'height': 900}); await pg.wait_for_timeout(400)
        dn = await dockinfo(pg); sb = await pg.locator('#stage').bounding_box(); bx = dn['boxes']['source']
        check(dn['narrow'] and dn['groups'] == [['art'], ['source', 'shapes', 'export']] and bx['y'] >= sb['y'] + sb['height'] - 1 and bx['w'] > 590, f"under 700 px: the artwork on top, the panels as tabs below ({dn['groups']})")
        await drag_tab(pg, 'export', (300, sb['y'] + 20)); check((await dockinfo(pg))['groups'] == dn['groups'], 'and the tabs do not dock there')
        await tab(pg, 'shapes'); await pg.screenshot(path=f'{SHOTS}/cat-narrow.png')
        await canvas_ok(pg, 'narrow')
        await pg.set_viewport_size({'width': 1400, 'height': 900}); await pg.wait_for_timeout(400)
        dw = await dockinfo(pg); check(not dw['narrow'] and arrangement(dw) == arrangement(d3) and all(abs(dw['boxes'][k][q] - d3['boxes'][k][q]) < 2 for k in d3['boxes'] for q in 'xywh'), f"wide again: the layout as it was ({dw['groups']})")
        await canvas_ok(pg, 'wide again')
        await pg.click('#resetLayout'); await pg.wait_for_timeout(200)
        d5 = await dockinfo(pg); sb = await pg.locator('#stage').bounding_box()
        check(d5['groups'] == [['art'], ['source', 'shapes', 'export']] and d5['boxes']['source']['x'] >= sb['x'] + sb['width'] - 1, f"Reset layout puts the panels back on the right ({d5['groups']})")
        await canvas_ok(pg, 'after Reset layout')
        await pg.reload(); await pg.wait_for_timeout(300); check((await dockinfo(pg))['groups'] == d5['groups'], 'and that is kept too')
        # the panel's side as the page kept it before (vector-tracer:panel) becomes the starting layout
        await pg.evaluate("localStorage.removeItem('vector-tracer:layout'); localStorage.setItem('vector-tracer:panel', JSON.stringify({ anchor: 'bottom' }))"); await pg.reload(); await pg.wait_for_timeout(300)
        d6 = await dockinfo(pg); sb = await pg.locator('#stage').bounding_box()
        check(d6['boxes']['source']['y'] >= sb['y'] + sb['height'] - 1 and await pg.evaluate("localStorage.getItem('vector-tracer:panel')") is None, 'the old "panel at the bottom" setting opens with the panels at the bottom')
        await pg.click('#resetLayout'); await pg.wait_for_timeout(100)
        check(not errs, f'no page errors ({errs})')

        print('the bee: several colors, as regions')
        await pg.evaluate('localStorage.clear()'); await pg.reload()
        async with pg.expect_file_chooser() as fc: await pg.click('#openImage')
        await (await fc.value).set_files(os.path.join(ROOT, 'test/images/bee.png')); await ready(pg)
        tm = await pg.evaluate('window.__timing'); print('        timing', tm)
        ob = await objs(pg); check(len(ob) == 29 and all(o['kind'] == 'region' for o in ob), f'29 regions, the two lenses under the wing edges among them ({len(ob)})')
        await open_list(pg); n_rows = await pg.locator('#list .srow').count()
        check(n_rows == 31 and await pg.inner_text('#list .srow[data-k="bg"] .name') == 'Background', 'the selector lists All, Background and the 29 regions')
        idx = {o['r']: o['i'] for o in ob}
        for r in WING: await tick(pg, idx[r])
        check(await pg.is_enabled('#joinGo'), 'five wing pieces ticked; Join is enabled')
        await pg.screenshot(path=f'{SHOTS}/bee-joining.png')
        t0 = time.time(); await pg.click('#joinGo'); await ready(pg); tj = (time.time() - t0) * 1000
        check(await pg.inner_text('#sTitle') == 'Shape 1', f'Join makes Shape 1 and selects it ({tj:.0f} ms)')
        L = await pg.evaluate('window.__layers()'); ob = await objs(pg)
        check(L[0] == 'Shape 1' and all(o['hidden'] for o in ob if o['r'] in WING), 'it goes on top; its regions are hidden')
        check(await pg.locator('#list .srow.hid').count() == 5, 'their rows stay in place, shown as hidden')
        svg_wing = await pg.evaluate('window.__svg()')
        check(await pg.is_enabled('#sDelete'), 'Delete shape is offered for it')
        await pg.screenshot(path=f'{SHOTS}/bee-wing.png')
        await pg.click('#sDelete'); await ready(pg)
        check(all(o['kind'] == 'region' for o in await objs(pg)) and await pg.inner_text('#sTitle') == 'All shapes', 'Delete shape removes it')
        for r in WING: await (await row(pg, idx[r])).locator('.eye').click()
        await ready(pg); await close_list(pg)
        big = max(await objs(pg), key=lambda o: (o['lines'] > 1, o['corners']))   # a region with several lines (the head is one: painted solid under its eyes)
        await click_at(pg, await pg.evaluate(f'window.__regionPoint({big["r"]})'))
        check(await pg.inner_text('#sTitle') == big['name'], f'clicking the artwork selects {big["name"]}')
        lines = await pg.evaluate('window.__lines()')
        check(len(lines) > 1 and 'no line picked' in await pg.inner_text('#lineInfo') and await pg.is_disabled('#kPlus'), f'{len(lines)} lines; − and + wait for one to be picked')
        shared = next((l for l in lines if l['shared'] == 2), lines[0])
        await click_at(pg, shared['at']); info = await pg.inner_text('#lineInfo')
        check('picked' in info and 'no line' not in info, f'clicking a line picks it ("{info}")')
        svg0 = await pg.evaluate('window.__svg()'); k0 = await kval(pg)
        await pg.click('#kPlus'); check(await kval(pg) == k0 + 1, f'+ adds a point to the line ({k0} -> {k0 + 1})')
        await pg.click('#kMinus'); check(await pg.evaluate('window.__svg()') == svg0, '− takes it back')
        marks = await pg.evaluate('window.__marks()')
        if marks:
            s0 = sum(map(len, [o['sharp'] for o in await objs(pg)])); await click_at(pg, marks[0]); await ready(pg)
            check(await pg.evaluate('window.__svg()') != svg0, 'a corner of a line switches')
        await pg.screenshot(path=f'{SHOTS}/bee-selected.png')
        check(not errs, f'no page errors ({errs})')

        print('Stop, then Best fit all')
        await pg.evaluate('localStorage.clear()'); await pg.reload()
        await pg.set_input_files('#imageFile', os.path.join(ROOT, 'test/images/bee.png'))
        await pg.wait_for_function("document.getElementById('busyText').textContent.startsWith('Fitting')", timeout=60000)
        await pg.screenshot(path=f'{SHOTS}/fitting.png')   # (no wait first: the bee's fit can be done in under a second)
        await pg.click('#busyStop'); await ready(pg)
        check(await pg.evaluate('window.__svg()') is not None, 'stopped: every line has a quicker fit')
        check('on' not in (await pg.get_attribute('#sBest', 'class')), 'Best fit all is not lit after a stop')
        await pg.click('#sBest'); await ready(pg)
        full = await pg.evaluate('window.__svg()')
        await pg.evaluate('localStorage.clear()'); await pg.reload(); await pg.set_input_files('#imageFile', os.path.join(ROOT, 'test/images/bee.png')); await ready(pg)
        check(await pg.evaluate('window.__svg()') == full, 'Best fit all finishes them: the same SVG as an uninterrupted fit')
        check(not errs, f'no page errors ({errs})')

        print('an older working file with pins')
        await pg.evaluate('localStorage.clear()'); await pg.reload()
        await pg.set_input_files('#imageFile', os.path.join(ROOT, 'test/images/cat.png')); await ready(pg)
        old = os.path.join(TMP, 'old.json'); json.dump({'image': 'cat.png', 'shapes': 34, 'pins': {'2': [100, 900]}, 'offset': {'5': 1}}, open(old, 'w'))
        await pg.set_input_files('#workFile', old); await pg.wait_for_timeout(500); await ready(pg); note = await pg.inner_text('#workNote')
        check('2 pinned points' in note and 'left out' in note, f'it says the pins were left out ("{note}")')

        print('detection settings (cat)')
        q = await ctx.new_page(); e4 = []; q.on('pageerror', lambda e: e4.append(str(e))); q.on('console', lambda m: e4.append(m.text) if m.type == 'error' else None)
        await q.goto(page_url('cat.html')); await q.evaluate('localStorage.clear()'); await q.reload(); await settled(q)
        base = open(os.path.join(ROOT, 'test/fixtures/cat.baseline.svg')).read()
        await q.click('#tab-source'); await q.wait_for_selector('#detectGroup', state='visible')   # the panel shows a moment after its tab is clicked
        check(await q.is_visible('#detectGroup') and await q.is_hidden('#d-colors') and await q.is_hidden('#d-pinch') and await q.is_disabled('#dReset'), 'Detection group; no color tolerance or pinch points on one ink; Reset off at the defaults')
        vals = [await q.input_value(f'#d-{k}') for k in ('fit', 'rounding', 'speck')]
        check(vals == ['2.5', '2.5', '4.7'] and await q.inner_text('#dNoise') == '0.16' and await q.inner_text('#dFitPx') == '0.40', f'defaults shown ({vals}, noise {await q.inner_text("#dNoise")} px)')
        timing = {}
        async def change(how, what):
            t0 = time.time(); await how(); await q.wait_for_timeout(50); await settled(q)
            tm = await q.evaluate('window.__timing'); timing[what] = (round(time.time() - t0, 2), tm.get('detect')); return tm
        # fit tolerance: five quick steps down make one refit
        async def fit_down():
            for _ in range(5): await q.click('#detect .step[data-k="fit"] button[data-d="-1"]')
        await change(fit_down, 'fit 2.5 -> 2.0')
        d = await q.evaluate('window.__detect()'); pts2 = int(await q.inner_text('#tPts'))
        check(d['applied']['fit'] == 2 and pts2 > CAT_PTS and await q.inner_text('#dFitPx') == '0.32', f'fit tolerance 2.0: refitted, {pts2} points (> {CAT_PTS})')
        await q.fill('#d-fit', '3'); await change(lambda: q.press('#d-fit', 'Enter'), 'fit -> 3.0')
        pts3 = int(await q.inner_text('#tPts')); check(pts3 < CAT_PTS, f'fit tolerance 3.0: {pts3} points (< {CAT_PTS})')
        await q.fill('#d-fit', 'abc'); await q.press('#d-fit', 'Enter'); check(await q.input_value('#d-fit') == '3.0', 'bad input is put back')
        await change(lambda: q.click('#dReset'), 'reset (fit)')
        check(await q.evaluate('window.__svg()') == base and await q.is_disabled('#dReset'), 'Reset: the default SVG, byte for byte')
        # corner rounding
        corners = lambda: q.evaluate('window.__objs().reduce((t, o) => t + o.corners, 0)')
        c12 = await corners(); await q.fill('#d-rounding', '0.9'); await change(lambda: q.press('#d-rounding', 'Enter'), 'rounding 2.5% -> 0.9% (8 px)')
        c8 = await corners(); svg8 = await q.evaluate('window.__svg()')
        check(c8 < c12 and svg8 != base, f'corner rounding 0.9% (8 px): {c8} corners (was {c12}), refitted')
        await q.fill('#d-rounding', '4'); await change(lambda: q.press('#d-rounding', 'Enter'), 'rounding 0.9% -> 4% (37 px)'); c20 = await corners()
        print(f'        corners at 0.9 / 2.5 / 4 % (8 / 23 / 37 px): {c8} / {c12} / {c20}')
        await change(lambda: q.click('#dReset'), 'reset (corner)'); check(await q.evaluate('window.__svg()') == base, 'Reset: as recorded')
        # smallest shape kept: traced again
        await q.fill('#d-speck', '30'); await change(lambda: q.press('#d-speck', 'Enter'), 'smallest shape 4.7 -> 30 (trace again)')
        hid = [o['name'] for o in await objs(q) if o['hidden']]; note = await q.inner_text('#detectNote')
        check(len(hid) > 0 and 'too small' in note, f'smallest shape 30 px across: {len(hid)} shapes start hidden ("{note}")')
        await change(lambda: q.click('#dReset'), 'reset (trace again)'); check(await q.evaluate('window.__svg()') == base and not [o for o in await objs(q) if o['hidden']], 'Reset: every shape back, as recorded')
        # per-shape choices survive a fit tolerance change
        await q.click('#tab-shapes'); await pick(q, 11); await q.click('#kPlus'); await q.click('#kPlus')
        await pick(q, 20); await q.click('#cSharp'); await settled(q)
        await (await row(q, 1)).locator('.eye').click(); await pick(q, 2); await q.click('#fillRow button[data-f="0"]')
        await open_list(q); r5 = q.locator('#list .srow.top .handle').nth(4); await r5.focus(); await q.keyboard.press('ArrowUp'); await q.wait_for_timeout(80)
        ch0 = await q.evaluate('window.__choices()')
        await q.click('#tab-source'); await q.fill('#d-fit', '2'); await change(lambda: q.press('#d-fit', 'Enter'), 'fit with choices')
        ch1 = await q.evaluate('window.__choices()'); det = ch1.pop('detect', None)
        check(ch1 == ch0 and det == {'fit': 2}, 'a fit tolerance change keeps every choice (points, corners, hidden, fill, order)')
        await q.click('#tab-export'); work = await download(q, '#svWork'); wj = json.load(open(work)); check(wj.get('detect') == {'fit': 2}, 'the working file keeps the setting')
        await q.reload(); await settled(q); check((await q.evaluate('window.__detect()'))['applied']['fit'] == 2, 'and the browser keeps it')
        await q.click('#tab-source'); await change(lambda: q.click('#dReset'), 'reset with choices')

        print('cut-outs (cat)')
        await q.evaluate('localStorage.clear()'); await q.reload(); await settled(q)
        await q.click('#tab-export'); await q.check('#xIds'); await q.click('#tab-shapes'); await open_list(q)
        rows = await q.evaluate('window.__rows()'); names = [r['name'] for r in rows]
        a, ia = names.index('Shape 21'), names.index('Shape 34')
        check(ia == a + 1 and rows[ia]['level'] == 1 and not rows[ia]['handle'] and rows[ia]['inside'] == 'Shape 21', 'the inside of the A is listed under the A, indented')
        check(await q.locator('#list .srow[data-k="33"] .handle').count() == 0 and 'cut out' in await q.inner_text('#list .srow[data-k="33"]'), 'with no handle, tagged cut out')
        el = await q.evaluate("""(() => { const c = document.querySelector('#list .srow[data-k="33"]'), p = document.querySelector('#list .srow[data-k="20"]'), b = getComputedStyle(c, '::before');
          const x = e => e.querySelector('input[type=checkbox]').getBoundingClientRect().x;
          return { same: c.parentElement === p.parentElement, content: b.content, left: parseFloat(b.borderLeftWidth), bottom: parseFloat(b.borderBottomWidth), color: b.borderLeftColor,
                   ink: getComputedStyle(document.getElementById('app')).getPropertyValue('--ink').trim(), indent: x(c) - x(p), elbowX: c.getBoundingClientRect().x + parseFloat(b.left) - p.querySelector('input[type=checkbox]').getBoundingClientRect().x }; })()""")
        check(el['same'] and el['content'] != 'none' and el['left'] > 0 and el['bottom'] > 0 and el['indent'] >= 20, f"it is indented ({el['indent']:.0f} px) and joined to the A by an elbow line ({el['left']} px, {el['color']}; the muted line color {el['ink']}), in the A's block")
        await q.locator('#list .srow[data-k="33"]').scroll_into_view_if_needed(); await q.screenshot(path=f'{SHOTS}/cat-cutouts.png')
        await q.locator('#list').screenshot(path=f'{SHOTS}/cat-cutouts-list.png')
        hd = q.locator('#list .srow[data-k="20"] .handle'); await hd.focus()
        for _ in range(3): await q.keyboard.press('ArrowUp')
        rows2 = await q.evaluate('window.__rows()'); n2 = [r['name'] for r in rows2]
        check(n2.index('Shape 21') < a and n2.index('Shape 34') == n2.index('Shape 21') + 1, 'it moves with the A (arrow keys)')
        # the A dragged down three layers with the mouse: its cut-out goes with it, in one block
        T = [r['name'] for r in rows2 if r['level'] == 0]; ai = T.index('Shape 21')
        await q.locator('#list .srow[data-k="20"]').scroll_into_view_if_needed()
        hb = await q.locator('#list .srow[data-k="20"] .handle').bounding_box(); tb = await q.locator(f'#list .lblock:has(> .srow[data-k="{int(T[ai + 3].split()[1]) - 1}"])').bounding_box()
        await q.mouse.move(hb['x'] + 9, hb['y'] + 11); await q.mouse.down()
        ty = tb['y'] + tb['height'] - 4
        for k in range(1, 11): await q.mouse.move(hb['x'] + 9, hb['y'] + 11 + (ty - hb['y'] - 11) * k / 10); await q.wait_for_timeout(15)
        await q.wait_for_timeout(60)
        both = await q.evaluate("(() => { const b = document.querySelector('#list [data-dnd-dragging]'); return b ? [...b.querySelectorAll('.srow')].map(r => r.dataset.k) : null; })()")
        await q.mouse.up(); await q.wait_for_timeout(150)
        rows2 = await q.evaluate('window.__rows()'); n2 = [r['name'] for r in rows2]; T2 = [r['name'] for r in rows2 if r['level'] == 0]
        check(both == ['20', '33'] and T2.index('Shape 21') == ai + 3 and n2.index('Shape 34') == n2.index('Shape 21') + 1, f'dragged with the mouse, the A and its cut-out move as one block ({both}, {ai} -> {T2.index("Shape 21")})')
        hd = q.locator('#list .srow[data-k="20"] .handle'); await hd.focus()
        for _ in range(3): await q.keyboard.press('ArrowUp')
        sv = await q.evaluate('window.__svg()'); line = next(x for x in sv.split('\n') if 'shape-21"' in x)
        check(line.count('M') == 2 and 'shape-34"' not in sv, 'in the SVG it is a hole in the A, not a path of its own')
        await pick(q, 33); lab = await q.inner_text('#fillRow button[data-f="-1"]'); tip = await q.get_attribute('#fillRow button[data-f="-1"]', 'title')
        check(lab == 'Cut out of shape 21' and 'shape 21' in tip and 'on' in await q.get_attribute('#fillRow button[data-f="-1"]', 'class'), f'Fill offers "{lab}" for it ("{tip}"), chosen')
        await q.click('#fillRow button[data-f="0"]')
        rows3 = await q.evaluate('window.__rows()'); r34 = next(r for r in rows3 if r['name'] == 'Shape 34'); sv3 = await q.evaluate('window.__svg()')
        ids = [int(x.split('"')[0]) for x in sv3.split('id="shape-')[1:]]
        check(r34['level'] == 0 and r34['handle'] and 34 in ids and ids.index(34) > ids.index(21), 'a color makes it a layer of its own, painted above the A')
        check(next(x for x in sv3.split('\n') if 'shape-21"' in x).count('M') == 1, 'and the A is solid')
        await q.click('#fillRow button[data-f="-1"]'); rows4 = await q.evaluate('window.__rows()'); sv4 = await q.evaluate('window.__svg()')
        check(next(r for r in rows4 if r['name'] == 'Shape 34')['level'] == 1 and sv4 == sv, 'Cut out nests it again: the same SVG as before')
        await pick(q, 20); check(await q.inner_text('#fillRow button[data-f="-1"]') == 'No fill' and 'inside another' in await q.get_attribute('#fillRow button[data-f="-1"]', 'title'), 'a shape not inside another has a plain "No fill" (its tooltip says why)')
        check(not e4, f'no page errors ({e4})')

        print('detection settings and holes (bee)')
        await q.goto(page_url('bee.html')); await q.evaluate('localStorage.clear()'); await q.reload(); await settled(q)
        bee0 = await q.evaluate('window.__svg()'); n_obj = len(await objs(q))
        await q.click('#tab-source'); await q.wait_for_selector('#detectGroup', state='visible'); check(await q.is_visible('#d-colors') and await q.input_value('#d-colors') == '28', 'color tolerance shown for several colors')
        await q.screenshot(path=f'{SHOTS}/bee-source-detect.png')
        await q.fill('#d-fit', '2'); await change(lambda: q.press('#d-fit', 'Enter'), 'bee fit 2.0')
        await q.fill('#d-fit', '3'); await change(lambda: q.press('#d-fit', 'Enter'), 'bee fit 3.0')
        await q.fill('#d-rounding', '4'); await change(lambda: q.press('#d-rounding', 'Enter'), 'bee rounding 4% (20 px)')
        await q.fill('#d-colors', '120'); await change(lambda: q.press('#d-colors', 'Enter'), 'bee colors 28 -> 120 (trace again)')
        note = await q.inner_text('#detectNote'); n1 = len(await objs(q))
        check(n1 != n_obj and 'regions changed' in note, f'color tolerance 120: {n1} regions (was {n_obj}); "{note}"')
        await change(lambda: q.click('#dReset'), 'bee reset'); check(await q.evaluate('window.__svg()') == bee0, 'Reset: the bee as before')
        # Pinch points: a slider from claws (0) to connect (1, the default); a change traces again
        check(await q.is_visible('#d-pinch') and await q.input_value('#d-pinch') == '1', 'Pinch points shown, at connect')
        await change(lambda: q.fill('#d-pinch', '0'), 'bee pinch 0 (trace again)')
        check((await q.evaluate('window.__detect()'))['applied']['pinch'] == 0 and not await q.is_disabled('#dReset'), 'Pinch points at claws: traced again with it')
        await change(lambda: q.click('#dReset'), 'bee reset after pinch'); check(await q.evaluate('window.__svg()') == bee0 and await q.input_value('#d-pinch') == '1', 'Reset: back at connect, the bee as before')
        # Simplify (for photographs): off, with its two numbers hidden; on, the picture is traced again and they show
        check(await q.is_visible('#d-simplify') and not await q.is_checked('#d-simplify') and await q.is_hidden('#d-areas') and await q.is_hidden('#d-ncolors'), 'Simplify off; Areas and Colors hidden')
        await change(lambda: q.check('#d-simplify'), 'bee simplify on (trace again)')
        a0 = int(await q.input_value('#d-areas')); most = int(await q.inner_text('#dAreasMost')); c0 = int(await q.input_value('#d-ncolors'))
        check(await q.is_visible('#d-areas') and 1 < a0 <= most and c0 >= 2, f'Simplify on: {a0} areas of {most}, {c0} colors')
        await change(lambda: q.click('#dAreasW button[data-d="-1"]'), 'bee areas one step down'); a1 = int(await q.input_value('#d-areas')); n_dn = len(await objs(q))
        await change(lambda: q.click('#dAreasW button[data-d="1"]'), 'bee areas one step up'); a2 = int(await q.input_value('#d-areas')); n_up = len(await objs(q))
        check(a1 < a0 and a2 > a1 and n_up >= n_dn, f'Areas steps both ways: {a0} -> {a1} -> {a2} ({n_dn} then {n_up} regions)')
        await q.fill('#d-ncolors', '2'); await change(lambda: q.press('#d-ncolors', 'Enter'), 'bee colors 2')
        check(len((await q.evaluate('window.__detect()'))['applied']) and int(await q.input_value('#d-ncolors')) == 2, 'Colors: two')
        await change(lambda: q.click('#dReset'), 'bee reset after simplify'); check(await q.evaluate('window.__svg()') == bee0 and await q.is_hidden('#d-areas'), 'Reset: Simplify off, the bee as before')
        await q.click('#tab-shapes'); await open_list(q)
        rows = await q.evaluate('window.__rows()'); r10 = next(r for r in rows if r['name'] == 'Region 10')
        check(r10['level'] == 0 and r10['inside'] == 'Region 17', 'a filled region in a hole of another is a layer of its own')
        h0 = (await by_name(q, 'Region 17'))['pts']
        i10 = next(o['i'] for o in await objs(q) if o['name'] == 'Region 10'); await pick(q, i10)
        lab = await q.inner_text('#fillRow button[data-f="-1"]'); check(lab == 'Cut out of region 17', f'its Fill offers "{lab}"')
        await q.click('#fillRow button[data-f="-1"]'); rows = await q.evaluate('window.__rows()'); names = [r['name'] for r in rows]
        check(names.index('Region 10') == names.index('Region 17') + 1 and rows[names.index('Region 10')]['level'] == 1, 'cut out: listed under Region 17')
        check(await q.evaluate('window.__svg()') != bee0, 'and left out of the SVG (the hole shows what is behind)')
        await ready(q); h1 = (await by_name(q, 'Region 17'))['pts']
        check(h1 > h0, f'the head was painted solid under its filled eye; cut out, the eye is a hole in it ({h0} -> {h1} points)')
        await open_list(q); await q.locator(f'#list .srow[data-k="{i10}"]').scroll_into_view_if_needed(); await q.screenshot(path=f'{SHOTS}/bee-cutouts.png'); await close_list(q)
        fsz = set()
        for t in ['source', 'shapes', 'export']:
            await q.click(f'#tab-{t}'); await q.wait_for_timeout(60)
            fsz |= set(await q.evaluate("[...new Set([...document.querySelectorAll('body *')].filter(e => e.getClientRects().length).map(e => getComputedStyle(e).fontSize))]"))
        fsz = sorted(fsz)
        check(set(fsz) <= {'12px', '14px', '16px', '20px'}, f'font sizes in use: {fsz}')
        check(not e4, f'no page errors ({e4})')
        print('        timings (wall s from the change, incl. 350 ms wait; page ms from apply to fitted):')
        for k, v in timing.items(): print(f'          {k}: {v[0]} s, {v[1]} ms')
        await q.close()

        print('preloaded build')
        await pg.evaluate('localStorage.clear()')
        pg2 = await ctx.new_page(); errs2 = []; pg2.on('pageerror', lambda e: errs2.append(str(e)))
        await pg2.goto(page_url('cat.html'))
        await pg2.wait_for_function("document.querySelector('#title').textContent === 'cat.png'", timeout=60000)
        check(not await pg2.is_visible('#drop'), 'dist/cat.html opens straight into the cat')
        await ready(pg2); check(await pg2.inner_text('#tPts') == str(CAT_PTS), f'{CAT_PTS} points')
        nw = await pg2.evaluate('window.__workers()'); check(nw > 0 and pg2.url.startswith('file://'), f'from file://, fitted in {nw} workers')
        print('        timing', await pg2.evaluate('window.__timing'))
        async with ctx.expect_page() as gp: await pg2.click('#guideBtn')
        g = await gp.value; await g.wait_for_load_state()
        check(g.url.startswith('blob:') and 'How it works' in await g.inner_text('body'), 'its Guide opens from inside the file (a Blob)')
        await g.close()
        check(not errs2, f'no page errors ({errs2})')
        # the bee in the page: the same SVG as the command line writes (the same modules, in Node)
        await pg2.goto(page_url('bee.html')); await ready(pg2)
        cli = subprocess.run(['node', os.path.join(ROOT, 'cli.mjs'), 'export', os.path.join(ROOT, 'test/images/bee.png'), '-o', os.path.join(TMP, 'bee-cli.svg')], capture_output=True, text=True, timeout=600)
        check(cli.returncode == 0 and await pg2.evaluate('window.__svg()') == open(os.path.join(TMP, 'bee-cli.svg')).read(), 'dist/bee.html: the same SVG as `node cli.mjs export bee.png`')
        print('        timing', await pg2.evaluate('window.__timing'))
        check(not errs2, f'no page errors ({errs2})')
        await pg2.close(); await pg.close()

        if '--no-shots' not in sys.argv:
            print('screenshots: every tab, cat and bee, light and dark, desktop, phone, panels at the bottom')
            for name in ['cat', 'bee']:
                for scheme in ['light', 'dark']:
                    for size, vp, anchor in [('desktop', (1400, 900), 'right'), ('phone', (390, 844), 'bottom'), ('bottom', (1280, 900), 'bottom')]:
                        c2 = await b.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, device_scale_factor=1 if size != 'phone' else 2)
                        q = await c2.new_page(); e3 = []; q.on('pageerror', lambda e: e3.append(str(e)))
                        await q.goto(page_url(f'{name}.html')); await q.evaluate(f"localStorage.removeItem('vector-tracer:layout'); localStorage.setItem('vector-tracer:panel', JSON.stringify({{anchor: '{anchor}'}}))"); await q.reload(); await ready(q)
                        for t in ['source', 'shapes', 'export']:
                            await q.click(f'#tab-{t}'); await q.wait_for_timeout(80)
                            if t == 'shapes': await q.click('#sPick'); await q.wait_for_timeout(80)
                            await q.screenshot(path=f'{SHOTS}/{name}-{scheme}-{size}-{t}.png')
                        check(not e3, f'{name} {scheme} {size}: no page errors ({e3})')
                        await c2.close()
        await b.close()
    print('\n' + ('ALL PASSED' if not failures else f'{len(failures)} FAILED: ' + '; '.join(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
