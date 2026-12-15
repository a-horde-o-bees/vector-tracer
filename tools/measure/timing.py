"""Timing in headless Chrome (not part of the test suite): trace and fit for the cat and the bee, with and without
workers; the background pass that works out the counts below best fit (how long after best fit is shown until every
outline has them); one corner switch; three − steps below best fit once that pass is done. Checks the SVG is the
same both ways.
    node build.mjs --image test/images/cat.png --out dist/cat.html && node build.mjs --image test/images/bee.png --out dist/bee.html
    python3 tools/measure/timing.py
"""
import asyncio, os, time
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


async def one(b, name, hashpart):
    pg = await b.new_page(viewport={'width': 1400, 'height': 1000}); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script("try { localStorage.clear(); } catch (e) {}")   # no choices remembered from earlier runs
    await pg.goto('file://' + os.path.join(ROOT, 'dist', name + '.html') + hashpart)
    await pg.wait_for_function('window.__ready', timeout=300000)
    tm = await pg.evaluate('window.__timing'); svg = await pg.evaluate('window.__svg()'); nw = await pg.evaluate('window.__workers ? window.__workers() : 0')
    await pg.click('#tab-export'); pts = await pg.inner_text('#tPts'); await pg.click('#tab-shapes')
    out = {'trace': tm['trace'], 'fit': tm['fit'], 'workers': nw, 'points': pts}
    # responsiveness while the background pass runs
    worst = 0
    for _ in range(10):
        t = time.time(); await pg.evaluate('1'); worst = max(worst, (time.time() - t) * 1000); await pg.wait_for_timeout(100)
    await pg.wait_for_function('window.__lowered', timeout=300000)
    out['lower'] = (await pg.evaluate('window.__timing'))['lower']; out['answers within ms'] = round(worst)
    objs = await pg.evaluate('window.__objs()'); big = max((o for o in objs if o['corners']), key=lambda o: o['pts'])
    await pg.click('#sPick'); await pg.locator(f'#list .srow[data-k="{big["i"]}"] .name').click(); await pg.wait_for_timeout(200)
    box = await pg.locator('#stage').bounding_box()
    if name == 'bee':
        lines = await pg.evaluate('window.__lines()')
        ln = max(lines, key=lambda l: l['k']); await pg.mouse.click(box['x'] + ln['at'][0], box['y'] + ln['at'][1]); await pg.wait_for_timeout(100)
    marks = await pg.evaluate('window.__marks()')
    t = time.time(); await pg.mouse.click(box['x'] + marks[0][0], box['y'] + marks[0][1]); await pg.wait_for_function('window.__ready'); out['corner'] = round((time.time() - t) * 1000)
    await pg.mouse.click(box['x'] + marks[0][0], box['y'] + marks[0][1]); await pg.wait_for_function('window.__ready'); await pg.wait_for_function('window.__lowered', timeout=300000)
    if name == 'cat': await pg.locator('#list .srow[data-k="1"] .name').click(); await pg.wait_for_timeout(200)   # the head
    lines = await pg.evaluate('window.__lines()')
    if lines: ln = max(lines, key=lambda l: l['k']); await pg.mouse.click(box['x'] + ln['at'][0], box['y'] + ln['at'][1]); await pg.wait_for_timeout(100)
    k0 = await pg.inner_text('#sKVal'); t = time.time(); n = 0
    for _ in range(3):
        if not await pg.is_enabled('#kMinus'): break
        await pg.click('#kMinus'); await pg.wait_for_function('window.__ready'); n += 1
    out['minus'] = f"{n} steps in {round((time.time() - t) * 1000)} ms ({k0} -> {await pg.inner_text('#sKVal')})"
    out['errors'] = errs; await pg.close(); return out, svg


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-background-networking', '--disable-component-update'])
        for name in ('cat', 'bee'):
            a, sa = await one(b, name, ''); c, sc = await one(b, name, '#noworkers')
            print(f'{name}: workers {a}\n{name}: no workers {c}\n{name}: same SVG both ways: {sa == sc}')
        await b.close()
asyncio.run(main())
