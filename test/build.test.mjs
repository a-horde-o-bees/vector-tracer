// The single-file build: everything inlined, nothing loaded from elsewhere, and the script parses. The build needs
// esbuild (`npm install`); without it these tests are skipped and the rest of the suite runs as before. The test
// below them needs nothing installed: the tracer, fitter and command line use no libraries.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, imagePath } from './helpers.mjs';

const hasEsbuild = (() => { try { createRequire(import.meta.url).resolve('esbuild'); return true; } catch (e) { return false; } })();
const skip = hasEsbuild ? false : 'esbuild is not installed (npm install)';
const load = () => import('../build.mjs');

test('build is one self-contained file', { skip }, async () => {
  const { build, bundle } = await load(), html = build();
  assert.ok(!/<script[^>]+src=/.test(html) && !/<link[^>]+href=/.test(html), 'no external scripts or styles');
  assert.ok(!/\bimport\s*\{/.test(html) && !/\bimport\s*\(/.test(html), 'no module imports left');
  assert.match(html, /\.dv-dockview/, "dockview's stylesheet is inlined");
  const page = bundle(path.join(ROOT, 'src', 'app.js'));
  new Function(page.code);   // parses
  assert.deepEqual(page.libs.map(l => l.name).filter(n => !n.startsWith('@dnd-kit/')).sort(), ['@preact/signals-core', 'dockview-core']);
  for (const l of page.libs) {
    assert.ok(/^(MIT|0BSD)$/.test(l.license), `${l.name}: ${l.license}`);
    assert.ok(html.includes(`${l.name} ${l.version} (${l.license})`) && l.text && html.includes(l.text.split('\n')[0]), `${l.name}: its licence notice is in the page`);
  }
  assert.deepEqual(bundle(path.join(ROOT, 'src', 'fitworker-entry.js')).libs, [], 'the worker uses no libraries');
});
test('build with an image opens into it', { skip }, async () => {
  const { build } = await load(), html = build({ image: imagePath('shapes') });
  assert.match(html, /window\.__PRELOAD = \{"name":"shapes\.png","type":"image\/png","data":"iVBOR/);
});

// every module the tests, the command line and the fitting worker load imports only relative files and Node's own
// modules: no library, so `node --test` and `node cli.mjs` run without node_modules
test('the tracer, fitter and command line use no libraries', () => {
  const seen = new Set(), bad = [];
  const visit = file => {
    if (seen.has(file)) return; seen.add(file);
    const code = fs.readFileSync(file, 'utf8');
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm)) {
      const spec = m[1] || m[2] || m[3];
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec));
      else if (!spec.startsWith('node:')) bad.push(`${path.relative(ROOT, file)} imports ${spec}`);
    }
  };
  const entries = ['cli.mjs', 'src/fitworker-entry.js', 'src/name.js', 'src/raster.js', 'src/detect.js', 'src/model.js', 'src/regionmodel.js', 'src/svg.js', 'src/png.js'];
  for (const t of fs.readdirSync(path.join(ROOT, 'test'))) if (t.endsWith('.test.mjs') && t !== 'build.test.mjs') entries.push(`test/${t}`);
  for (const e of entries) visit(path.join(ROOT, e));
  assert.deepEqual(bad, []);
  assert.ok(![...seen].some(f => /src[\\/]app\.js$|src[\\/]ui[\\/]/.test(f)), 'no page code');
  assert.ok(seen.size > 20, `${seen.size} modules checked`);
});
