#!/usr/bin/env node
// Vector Tracer on the command line: the same modules as the page, run in Node (no dependencies).
//
//   node cli.mjs export logo.png                      SVG, every shape at its own best fit
//   node cli.mjs export "logo Vector Tracer.json"        SVG from a working file saved in the page (image inside)
//   node cli.mjs export logo.png --settings work.json SVG from an older working file (choices only)
//   node cli.mjs shapes logo.png                      noise floor and each shape's best fit
//
// Export options: --crop image|tight, --pad N (percent), --square, --title TEXT, --precision 0|1|2,
// --minify, --ids (one named path per shape), --fill COLOR (one color for every filled shape), -o FILE.
// Images with several colors become regions that share their boundary lines; --open-seams leaves out the thin
// strokes that close anti-aliasing seams between touching colors; --stacked uses the old stacked shapes instead.
// Detection settings (as in the page's Source tab): --fit-tolerance X (x the noise floor, default 2.5),
// --corner-rounding PCT (largest corner rounding, % of the drawing's longer side, default 2.5), --smallest PX (smallest shape kept, px across; default:
// the image's own), --color-tolerance N (multi-color images, default 28). For a photograph or a shaded picture:
// --simplify (smooth it and join areas across weak borders), with --areas N and --color-count N to say how many areas
// and colors to keep (default: the picture's own). --pinch X (0 to 1): where bands narrow past what the pixels can show,
// 0 draws them ending in claw points, 1 (the default) connects them through.
// A working file carries its own export options and detection settings; options given here override them.
// Images: PNG only (the page also reads anything the browser can decode).
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { decodePNG, isPNG } from './src/png.js';
import { runSync } from './src/trace/trace.js';
import { traceImage, createRegionModel, compute, applyRegionSettings, svgRegions, objPoints } from './src/regionmodel.js';
import { createModel, presetShapes, applySettings, fitShape, svgOf, readWorkingFile } from './src/model.js';
import { readDetect, traceOptions, savedDetect } from './src/detect.js';
import { roundingPx } from './src/prep.js';

const USAGE = `usage: node cli.mjs export IMAGE.png|WORKFILE.json [--settings WORKFILE.json] [options] [-o OUT.svg]
       node cli.mjs shapes IMAGE.png|WORKFILE.json`;

function parse(argv) {
  const a = { _: [] }, flags = new Set(['square', 'minify', 'ids', 'stacked', 'open-seams', 'simplify']);
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '-o') a.out = argv[++i];
    else if (t.startsWith('--')) { const k = t.slice(2); if (flags.has(k)) a[k] = true; else a[k] = argv[++i]; }
    else a._.push(t);
  }
  return a;
}

