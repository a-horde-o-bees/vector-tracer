#!/usr/bin/env node
// Build the page into one self-contained HTML file (styles, every module and the libraries inlined, no requests),
// which works from file:// and from any static host.
//
//   node build.mjs                                      -> dist/index.html (opens empty)
//   node build.mjs --image logo.png --out dist/logo.html  opens straight into that image
//   node build.mjs --work "logo Vector Tracer.json" --out dist/logo.html
//                                                        ...into a working file (its image and choices)
//   --image and --work together: that image, with the working file's choices.
// The guide (src/guide.html) is written next to the output as guide.html, and is also carried inside the page.
//
// Needs `npm install` first: the page code is bundled with esbuild (a dev dependency), together with the two
// libraries the page uses (dockview-core for the panels, @dnd-kit/dom for dragging layers). The licence of every
// library that ends up in the page is written into it (see THIRD-PARTY.md). The fitting worker is bundled from
// src/fitworker-entry.js, which uses only the dependency-free modules.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from './src/name.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url)), SRC = path.join(ROOT, 'src');
const require = createRequire(import.meta.url);
// the product name (src/name.js) in place of %APP_NAME% in the page and the guide
export const named = text => text.replace(/%APP_NAME%/g, APP_NAME);

function args(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) throw new Error(`unexpected argument ${t}`);
    a[t.slice(2)] = argv[++i];
  }
  return a;
}

// esbuild, loaded only when a build is made (the Node tests of the tracer and fitter never need it)
export function esbuild() {
  try { return require('esbuild'); }
  catch (e) { throw new Error('esbuild is not installed: run `npm install` first'); }
}

// the libraries a bundle took code from: { name, version, license, text } from each package's own files
function licences(metafile) {
  const seen = new Map();
  for (const file of Object.keys(metafile.inputs)) {
    const m = file.replace(/\\/g, '/').match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//); if (!m || seen.has(m[1])) continue;
    const dir = path.join(ROOT, 'node_modules', m[1]), pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const lic = fs.readdirSync(dir).find(f => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
    seen.set(m[1], { name: pkg.name, version: pkg.version, license: pkg.license, text: lic ? fs.readFileSync(path.join(dir, lic), 'utf8').trim() : '' });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// one entry module -> one classic script (an IIFE), and the libraries in it
export function bundle(entry, { minify = true } = {}) {
  const r = esbuild().buildSync({
    entryPoints: [entry], bundle: true, format: 'iife', write: false, metafile: true, minify, target: 'es2022',
    legalComments: 'none', charset: 'utf8', logLevel: 'silent', absWorkingDir: ROOT,
  });
  return { code: r.outputFiles[0].text, libs: licences(r.metafile) };
}

// dockview-core ships its stylesheet inside its standalone build (it injects a <style> when that build loads); the
// module build the page bundles has none, so the stylesheet is read from there and inlined like app.css
export function dockviewCss() {
  const file = require.resolve('dockview-core/dist/dockview-core.js'), s = fs.readFileSync(file, 'utf8');
  const m = s.match(/\.textContent = ("(?:[^"\\]|\\.)*");/);
  if (!m) throw new Error('dockview-core: its stylesheet was not found in dist/dockview-core.js');
  const css = JSON.parse(m[1]); if (!css.includes('.dv-dockview')) throw new Error('dockview-core: unexpected stylesheet');
  return esbuild().transformSync(css, { loader: 'css', minify: true }).code;
}

// the licence notices of the libraries, as a comment at the top of the page script
const notice = libs => libs.length ? `/*! ${APP_NAME} includes the following third-party software.\n\n` +
  libs.map(l => `${l.name} ${l.version} (${l.license})\n\n${l.text}`).join('\n\n----\n\n').replace(/\*\//g, '* /') + '\n*/\n' : '';

export function build(opts = {}) {
  let html = named(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8'));
  const page = bundle(path.join(SRC, 'app.js')), work = bundle(path.join(SRC, 'fitworker-entry.js'));
  if (work.libs.length) throw new Error(`the fitting worker must not use libraries (${work.libs.map(l => l.name).join(', ')})`);
  const safe = t => t.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  const js = safe(notice(page.libs) + page.code);
  const css = `${dockviewCss()}\n/* ---- the page */\n${fs.readFileSync(path.join(SRC, 'app.css'), 'utf8')}`.replace(/<\/style/gi, '<\\/style');
  // the fitting worker, as source text: the page starts it from a Blob, which works from file:// too
  const worker = `<script>window.__WORKER_SRC = ${JSON.stringify(work.code).replace(/</g, '\\u003c')};</script>\n`;
  const link = '<link rel="stylesheet" href="app.css">', tag = '<script type="module" src="app.js"></script>';
  if (!html.includes(link) || !html.includes(tag)) throw new Error('src/index.html: stylesheet link or module script not found');
  // the guide, inside the page too: a single-file build has no guide.html next to it, so it opens this from a Blob
  const single = !!(opts.image || opts.work), guide = named(fs.readFileSync(path.join(SRC, 'guide.html'), 'utf8'));
  let pre = `<script>window.__GUIDE = ${JSON.stringify(guide).replace(/</g, '\\u003c')};${single ? ' window.__SINGLE = true;' : ''}</script>\n`;
  if (opts.image || opts.work) {
    const p = {};
    if (opts.image) { const b = fs.readFileSync(opts.image); p.name = path.basename(opts.image); p.type = /\.png$/i.test(opts.image) ? 'image/png' : ''; p.data = b.toString('base64'); }
    if (opts.work) p.work = JSON.parse(fs.readFileSync(opts.work, 'utf8'));
    pre += `<script>window.__PRELOAD = ${JSON.stringify(p).replace(/</g, '\\u003c')};</script>\n`;
  }
  html = html.replace(link, () => `<style>\n${css}</style>`).replace(tag, () => `${pre}${worker}<script>\n${js}</script>`);
  return html;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = args(process.argv.slice(2)), out = a.out || path.join(ROOT, 'dist', 'index.html');
  const html = build({ image: a.image, work: a.work });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log(`wrote ${path.relative(process.cwd(), out)} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`);
  const g = path.join(path.dirname(out), 'guide.html');   // the guide as a page of its own, next to the page
  fs.writeFileSync(g, named(fs.readFileSync(path.join(SRC, 'guide.html'), 'utf8'))); console.log(`wrote ${path.relative(process.cwd(), g)}`);
}