async function main() {
  const a = parse(process.argv.slice(2)), [cmd, input] = a._;
  if (!['export', 'shapes'].includes(cmd) || !input) { console.error(USAGE); process.exit(2); }
  const bytes = new Uint8Array(fs.readFileSync(input));
  let image, choices = null;
  if (isPNG(bytes)) image = { name: path.basename(input), bytes };
  else {
    const w = readWorkingFile(JSON.parse(new TextDecoder().decode(bytes)));
    if (!w.image) throw new Error(`${input} has no image in it: give the image and use --settings ${input}`);
    image = w.image; choices = w.choices;
  }
  if (a.settings) choices = readWorkingFile(JSON.parse(fs.readFileSync(a.settings, 'utf8'))).choices;
  if (!isPNG(image.bytes)) throw new Error('only PNG images can be read here');
  const png = await decodePNG(image.bytes, async z => new Uint8Array(zlib.inflateSync(z)));
  const given = {}; for (const [k, o] of [['fit', 'fit-tolerance'], ['rounding', 'corner-rounding'], ['speck', 'smallest'], ['colors', 'color-tolerance'], ['areas', 'areas'], ['ncolors', 'color-count'], ['pinch', 'pinch']]) if (a[o] != null) given[k] = a[o];
  if (a.simplify) given.simplify = 1;
  for (const [k, v] of Object.entries(given)) if (!Number.isFinite(+v)) throw new Error(`--${k}: not a number (${v})`);
  const detect = readDetect({ ...(choices && choices.detect || {}), ...given });
  const opts = traceOptions(detect);
  if (a.channel) opts.channel = a.channel; if (a.stacked) opts.stacked = true; if (a.blur) opts.blur = +a.blur; if (a['corner-angle']) opts.cornerAngle = +a['corner-angle'];
  const T = runSync(traceImage(png.rgba, png.width, png.height, opts));
  if (T.kind === 'regions') return regions(a, cmd, T.R, image, choices, detect);
  const D = T.D;
  const M = createModel(D, image.name, detect), shapes = M.shapes;
  if (choices && choices.shapes != null && choices.shapes !== shapes.length) throw new Error(`the choices are for ${choices.shapes} shapes; this image traces to ${shapes.length}`);
  if (choices) presetShapes(M, choices);
  shapes.forEach((s, i) => { process.stderr.write(`\rfitting shape ${i + 1} of ${shapes.length}...`); fitShape(s); });
  process.stderr.write('\n');
  if (choices) { applySettings(M, choices, true); for (const s of shapes) if (s.built && !s.scanned) fitShape(s); }
  const live = shapes.filter(s => !s.hidden), total = live.reduce((t, s) => t + s.npts(), 0);

  if (cmd === 'shapes') {
    console.log(`noise floor ${M.noise.toFixed(3)}px RMS edge error; ${detectLine(M, D.speckArea)}`);
    console.log(`best fit total: ${live.reduce((t, s) => t + (s.ell ? 2 : s.rec), 0)} points`);
    for (const s of shapes) {
      const note = s.hidden ? ` (hidden${s.auto === 'small' ? ': too small' : ''})` : '';
      if (s.ell) { console.log(`shape ${String(s.i + 1).padStart(2)}: ${s.ell.circle ? 'circle' : 'ellipse'}, 2 pts (largest shift ${s.ell.mx.toFixed(2)}px)${note}`); continue; }
      const r = s.refine(s.rec);
      console.log(`shape ${String(s.i + 1).padStart(2)}: best fit ${String(s.rec).padStart(3)} pts (${(r.rms / M.noise).toFixed(2)}x noise, largest shift ${r.px.toFixed(2)}px, ${r.segs.filter(q => q.line).length} lines), ${s.kmin} to ${s.kmax}${note}`);
    }
    return;
  }
  exportOpts(a, M);
  const out = a.out || `${M.stem} ${total}pts.svg`;
  fs.writeFileSync(out, svgOf(M));
  console.error(`wrote ${out}: ${total} points (best fit settles under ${(M.detect.fit * M.noise).toFixed(2)}px)`);
}
// several colors: the regions model (every region shown unless the working file says otherwise)
function regions(a, cmd, R, image, choices, detect) {
  const M = createRegionModel(R, image.name, detect);
  if (choices) { const note = applyRegionSettings(M, choices); if (note) console.error(note); }
  const todo = compute(M);
  todo.forEach((f, i) => { process.stderr.write(`\rfitting line ${i + 1} of ${todo.length}...`); fitShape(f); });
  process.stderr.write('\n');
  const live = M.objects.filter(o => !o.hidden && o.fill), total = live.reduce((t, o) => t + objPoints(o), 0);
  if (cmd === 'shapes') {
    console.log(`noise floor ${M.noise.toFixed(3)}px RMS edge error; ${detectLine(M, R.speckArea, true)}`);
    console.log(`${M.objects.length} regions and shapes, ${M.stretches.length} lines, ${M.anchors.size} meeting points`);
    console.log(`points in the SVG: ${total}; points on distinct lines: ${M.stretches.reduce((t, st) => t + st.f.npts(), 0)}`);
    for (const o of M.objects) console.log(`${o.name.padEnd(10)} ${o.hidden ? 'hidden' : `${String(objPoints(o)).padStart(3)} pts`}${o.kind === 'shape' ? ` (regions ${o.members.join(', ')})` : ''}`);
    return;
  }
  exportOpts(a, M, M.objects);
  const out = a.out || `${M.stem} ${total}pts.svg`;
  fs.writeFileSync(out, svgRegions(M));
  console.error(`wrote ${out}: ${total} points`);
}
function detectLine(M, speckArea, regions = false) {
  const d = M.detect, set = savedDetect(d) || {};
  return `fit tolerance ${d.fit}x (${(d.fit * M.noise).toFixed(2)}px), largest corner rounding ${d.rounding}% (${roundingPx(d.rounding, M.D.w, M.D.h).toFixed(1)}px), smallest shape kept ${Math.sqrt(speckArea).toFixed(1)}px across` +
    (regions ? `, color tolerance ${d.colors}` : '') + (Object.keys(set).length ? ` (set: ${Object.keys(set).join(', ')})` : ' (defaults)');
}
function exportOpts(a, M, objs = M.shapes) {
  const X = M.X;
  if (a.crop) X.crop = a.crop === 'tight' ? 'tight' : 'image';
  if (a.pad != null) X.pad = Math.min(Math.max(+a.pad || 0, 0), 50);
  if (a.square) X.square = true;
  if (a.title != null) X.title = String(a.title);
  if (a.precision != null) X.prec = [0, 1, 2].includes(+a.precision) ? +a.precision : 2;
  if (a.minify) X.minify = true;
  if (a.ids) X.ids = true;
  if (a['open-seams']) X.seams = false;
  if (a.fill) { const c = { hex: a.fill, op: 1 }; M.palette = [c]; for (const s of objs) s.fill = s.fill ? c : null; M.bg.fill = M.bg.fill ? c : null; X.inherit = null; }
}

main().catch(e => { console.error(e.message); process.exit(1); });
