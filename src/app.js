// The page: open an image, trace it, fit its shapes live, and let the user tune and export them.
// Tracing runs here in slices; fitting runs in Web Workers when it can (a pool started from the bundled fitter in
// a Blob), otherwise here in slices, so the page stays responsive. Tracing: src/trace; fitting: src/fit.js,
// src/fitopen.js; state: src/model.js (one ink color: traced shapes) and src/regionmodel.js (several colors:
// regions, shared lines, your shapes). The two share one page: a panel with three tabs (Source, Shapes, Export),
// a target selector in the Shapes tab, and the canvas.
import { decodePNG, inflateWeb, isPNG } from './png.js';
import { Shape } from './fit.js';
import { svgText, frame as frameOf, paintOrder as orderOf, okHex } from './svg.js';
import { createModel, detectedColors, settings, cornerStates, applySettings, presetShapes, workingFile, readWorkingFile, toBase64, fromBase64, pixelHash, pinsIn, setFit, setCorner, carryInk } from './model.js';
import { traceImage, createRegionModel, detectedRegionColors, compute, joinRegions, deleteShape, connected, paintOrder as rOrder, saveLine, ready as objReady, objPoints, objLines, objError, dObj, seamLines, svgRegions, frameOf as rFrameOf, regionSettings, applyRegionSettings, loopPts, WORK_VERSION, setRegionFit, setRegionCorner, carryRegions, holeParents } from './regionmodel.js';
import { DETECT, DETECT_KEYS, detectDefaults, readDetect, sameDetect, traceOptions, detectWork, clampDetect } from './detect.js';
import { WORK_FORMAT } from './model.js';
import { UP } from './trace/planar.js';
import { jobOf } from './fitworker.js';
import { APP_NAME } from './name.js';
import { RASTER_MIME, RASTER_MIN, RASTER_MAX, MARGIN_MAX, readRaster, rasterBox, matchWidth, placeArt, rasterSvg } from './raster.js';
import { createDock } from './ui/dock.js';
import { layerDrag } from './ui/layerdrag.js';

const $ = id => document.getElementById(id);
const appEl = $('app');
const css = n => getComputedStyle(appEl).getPropertyValue(n).trim();
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
Shape.path = d => new Path2D(d);
// the product name (src/name.js): the build writes it in place of %APP_NAME%; served from src/ as it is, do it here
if (document.title.includes('%APP_NAME%')) {
  const tok = /%APP_NAME%/g, w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  document.title = document.title.replace(tok, APP_NAME);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.includes('%APP_NAME%')) n.nodeValue = n.nodeValue.replace(tok, APP_NAME);
  for (const el of document.querySelectorAll('[title*="%APP_NAME%"]')) el.title = el.title.replace(tok, APP_NAME);
}

// ================= state =================
let M = null;              // the open image's model (src/model.js for ink, src/regionmodel.js for regions)
let RM = false;            // true: the regions model
let shapes = [];           // ink: M.shapes (fitters). Regions: M.objects (regions and your shapes)
let img = null;            // the open image: { name, type, bytes, w, h, hash, rgba }
let want = detectDefaults();   // the detection settings as set in the Source tab (M.detect: as applied)
let tracing = null;        // a trace again in progress (after a detection setting changed): { d, cancel }
let job = 0;               // bumped whenever a new image is opened, so slices of an older one stop
let ready = false, fitting = false, active = null, KEY = null;
// what changes apply to: ALL (every shape), BG (the background), or shapes / regions (several can be ticked)
const ALL = 'all', BG = 'bg';
let targets = new Set([ALL]);
let selLine = null;        // regions: the picked line of the selected object
const single = () => { if (targets.size !== 1) return null; const t = [...targets][0]; return t === ALL || t === BG ? null : t; };
let sel = null;            // the one selected shape or region (null with All shapes, the background or several)
const isAll = () => targets.has(ALL), selBg = () => targets.size === 1 && targets.has(BG);
const targetObjs = () => isAll() ? shapes.slice() : [...targets].filter(t => t !== ALL && t !== BG);
const X = () => M.X, bg = () => M.bg;
const svgState = () => ({ shapes, bg: M.bg, X: M.X, w: M.D.w, h: M.D.h });
const frame = () => RM ? rFrameOf(M) : frameOf(svgState());
window.__ready = false;
window.__lowered = false;
window.__timing = {};
const setReady = () => { window.__ready = ready && !fitting; };

const choices = () => RM ? regionSettings(M) : settings(M);
function saveLocal() { if (!M) return; try { localStorage.setItem(KEY, JSON.stringify(choices())); } catch (e) {} }

// ================= opening an image =================
// bytes of an image file -> RGBA pixels. PNGs are decoded here (exact pixels, as the reference tracer reads
// them); anything else goes through the browser's decoder with no color conversion or premultiplication.
async function decode(bytes, type) {
  if (isPNG(bytes)) { const r = await decodePNG(bytes, inflateWeb); return { w: r.width, h: r.height, rgba: r.rgba }; }
  const bmp = await createImageBitmap(new Blob([bytes], { type: type || '' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  return { w: bmp.width, h: bmp.height, rgba: g.getImageData(0, 0, bmp.width, bmp.height).data };
}
const MAX_PX = 4096 * 4096;
const MANY_AREAS = 300;   // more areas of color than this and the picture is probably not flat artwork
let manyNote = false;     // the work note is the one about many areas (so a retrace may replace or clear it)
function showError(msg) {
  hidePreview();
  if (M) $('workNote').textContent = msg; else { $('drop').hidden = false; $('dropErr').hidden = false; $('dropErr').textContent = msg; }
  setBusy(null);
}
// The picture is shown as soon as it is read, faded, while it is traced: a large or busy picture takes a while, and
// a page that shows nothing looks broken.
function showPreview(px, name) {
  const c = $('preview'); c.width = px.w; c.height = px.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.rgba.buffer, px.rgba.byteOffset, px.rgba.length), px.w, px.h), 0, 0);
  c.hidden = false; $('drop').hidden = true; if (!M) $('fileName').textContent = `${name} (tracing…)`;
}
function hidePreview() { $('preview').hidden = true; if (!M) $('fileName').textContent = 'No image open'; }
function setBusy(text, live, stop = true) {
  $('busy').hidden = !text; if (text) $('busyText').textContent = text;
  $('liveCtl').hidden = !live; $('busyStop').hidden = !stop;
}
// file: { name, type, bytes }; saved: saved choices to apply (a working file), or null
async function openImage(file, saved) {
  const my = ++job;
  ready = false; fitting = false; run = null; setReady(); lowerStop(); window.__timing = {};
  $('dropErr').hidden = true;
  setBusy('Reading the image…');
  let px;
  try { px = await decode(file.bytes, file.type); }
  catch (err) { showError(`Could not read ${file.name}: ${isPNG(file.bytes) ? err.message : 'this browser cannot decode it'}.`); return; }
  if (my !== job) return;
  if (px.w * px.h > MAX_PX) { showError(`${file.name} is ${px.w} × ${px.h} pixels. Images up to 4096 × 4096 can be opened.`); return; }
  setBusy('Tracing the image…', false, false); showPreview(px, file.name);
  // the detection settings: from the working file, or kept in the browser for this image, or the defaults
  const hash = pixelHash(px.rgba, px.w, px.h);
  let kept = null; if (!saved) { try { kept = JSON.parse(localStorage.getItem(`vector-tracer:${hash}`) || localStorage.getItem(`vector-tracer:r:${hash}`) || 'null'); } catch (e) {} }
  want = readDetect((saved || kept || {}).detect); cancelTrace();
  const detect = { ...want };
  const t0 = performance.now(), gen = traceImage(px.rgba, px.w, px.h, traceOptions(detect));
  const step = () => {
    if (my !== job) return;
    let r; const t = performance.now();
    try { do r = gen.next(); while (!r.done && performance.now() - t < 30); }
    catch (err) { showError(`Could not trace ${file.name}: ${err.message === 'no ink found' ? 'it looks empty' : err.message}.`); return; }
    if (!r.done) { const s = Math.floor((performance.now() - t0) / 1000); if (s >= 2) $('busyText').textContent = `Tracing the image… ${s} s`; setTimeout(step, 0); return; }
    window.__timing.trace = Math.round(performance.now() - t0); $('preview').hidden = true;
    img = { ...file, w: px.w, h: px.h, hash, rgba: px.rgba };
    start(r.value, saved, detect);
  };
  setTimeout(step, 0);
}
// a file chosen or dropped: an image, or a working file
async function openFile(f) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (/\.json$/i.test(f.name) || f.type === 'application/json') return openWork(bytes, f.name);
  openImage({ name: f.name, type: f.type, bytes }, null);
}
const pinNote = n => n ? `This file had ${n === 1 ? 'a pinned point' : `${n} pinned points`}. Pins are no longer used, so ${n === 1 ? 'it was' : 'they were'} left out.` : '';
async function openWork(bytes, fname) {
  let w;
  try { w = readWorkingFile(JSON.parse(new TextDecoder().decode(bytes))); }
  catch (err) { showError(`Could not open ${fname}: it is not a working file.`); return; }
  if (w.image) { openImage(w.image, w.choices); return; }
  // an older working file holds only choices: they apply to the image that is open
  if (!M) { showError(`${fname} has no image in it. Open its image first, then open the working file again.`); return; }
  try { const note = loadChoices(w.choices); $('workNote').textContent = [note || `Opened ${fname}.`, pinNote(pinsIn(w.choices))].filter(Boolean).join(' '); }
  catch (err) { $('workNote').textContent = `Could not open ${fname}: ${err.message}`; }
}

// ================= a traced image: build its shapes and fit them =================
let ink = null, srcImg = null, grayImg = null;
const densePath = pts => { const p = new Path2D(); p.moveTo(pts[0], pts[1]); for (let k = 2; k < pts.length; k += 2) p.lineTo(pts[k], pts[k + 1]); p.closePath(); return p; };
// T: the trace; saved: choices to apply (a working file, or none: those kept in the browser); detect: the detection
// settings it was traced with; old: the model it replaces after a detection setting changed (its choices carry over)
function start(T, saved, detect, old = null) {
  const oldRM = RM, oldSel = old ? [...targets].map(t => t === ALL || t === BG ? t : RM ? (t.kind === 'shape' ? `s${t.id}` : `r${t.r}`) : t.i) : null;
  RM = T.kind === 'regions'; let note = '', dnote = '';
  if (old && oldRM !== RM) old = null;
  if (RM) {
    M = createRegionModel(T.R, img.name, detect); shapes = M.objects;
    KEY = `vector-tracer:r:${img.hash}`;
    if (old) dnote = carryRegions(old, M);
    else {
      if (!saved) { try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {} }
      if (saved) { try { note = applyRegionSettings(M, saved); } catch (e) { note = `The saved choices could not be used: ${e.message}.`; } }
    }
    shapes = M.objects; for (const o of shapes) dense(o);
  } else {
    M = createModel(T.D, img.name, detect); shapes = M.shapes;
    for (const s of shapes) { const p = new Path2D(); p.moveTo(s.x[0], s.y[0]); for (let k = 1; k < s.n; k++) p.lineTo(s.x[k], s.y[k]); p.closePath(); s.dense = p; }   // the traced outline, for drawing and picking
    KEY = `vector-tracer:${img.hash}`;
    if (old) dnote = carryInk(old, M);
    else {
      if (!saved) { try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {} }
      if (saved && saved.shapes != null && saved.shapes !== shapes.length) saved = null;
      presetShapes(M, saved);
    }
  }
  note = [note, pinNote(pinsIn(saved))].filter(Boolean).join(' ');
  // a photograph or a textured picture comes out as hundreds of small areas: say what the tool is for and what helps
  const many = RM && M.R.regions.length > MANY_AREAS ? `This picture has ${M.R.regions.length} areas of color, which is what a photograph or a textured picture gives. ${APP_NAME} is made for artwork in flat colors. Simplify (below) is for such pictures: it smooths the picture and joins areas across weak borders.` : '';
  if (!old) note = [note, many].filter(Boolean).join(' ');
  else if (manyNote) $('workNote').textContent = many;   // traced again: the note about its many areas follows what it has now
  manyNote = !!many && (!old || manyNote);
  const D = M.D;
  targets = new Set([ALL]); sel = null; selLine = null;
  if (old) {   // keep what was selected, where it is still there
    const find = k => k === ALL || k === BG ? k : RM ? shapes.find(o => (o.kind === 'shape' ? `s${o.id}` : `r${o.r}`) === k) : shapes[k];
    const t = oldSel.map(find).filter(Boolean); if (t.length) targets = new Set(t);
    sel = single();
  } else { openList(false); closeSheets(); }
  // pictures: the source, a light grayscale of it (so the vector stands out), and the traced ink (for the noise view)
  const mk = (data) => { const c = document.createElement('canvas'); c.width = D.crop.w; c.height = D.crop.h; c.getContext('2d').putImageData(new ImageData(data, D.crop.w, D.crop.h), 0, 0); return c; };
  srcImg = mk(new Uint8ClampedArray(D.rgba));
  const g = new Uint8ClampedArray(D.rgba);
  for (let i = 0; i < g.length; i += 4) { const v = 178 + (0.299 * g[i] + 0.587 * g[i + 1] + 0.114 * g[i + 2]) * 0.27; g[i] = g[i + 1] = g[i + 2] = v; g[i + 3] = Math.round(g[i + 3] * 0.8); }
  grayImg = mk(g);
  ink = RM ? null : mk((() => { const k = new Uint8ClampedArray(D.ink.length * 4); for (let i = 0; i < D.ink.length; i++) { k[4 * i] = k[4 * i + 1] = k[4 * i + 2] = 150; k[4 * i + 3] = D.ink[i]; } return k; })());
  // the page
  $('drop').hidden = true; $('zoomctl').hidden = false; if (!old) $('workNote').textContent = note; $('detectNote').textContent = dnote;
  $('xSeamsL').hidden = $('xSeamsW').hidden = !RM;
  $('title').textContent = img.name; document.title = `${M.stem}: ${APP_NAME}`;
  $('fileName').textContent = img.name; $('fileDims').textContent = `${img.w} × ${img.h} px`;
  appEl.classList.add('open');
  if (!old) setTab('shapes');
  const todo = RM ? compute(M) : shapes;
  if (RM && old) { sel = single(); autoLine(); }
  syncExport(); renderShow(); renderPalette(); renderAll(); renderDetect();
  resize(); if (!old) fitView(); draw();
  const t0 = performance.now(), my = job;
  fitShapes(todo, () => {
    if (my !== job) return;
    if (!RM && saved) { applySettings(M, saved, true); for (const q of shapes) if (q.built && !q.scanned) { q.scanBest(); q.place(); } }
    if (saved || old) saveLocal();   // a working file's choices are now this image's choices in this browser
    window.__timing.fit = Math.round(performance.now() - t0);
    if (old && detectT) { window.__timing.detect = Math.round(performance.now() - detectT); detectT = 0; }
    ready = true; syncExport(); renderPalette(); renderAll(); renderDetect(); draw(); setReady();
    lowerStart();
    if (!sameDetect(want, M.detect)) detectSoon(0);   // changed again while it was traced
  }, true);
}
// the traced outline of a region or shape: the loops it draws (compute() sets o.drawn; until then, all of them)
function dense(o) { const L = o.drawn || o.cycles; if (!o.dense || o.denseOf !== L) { const p = new Path2D(); for (const c of L) p.addPath(densePath(loopPts(M.R.edges, c.h))); o.dense = p; o.denseOf = L; } return o.dense; }

// ================= fitting: in workers or in slices, live, and any refit later =================
// Every fit and refit goes through here, so the page never blocks. With workers, each shape or line is fitted in
// a worker and finished here from the pieces it sends back (src/fitworker.js): the same numbers as fitting here.
// Without workers, it runs here a slice at a time. A change made while a refit runs joins it: an outline that
// changed again while being fitted starts over with the new choices.
let run = null, jobId = 0;
const done = s => s.built && s.scanned;
const needs = s => !s.built || !s.scanned || s.want != null;
function stale(s) { s.built = false; s.scanned = false; s.cache = null; s.stamp = (s.stamp || 0) + 1;
  if (lowerCur === s) { lowerGen = null; lowerCur = null; } const i = lowerFinish.indexOf(s); if (i >= 0) lowerFinish.splice(i, 1); }
const pool = [];
const noWorkers = () => /noworkers/.test(location.hash) || window.__noWorkers;
function startPool() {
  if (pool.length || !window.__WORKER_SRC || noWorkers() || typeof Worker === 'undefined') return;
  let url; try { url = URL.createObjectURL(new Blob([window.__WORKER_SRC], { type: 'text/javascript' })); } catch (e) { return; }
  const n = Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 4));
  const make = () => { try { const w = { w: new Worker(url), job: null }; w.w.onmessage = e => answer(w, e.data); w.w.onerror = e => broken(w, e); return w; } catch (e) { return null; } };
  for (let i = 0; i < n; i++) { const w = make(); if (w) pool.push(w); }
  pool.make = make;
}
function renew(w) { try { w.w.terminate(); } catch (e) {} const nw = pool.make && pool.make(); w.job = null; if (nw) { w.w = nw.w; w.w.onmessage = e => answer(w, e.data); w.w.onerror = e => broken(w, e); } }
function broken(w, e) {   // a worker that fails is dropped; its shape goes back to the queue (and to this page if none are left)
  if (e && e.preventDefault) e.preventDefault();
  const i = pool.indexOf(w); if (i >= 0) pool.splice(i, 1); try { w.w.terminate(); } catch (x) {}
  const J = w.job; w.job = null;
  if (J && J.lower) { lowerQ.unshift(J.s); lowerKick(); return; }
  if (J && run) { run.inflight.delete(J.s); enqueue(run, J.s); } if (run) kick();
}
function fitShapes(todo, then, initial = false, stop = false) {
  startPool();
  if (run && run.my === job) { for (const s of todo) enqueue(run, s); if (then) run.thens.push(then); if (stop) $('busyStop').hidden = false; kick(); return; }
  run = { my: job, queue: [], all: new Set(), inflight: new Map(), gen: null, cur: null, timer: null, stop: false, initial, thens: then ? [then] : [], t0: performance.now(), doneW: 0, total: 0 };
  for (const s of [...new Set(todo)].sort((a, b) => a.n - b.n)) enqueue(run, s);
  fitting = true; setReady();
  setBusy(initial ? 'Fitting shapes…' : 'Refitting…', true, initial || RM || stop);
  $('busyStop').onclick = () => { if (run) { run.stop = true; kick(); } };
  kick();
}
const wOf = s => Math.pow(s.n, 1.6);
function enqueue(R_, s) {
  if (!R_.all.has(s)) { R_.all.add(s); R_.total += wOf(s); }
  if (R_.cur === s) { R_.gen = null; R_.cur = null; }   // changed while being fitted here: start it over
  if (!R_.queue.includes(s)) R_.queue.push(s);
}
function kick() {
  const R_ = run; if (!R_ || R_.my !== job) return;
  if (R_.stop) { finish(R_); return; }
  if (pool.length) dispatch(R_); else if (!R_.timer) R_.timer = setTimeout(stepMain, 0);
  progress(R_);
  if (!R_.queue.length && !R_.inflight.size && !R_.gen) finish(R_);
}
function dispatch(R_) {
  for (const w of pool) {
    if (w.job) continue;
    const i = R_.queue.findIndex(q => !R_.inflight.has(q)); if (i < 0) break;
    const s = R_.queue.splice(i, 1)[0];
    if (!needs(s)) continue;
    if (!s.built) s.begin();
    const msg = jobOf(s); msg.off = s.off; const id = ++jobId;
    w.job = { s, id, stamp: s.stamp || 0, my: R_.my }; R_.inflight.set(s, w); s.prog = 0;
    w.w.postMessage({ id, msg }, [msg.memo.buffer]);
  }
}
function answer(w, d) {
  const J = w.job; if (!J || d.id !== J.id) return;
  if (d.progress != null) { J.s.prog = d.progress; if (run && !J.lower) progress(run); return; }
  w.job = null;
  if (J.lower) { lowerAnswer(J, d); return; }
  const R_ = run; if (R_) R_.inflight.delete(J.s);
  if (!R_ || R_.my !== J.my || R_.my !== job) { lowerKick(); return; }
  if (d.error) { broken(w, null); return; }
  const s = J.s;
  if ((s.stamp || 0) !== J.stamp) enqueue(R_, s);   // it changed while away: fit it again
  else { s.memoIn(d.memo); for (const _ of complete(s)); R_.doneW += wOf(s); if ($('liveChk').checked || !R_.initial) draw(); }
  kick();
}
// finishing a fitter here: build (every piece is kept already when a worker did the work), settle its best fit,
// and work out the counts below best fit if the offset asks for one
function* complete(s) {
  if (!s.built) yield* s.buildGen();
  if (!s.scanned) s.scanBest(); s.place();
  if (s.want != null) { yield* s.lowerGen(); s.place(); }
  s.cache = null;
}
function stepMain() {
  const R_ = run; if (!R_) return; R_.timer = null; if (R_.my !== job) return;
  if (pool.length) { kick(); return; }
  const t = performance.now();
  while (!R_.stop && performance.now() - t < 40) {
    if (!R_.gen) { const s = R_.queue.shift(); if (!s) break; if (!needs(s)) continue; R_.cur = s; active = s; R_.gen = complete(s); }
    if (R_.gen.next().done) { R_.doneW += wOf(R_.cur); R_.gen = null; R_.cur = null; active = null; }
  }
  if ($('liveChk').checked || !R_.initial) draw();
  if (R_.stop || (!R_.gen && !R_.queue.length)) { finish(R_); return; }
  progress(R_);
  R_.timer = setTimeout(stepMain, 0);
}
function progress(R_) {
  let part = 0; for (const s of R_.inflight.keys()) part += wOf(s) * 0.95 * (s.prog || 0); if (R_.cur) part += wOf(R_.cur) * 0.95 * (R_.cur.prog || 0);
  const frac = Math.min(Math.max((R_.doneW + part) / (R_.total || 1), 0.01), 0.99), left = (performance.now() - R_.t0) * (1 - frac) / frac / 1000;
  const n = R_.all.size, at = Math.min(n, n - R_.queue.length - R_.inflight.size + 1), what = RM ? 'line' : 'shape';
  $('busyText').textContent = `${R_.initial ? 'Fitting' : 'Refitting'} ${what} ${Math.min(at, n)} of ${n} · about ${Math.max(1, Math.round(left))} s left`;
}
function finish(R_) {
  if (run !== R_) return;
  if (R_.timer) { clearTimeout(R_.timer); R_.timer = null; }
  if (R_.stop) for (const w of pool) if (w.job && !w.job.lower) renew(w);
  if (active && !active.scanned && active.built) active.scanBest();
  const left = [...R_.all].filter(s => !s.built);
  if (RM) for (const f of left) roughFit(f);   // stopped: lines not reached yet get a quicker, rougher fit
  else for (const s of left) { s.hidden = true; s.why = 'unfit'; }   // stopped before reaching it
  fitting = false; active = null; run = null; setBusy(null);
  for (const s of R_.all) { if (s.built) { if (!s.scanned) s.scanBest(); s.place(); } s.cache = null; }
  for (const f of R_.thens) f();
  if (!R_.initial) { renderAll(); renderSize(); }
  draw(); setReady(); flushIdle(); lowerStart();
}
// a quick fit: a quarter of the candidates (plus every corner and stroke end)
function roughFit(f) {
  const c = f.cand, keep = new Set([...(f.corners0 || []), ...f.lines.flat(), 0, f.n - 1]);
  f.cand = c.filter((v, i) => i % 4 === 0 || keep.has(v)); f.build(); f.cand = c; f.scanBest(); f.place(); f.rough = true;
}
const idle = [];
function afterFit(fn) { if (fitting) idle.push(fn); else fn(); }
function flushIdle() { while (idle.length && !fitting) idle.shift()(); }
function refit(list) { list = list.filter(Boolean); for (const s of list) { stale(s); s.rough = false; } if (list.length) fitShapes(list, null, false); draw(); }
// regions: work out what is shown after a hide, show, join or delete, and fit the lines that are new
function recompute() {
  const key = selLine && selLine.key, todo = compute(M);
  for (const o of shapes) o.cache = null;   // a hole drawn or not changes the outline and its match
  selLine = key && M.byKey.get(key) || null;
  for (const t of [...targets]) if (t !== ALL && t !== BG && !shapes.includes(t)) targets.delete(t);
  if (!targets.size) targets.add(ALL);
  sel = single();
  if (sel && selLine && !objLines(sel).includes(selLine)) selLine = null;
  autoLine();
  if (todo.length) fitShapes(todo, null, false);
}
const autoLine = () => { if (RM && sel && !sel.hidden) { const L = objLines(sel); if (L.length === 1) selLine = L[0]; } };

// ================= counts below best fit, worked out in the background =================
// Once best fits are shown, each outline's counts below best fit (down to the fewest points within CEIL x noise,
// Shape.lowerGen) are worked out ahead, in the same workers (or here in slices), selected outline first, so −
// is as quick as +. A fitting run (a refit after a change) goes first; this picks up again when it is done.
let lowerQ = [], lowerGen = null, lowerCur = null, lowerTimer = null, lowerT0 = 0;
const lowerFinish = [];   // fitters whose pieces came back from a worker: finished here (no piece is fitted again)
const fitters = () => RM ? M.stretches.map(st => st.f) : shapes.filter(s => !s.hidden);
const lowerNeeds = f => f.built && f.scanned && !f.lowered && !f.rough && !(f.ell && f.useEll);
function lowerStop() { lowerQ = []; lowerGen = null; lowerCur = null; if (lowerTimer) { clearTimeout(lowerTimer); lowerTimer = null; } for (const w of pool) if (w.job && w.job.lower) renew(w); }
function lowerStart() {
  if (!M || !ready || fitting) return;
  const busy = new Set(pool.filter(w => w.job && w.job.lower).map(w => w.job.s)); if (lowerCur) busy.add(lowerCur);
  lowerQ = fitters().filter(f => lowerNeeds(f) && !busy.has(f)).sort((a, b) => a.n - b.n);
  if (!lowerT0) lowerT0 = performance.now();
  lowerFirst(); lowerKick();
}
function lowerFirst() {   // the selected outline (or picked line) goes to the front
  const mine = RM ? (selLine ? [selLine.f] : sel && !sel.hidden ? objLines(sel).map(st => st.f) : []) : sel ? [sel] : [];
  for (const f of mine.slice().reverse()) { const i = lowerQ.indexOf(f); if (i > 0) { lowerQ.splice(i, 1); lowerQ.unshift(f); } }
}
function lowerKick() {
  if (!M || fitting || !ready) return;
  const my = job;
  if (pool.length) {
    for (const w of pool) {
      if (w.job) continue;
      let f; while ((f = lowerQ.shift()) && !lowerNeeds(f));
      if (!f) break;
      const msg = jobOf(f, 'lower'), id = ++jobId;
      w.job = { s: f, id, stamp: f.stamp || 0, my, lower: true }; f.prog = 0;
      w.w.postMessage({ id, msg }, [msg.memo.buffer]);
    }
  }
  if (!lowerTimer && (lowerGen || lowerFinish.length || (!pool.length && lowerQ.length))) lowerTimer = setTimeout(lowerStep, 0);
  lowerDone();
}
function lowerAnswer(J, d) {
  const f = J.s;
  if (!d.error && J.my === job && (f.stamp || 0) === J.stamp && f.built && !f.lowered) { f.memoIn(d.memo); lowerFinish.push(f); if (!lowerTimer) lowerTimer = setTimeout(lowerStep, 0); }
  if (fitting && run) kick(); else lowerKick();
}
function lowerStep() {
  lowerTimer = null; if (!M) return;
  const t = performance.now();
  while (performance.now() - t < 15 && !fitting) {
    if (!lowerGen) {
      let f = lowerFinish.shift();
      if (!f && !pool.length) while ((f = lowerQ.shift()) && !lowerNeeds(f));
      if (!f) break;
      if (!lowerNeeds(f)) continue;
      lowerCur = f; lowerGen = f.lowerGen();
    }
    if (lowerGen.next().done) { const f = lowerCur; lowerGen = null; lowerCur = null; f.place(); f.cache = null; if (inTargets(f)) renderPoints(); }
  }
  if (fitting) return;   // a refit goes first; lowerStart() picks this up again
  if (lowerGen || lowerFinish.length || (!pool.length && lowerQ.length)) lowerTimer = setTimeout(lowerStep, 0);
  lowerDone();
}
function lowerDone() {
  const busy = pool.some(w => w.job && w.job.lower) || lowerGen || lowerFinish.length || lowerQ.length;
  if (busy) { window.__lowered = false; return; }
  if (!window.__lowered && ready && !fitting && fitters().every(f => !lowerNeeds(f))) { window.__lowered = true; if (lowerT0) window.__timing.lower = Math.round(performance.now() - lowerT0); lowerT0 = 0; }
}
const inTargets = f => RM ? (selLine && selLine.f === f) || (sel && objLines(sel).some(st => st.f === f)) : f === sel;

// ================= canvas =================
const stage = $('stage'), cv = $('view'), ctx = cv.getContext('2d');
let view = { s: 1, x: 0, y: 0 };
const show = { source: 'gray', outline: true, points: true, infill: false, diff: false };
// the box around some shapes (or regions), in artwork px
function boxOf(objs) {
  const b = objs.map(q => q.bbox).filter(Boolean); if (!b.length) return null;
  return [Math.min(...b.map(v => v[0])), Math.min(...b.map(v => v[1])), Math.max(...b.map(v => v[2])), Math.max(...b.map(v => v[3]))];
}
// frame the target (anything with a bbox) in the artwork; with none, every shape shown (the whole image if none is)
function fitView(target) {
  if (!M) return;
  const r = stage.getBoundingClientRect(), pad = 30;
  const box = target ? target.bbox : boxOf(shapes.filter(q => !q.hidden));
  const [x0, y0, x1, y1] = box || [0, 0, M.D.w, M.D.h];
  const w = Math.max(x1 - x0, 1), h = Math.max(y1 - y0, 1), s = Math.max(0.01, Math.min((r.width - 2 * pad) / w, (r.height - 2 * pad) / h, target ? 10 : 99));
  view = { s, x: (r.width - w * s) / 2 - x0 * s, y: (r.height - h * s) / 2 - y0 * s };
}
function resize() { const r = stage.getBoundingClientRect(), dpr = devicePixelRatio || 1; cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr)); }
// what is painted, in paint order: [fill, path]. A shape still being fitted is painted from its traced outline.
function paintList() {
  const out = [];
  if (RM) { for (const o of rOrder(M)) { if (!o.fill || o.hidden) continue; out.push([o.fill, objReady(o) ? objPath(o) : dense(o), o]); } return out; }
  for (const s of orderOf(shapes)) { if (!s.fill || s.hidden) continue; const p = new Path2D(); p.addPath(done(s) ? s.curves().path : s.dense); for (const c of s.kids) if (!c.fill && !c.hidden) p.addPath(done(c) ? c.curves().path : c.dense); out.push([s.fill, p]); }
  return out;
}
const pathCache = new WeakMap();
function objPath(o) { const d = dObj(o); let c = pathCache.get(o); if (!c || c.d !== d) { c = { d, p: new Path2D(d) }; pathCache.set(o, c); } return c.p; }
const linePath = st => st.f.curves().path;
const lineDense = st => { if (!st.dense) { const f = st.f, p = new Path2D(); p.moveTo(f.x0[0], f.y0[0]); for (let k = 1; k < f.n; k++) p.lineTo(f.x0[k], f.y0[k]); if (st.closed) p.closePath(); st.dense = p; } return st.dense; };
let drawQueued = false;
function draw() {
  const dpr = devicePixelRatio || 1, W = cv.width, H = cv.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = css('--surface-1'); ctx.fillRect(0, 0, W, H);
  if (!M) return;
  const T = [view.s * dpr, 0, 0, view.s * dpr, view.x * dpr, view.y * dpr];
  if (show.diff && ready && !fitting) drawDiff(T, W, H);
  else {
    const im = show.source === 'original' ? srcImg : show.source === 'gray' ? grayImg : null;
    if (im) { ctx.setTransform(...T); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(im, 0, 0, M.D.w, M.D.h); }
    if (show.infill && (ready || fitting)) { ctx.setTransform(...T); if (bg().fill) { ctx.globalAlpha = bg().fill.op; ctx.fillStyle = bg().fill.hex; ctx.fillRect(...frame()); }
      const seams = RM && X().seams && !fitting ? seamLines(M) : null;
      for (const [c, path, o] of paintList()) { ctx.globalAlpha = c.op; ctx.fillStyle = c.hex; ctx.fill(path, 'evenodd');
        const sl = seams && seams.get(o); if (sl && sl.length) { ctx.strokeStyle = c.hex; ctx.lineWidth = 1 / view.s; ctx.lineJoin = 'round'; for (const st of sl) ctx.stroke(linePath(st)); } }
      ctx.globalAlpha = 1; }
  }
  if (!ready && !fitting) return;
  if (RM) drawRegions(T, dpr, W, H); else drawInk(T, dpr, W, H);
  { const fr = frame(), custom = fr[0] !== 0 || fr[1] !== 0 || fr[2] !== M.D.w || fr[3] !== M.D.h, b = selBg();   // export canvas outline
    if (b || custom) { ctx.setTransform(...T); ctx.strokeStyle = css(b ? '--series-1' : '--text-secondary'); ctx.lineWidth = (b ? 2 : 1) / view.s; if (!b) ctx.setLineDash([6 / view.s, 5 / view.s]); ctx.strokeRect(...fr); ctx.setLineDash([]); } }
}
function redraw() { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); }
function node(px, py, r, kind, dpr) {
  const blue = css('--series-1'), purple = css('--corner'), ring = css('--surface-1');
  ctx.beginPath();
  if (kind === 'corner' || kind === 'meet') ctx.rect(px - r, py - r, 2 * r, 2 * r); else ctx.arc(px, py, r, 0, 2 * Math.PI);
  ctx.fillStyle = kind === 'corner' || kind === 'meet' ? purple : blue; ctx.fill(); ctx.lineWidth = 1.2 * dpr; ctx.strokeStyle = ring; ctx.stroke();
}
function diamonds(list, dpr) {   // corners: a diamond at each crossing, filled if drawn sharp, hollow if drawn rounded
  ctx.setTransform(1, 0, 0, 1, 0, 0); const col = css('--corner'), back = css('--surface-1'), r = 6.5 * dpr;
  for (const [x, y, sharp] of list) { const px = (x * view.s + view.x) * dpr, py = (y * view.s + view.y) * dpr;
    ctx.beginPath(); ctx.moveTo(px, py - r); ctx.lineTo(px + r, py); ctx.lineTo(px, py + r); ctx.lineTo(px - r, py); ctx.closePath();
    ctx.lineWidth = 4 * dpr; ctx.strokeStyle = back; ctx.stroke(); ctx.fillStyle = sharp ? col : back; ctx.fill(); ctx.lineWidth = 2 * dpr; ctx.strokeStyle = col; ctx.stroke(); }
}
const marked = s => !isAll() && targets.has(s);   // ticked: drawn emphasised
function drawInk(T, dpr, W, H) {
  const vis = s => done(s), some = !isAll() && !selBg();
  ctx.setTransform(...T); ctx.strokeStyle = css('--text-secondary'); ctx.lineWidth = 1 / view.s; ctx.globalAlpha = 0.45;   // outlines waiting for a fit: faint
  for (const s of shapes) if (!vis(s) && !s.hidden) ctx.stroke(s.dense); ctx.globalAlpha = 1;
  if (show.outline) {
    ctx.setTransform(...T); ctx.strokeStyle = css('--outline');
    for (const s of shapes) { if (s.hidden || !vis(s)) continue; const on = marked(s); ctx.globalAlpha = some && !on ? 0.6 : 1; ctx.lineWidth = (on ? 2.6 : 1.2) / view.s; ctx.stroke(s.curves().path); }
    ctx.globalAlpha = 1;
  }
  // a hidden shape that is selected: dashed, so you can see what you picked
  ctx.setTransform(...T); ctx.setLineDash([5 / view.s, 4 / view.s]); ctx.strokeStyle = css('--series-1');
  for (const s of shapes) if (s.hidden && marked(s)) { ctx.lineWidth = 2.2 / view.s; ctx.stroke(vis(s) ? s.curves().path : s.dense); }
  ctx.setLineDash([]);
  if (show.points) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const s of shapes) {
      if (s.hidden || !vis(s)) continue;
      const big = marked(s), r = (big ? Math.max(3, Math.min(5.5, view.s * 1.9)) : Math.max(1.8, Math.min(3.5, view.s * 1.2))) * dpr;
      ctx.globalAlpha = some && !big ? 0.55 : 1;
      for (const g of s.curves().segs) {
        const px = (g.c[6] * view.s + view.x) * dpr, py = (g.c[7] * view.s + view.y) * dpr;
        if (px < -10 || py < -10 || px > W + 10 || py > H + 10) continue;
        node(px, py, r, g.kind, dpr);
      }
    }
    ctx.globalAlpha = 1;
  }
  if (cornerMarks(sel)) diamonds(sel.junc.map((j, q) => [j.x / 100, j.y / 100, sel.cst[q]]), dpr);
}
function drawRegions(T, dpr, W, H) {
  const some = !isAll() && !selBg(), mine = new Set(); for (const o of targetObjs()) if (!o.hidden && !isAll()) for (const st of objLines(o)) mine.add(st);
  ctx.setTransform(...T);
  for (const st of M.stretches) if (!done(st.f)) { ctx.strokeStyle = css('--text-secondary'); ctx.lineWidth = 1 / view.s; ctx.globalAlpha = 0.5; ctx.stroke(lineDense(st)); }
  ctx.globalAlpha = 1;
  if (some) for (const o of targetObjs()) if (o.kind === 'region' && targets.size > 1) { ctx.fillStyle = css('--band'); ctx.fill(dense(o), 'evenodd'); }
  if (show.outline) {
    for (const st of M.stretches) { if (!done(st.f)) continue; const on = mine.has(st); ctx.globalAlpha = some && !on ? 0.6 : 1;
      ctx.lineWidth = (st === selLine ? 4 : on ? 2.6 : 1.2) / view.s; ctx.strokeStyle = st === selLine ? css('--series-1') : css('--outline'); ctx.stroke(linePath(st)); }
    ctx.globalAlpha = 1;
  }
  ctx.setLineDash([5 / view.s, 4 / view.s]);
  for (const o of shapes) if (o.hidden && marked(o)) { ctx.strokeStyle = css('--series-1'); ctx.lineWidth = 2.2 / view.s; ctx.stroke(dense(o)); }
  ctx.setLineDash([]);
  if (show.points) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const meets = new Map();
    for (const st of M.stretches) {
      if (!done(st.f)) continue;
      const big = mine.has(st), r = (big ? Math.max(3, Math.min(5.5, view.s * 1.9)) : Math.max(1.8, Math.min(3.5, view.s * 1.2))) * dpr;
      ctx.globalAlpha = some && !big ? 0.55 : 1;
      const segs = st.f.curves().segs;
      segs.forEach((g, i) => { const px = (g.c[6] * view.s + view.x) * dpr, py = (g.c[7] * view.s + view.y) * dpr;
        if (px < -10 || py < -10 || px > W + 10 || py > H + 10) return;
        if (g.kind === 'end') { const k = `${g.c[6]},${g.c[7]}`; meets.set(k, [px, py, Math.max(r, meets.has(k) ? meets.get(k)[2] : 0)]); return; }
        node(px, py, r, g.kind, dpr); });
      if (!st.closed) { const c = segs[0].c, px = (c[0] * view.s + view.x) * dpr, py = (c[1] * view.s + view.y) * dpr, k = `${c[0]},${c[1]}`; meets.set(k, [px, py, Math.max(r, meets.has(k) ? meets.get(k)[2] : 0)]); }
    }
    ctx.globalAlpha = 1;
    for (const [, [px, py, r]] of meets) node(px, py, r, 'meet', dpr);   // meeting points, where lines end
  }
  if (sel && !sel.hidden && !fitting) diamonds(cornerList(sel), dpr);
}
// the selected object's corners inside its lines: [x, y, sharp, line, index]
function cornerList(o) { const out = []; for (const st of objLines(o)) { const f = st.f; if (!done(f) || (f.ell && f.useEll)) continue; f.junc.forEach((j, q) => out.push([j.x / 100, j.y / 100, f.cst[q], st, q])); } return out; }
const off = document.createElement('canvas'), octx = off.getContext('2d', { willReadFrequently: true });
function drawDiff(T, W, H) {
  off.width = W; off.height = H;
  octx.setTransform(...T); octx.imageSmoothingQuality = 'high';
  if (RM) { octx.fillStyle = '#000'; for (const o of shapes) if (!o.hidden && o.fill) octx.fill(dense(o), 'evenodd'); }   // in the source: every region shown
  else octx.drawImage(ink, 0, 0, M.D.w, M.D.h);
  const a = octx.getImageData(0, 0, W, H).data;
  octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, W, H); octx.setTransform(...T); octx.fillStyle = '#000'; for (const [, path] of paintList()) octx.fill(path, 'evenodd');
  const b = octx.getImageData(0, 0, W, H).data, out = ctx.createImageData(W, H), o = out.data;
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const bgc = hex(css('--surface-1')), both = [168, 168, 168], lost = hex(css('--accent-2')), add = hex(css('--series-1'));
  for (let i = 0; i < o.length; i += 4) { const A = a[i + 3] >= 128, B = b[i + 3] >= 128; const c = A && B ? both : A ? lost : B ? add : bgc; o[i] = c[0]; o[i + 1] = c[1]; o[i + 2] = c[2]; o[i + 3] = 255; }
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.putImageData(out, 0, 0);
}
// match: overlap / union of the vector shape and the traced outline under it
const matchCache = new WeakMap();
function match(s) {
  const vec = RM ? objPath(s) : s.curves().path, key = RM ? dObj(s) : s.curves();
  const m = matchCache.get(s); if (m && m.key === key) return m.v;
  const [x0, y0, x1, y1] = s.bbox, pad = 4, sc = Math.min(4, 700 / Math.max(x1 - x0 + 2 * pad, y1 - y0 + 2 * pad));
  const W = Math.ceil((x1 - x0 + 2 * pad) * sc), H = Math.ceil((y1 - y0 + 2 * pad) * sc);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
  const T = () => g.setTransform(sc, 0, 0, sc, (pad - x0) * sc, (pad - y0) * sc);
  T(); g.fill(RM ? dense(s) : s.dense, 'evenodd'); const A = g.getImageData(0, 0, W, H).data;
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); T(); g.fill(vec, RM ? 'evenodd' : 'nonzero'); const B = g.getImageData(0, 0, W, H).data;
  let both = 0, either = 0;
  for (let i = 3; i < A.length; i += 4) { const a = A[i] >= 128, b = B[i] >= 128; if (a && b) both++; if (a || b) either++; }
  const v = either ? both / either : 1; matchCache.set(s, { key, v }); return v;
}

// nearest outline sample of the visible shapes, in artwork coordinates
function nearest(x, y) {
  let best = { d: Infinity, s: null, k: -1 };
  for (const s of shapes) {
    if (s.hidden) continue;
    const [x0, y0, x1, y1] = s.bbox; if (x < x0 - 40 || x > x1 + 40 || y < y0 - 40 || y > y1 + 40) continue;
    for (let k = 0; k < s.n; k++) { const d = (s.x[k] - x) ** 2 + (s.y[k] - y) ** 2; if (d < best.d) best = { d, s, k }; }
  }
  best.d = Math.sqrt(best.d); return best;
}
// regions: the nearest sample on one of an object's lines
function nearestLine(x, y, o) {
  let best = { d: Infinity, st: null, k: -1 };
  for (const st of objLines(o)) { const f = st.f; for (let k = 0; k < f.n; k++) { const d = (f.x[k] - x) ** 2 + (f.y[k] - y) ** 2; if (d < best.d) best = { d, st, k }; } }
  best.d = Math.sqrt(best.d); return best;
}
// regions: the region under a point (index into M.R.regions, or -1)
function regionAt(x, y) {
  const R = M.R, lx = Math.floor((x + R.crop.x) * UP), ly = Math.floor((y + R.crop.y) * UP);
  if (lx < 0 || ly < 0 || lx >= R.LW || ly >= R.LH) return -1; return R.L[ly * R.LW + lx];
}

// ---- pointers on the artwork: click to select, drag to pan, two fingers to pinch-zoom (and pan)
const ptrs = new Map();   // pointerId -> { x, y }
let drag = null, pinch = null, quiet = false;   // quiet: a pinch happened; no click until every finger is up
const local = (cx, cy) => { const r = stage.getBoundingClientRect(); return [cx - r.left, cy - r.top]; };
function pinchStart() {
  const [a, b] = [...ptrs.values()], [mx, my] = local((a.x + b.x) / 2, (a.y + b.y) / 2);
  pinch = { d: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), ax: (mx - view.x) / view.s, ay: (my - view.y) / view.s, s: view.s };
  drag = null; quiet = true; stage.classList.remove('dragging');
}
stage.addEventListener('pointerdown', e => {
  if (!M || e.target.closest('button, .busy, .drop')) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { stage.setPointerCapture(e.pointerId); } catch (x) {}
  if (ptrs.size === 2) { pinchStart(); return; }
  if (ptrs.size === 1) { quiet = false; drag = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; }
});
stage.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && ptrs.size >= 2) {   // zoom about the fingers' midpoint; the point under it follows the midpoint (pans)
    const [a, b] = [...ptrs.values()], d = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), [mx, my] = local((a.x + b.x) / 2, (a.y + b.y) / 2);
    const s = Math.min(Math.max(pinch.s * d / pinch.d, 0.05), 120);
    view = { s, x: mx - pinch.ax * s, y: my - pinch.ay * s }; redraw(); return;
  }
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return; drag.moved = true; stage.classList.add('dragging'); view.x = drag.vx + dx; view.y = drag.vy + dy; redraw();
});
function pointerEnd(e, cancel) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (pinch) { if (ptrs.size < 2) pinch = null; if (ptrs.size === 1) { const [id, p] = [...ptrs.entries()][0]; drag = { id, x: p.x, y: p.y, vx: view.x, vy: view.y, moved: true }; } else drag = null; return; }
  const d = drag; drag = null; stage.classList.remove('dragging');
  if (cancel || quiet || !d || d.moved || !ready) return;
  const [lx, ly] = local(e.clientX, e.clientY), x = (lx - view.x) / view.s, y = (ly - view.y) / view.s;
  clickArt(x, y);
}
stage.addEventListener('pointerup', e => pointerEnd(e, false));
stage.addEventListener('pointercancel', e => pointerEnd(e, true));
function clickArt(x, y) {
  if (RM) { clickRegions(x, y); return; }
  if (cornerMarks(sel)) {   // a corner's diamond: switch that corner between sharp and rounded
    const q = sel.junc.findIndex(j => Math.hypot(j.x / 100 - x, j.y / 100 - y) * view.s <= 11);
    if (q >= 0) { setCorners(sel, sel.cst.map((v, i) => i === q ? !v : v)); return; }
  }
  // every shape the click is inside, smallest first; clicking again steps to the next one. Never the background.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const hits = shapes.filter(s => !s.hidden && ctx.isPointInPath(s.dense, x, y)).sort((a, b) => a.area - b.area || a.i - b.i);
  if (!hits.length) { const nb = nearest(x, y); select(nb.s && nb.d * view.s <= 8 ? nb.s : null); return; }   // thin strokes: a near miss still counts
  select(hits[(hits.indexOf(sel) + 1) % hits.length]);
}
function clickRegions(x, y) {
  const reg = regionAt(x, y);
  if (sel && !sel.hidden && !fitting) {
    const hit = cornerList(sel).find(c => Math.hypot(c[0] - x, c[1] - y) * view.s <= 11);
    if (hit) { const f = hit[3].f; selLine = hit[3]; f.cst = f.cst.map((v, i) => i === hit[4] ? !v : v); saveLine(M, f); changed(); refit([f]); return; }
    const nb = nearestLine(x, y, sel);   // a line of the selected object: pick it
    if (nb.st && nb.d * view.s <= 7) { selLine = nb.st; lowerFirst(); renderAll(); draw(); return; }
  }
  // the region under the click, then each of your shapes it is part of; clicking again steps to the next. Never the background.
  if (reg < 0 || reg === M.R.bgRegion) { select(null); return; }
  const hits = shapes.filter(o => !o.hidden && (o.kind === 'region' ? o.r === reg : o.members.includes(reg))).sort((a, b) => (a.kind === 'region' ? 0 : 1) - (b.kind === 'region' ? 0 : 1) || a.area - b.area || a.i - b.i);
  if (!hits.length) { select(null); return; }
  select(hits[(hits.indexOf(sel) + 1) % hits.length]);
}
function zoomAt(f, cx, cy) { const ns = Math.min(Math.max(view.s * f, 0.05), 120); view.x = cx - (cx - view.x) * ns / view.s; view.y = cy - (cy - view.y) * ns / view.s; view.s = ns; redraw(); }
// wheel: scroll zooms; a trackpad pinch arrives as a wheel event with ctrlKey and small deltas, so it gets more gain
stage.addEventListener('wheel', e => { if (!M) return; e.preventDefault(); const [x, y] = local(e.clientX, e.clientY);
  const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1), k = e.ctrlKey ? 0.01 : 0.0015;
  zoomAt(Math.exp(-Math.max(Math.min(dy, 300), -300) * k), x, y); }, { passive: false });
// Safari's own pinch gestures on a trackpad
let gScale = 1;
stage.addEventListener('gesturestart', e => { e.preventDefault(); gScale = 1; });
stage.addEventListener('gesturechange', e => { e.preventDefault(); if (!M) return; const [x, y] = local(e.clientX, e.clientY); zoomAt(e.scale / gScale, x, y); gScale = e.scale; });
stage.addEventListener('gestureend', e => e.preventDefault());
stage.addEventListener('dblclick', e => { if (!M || e.target.closest('button, .busy, .drop')) return; fitView(); draw(); });
const centre = () => { const r = stage.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
$('zin').onclick = () => zoomAt(1.5, ...centre()); $('zout').onclick = () => zoomAt(1 / 1.5, ...centre()); $('zfit').onclick = () => { fitView(); draw(); };
$('zsel').onclick = () => { if (isAll()) { fitView(); draw(); return; } const b = boxOf(targetObjs()); if (b) { fitView({ bbox: b }); draw(); } };

// ================= frames: the artwork and the panels (src/ui/dock.js, dockview) =================
// The artwork and the Source, Shapes and Export panels are dockview panels: drag a tab to dock it elsewhere, drag a
// divider to resize, Reset layout in the header puts them back. Before an image is open, Shapes and Export say so.
const dock = createDock($('dock'), { art: $('stage'), source: $('pane-source'), shapes: $('pane-shapes'), export: $('pane-export') }, {
  onLayout: () => { if (M) redraw(); },
});
$('parts').remove();
const setTab = t => dock.show(t);
$('resetLayout').onclick = () => dock.reset();

// ================= detection settings (the Source tab) =================
// Each change re-runs only what it has to (src/detect.js detectWork): the fit tolerance refits (every kept piece is
// reused), the corner rounding finds corners again and refits, the smallest shape and the color tolerance trace again
// (the old shapes stay until the new ones are ready; their choices carry over). Changes are applied 350 ms after the
// last one, so stepping quickly makes one refit; a change while one is under way joins it or starts it over.
let detectTimer = null, detectT = 0;
const speckDefault = () => M ? Math.sqrt(RM ? M.R.speckArea : M.D.speckArea) : null;
const simplified = () => M && RM && M.R.simplified || null;   // the numbers the simplify step used for the picture shown
const dShown = k => k === 'speck' && want.speck === null ? speckDefault() : k === 'areas' && want.areas === null ? (simplified() || {}).areas ?? null
  : k === 'ncolors' && want.ncolors === null ? (simplified() || {}).colors ?? null : want[k];
const dMax = k => k === 'areas' && simplified() ? simplified().most : DETECT[k].max;
const fmt = (k, v) => v === null || v === undefined ? '–' : (+v).toFixed(DETECT[k].dec);
function renderDetect() {
  $('detectGroup').hidden = !M; if (!M) return;
  $('dNoise').textContent = M.noise.toFixed(2);
  for (const k of DETECT_KEYS) {
    const inp = $(`d-${k}`), S = DETECT[k], v = dShown(k), set = k === 'speck' ? want.speck !== null : want[k] !== S.def;
    if (inp.type === 'checkbox') { inp.checked = !!want[k]; continue; }
    if (inp.type === 'range') { inp.value = v; inp.classList.toggle('set', set); continue; }
    if (document.activeElement !== inp) inp.value = fmt(k, v);
    inp.classList.toggle('set', set);
    const box = inp.closest('.step'); box.querySelector('[data-d="-1"]').disabled = v === null || v <= S.min; box.querySelector('[data-d="1"]').disabled = v === null || v >= dMax(k);
  }
  $('dFitPx').textContent = (want.fit * M.noise).toFixed(2);
  $('dColorsL').hidden = $('dColorsW').hidden = $('dSimplifyL').hidden = $('dSimplifyW').hidden = !RM;
  $('dPinchL').hidden = $('dPinchW').hidden = !RM || !!want.simplify;
  $('dAreasL').hidden = $('dAreasW').hidden = $('dNcolorsL').hidden = $('dNcolorsW').hidden = !RM || !want.simplify;
  $('dAreasMost').textContent = simplified() ? simplified().most : '–';
  $('dSpeckL').title = RM ? 'Specks smaller than this join the color around them' : 'Shapes smaller than this start hidden';
  $('dReset').disabled = sameDetect(want, detectDefaults());
}
// a value typed or stepped to: clamped to its range and step; for the smallest shape, a value within half a step of
// the image's own default is the default (so stepping back lands on it exactly)
function detectSet(k, v) {
  if (k === 'speck') { const d = speckDefault(); v = clampDetect(k, v); if (Math.abs(v - d) < DETECT.speck.step / 2) v = null; }
  else { v = clampDetect(k, v); if (v !== null && k === 'areas') v = Math.min(v, dMax(k)); }
  if (want[k] === v) { renderDetect(); return; }
  want[k] = v; renderDetect(); detectSoon();
}
function detectSoon(ms = 350) { clearTimeout(detectTimer); detectTimer = setTimeout(applyDetect, ms); }
function applyDetect() {
  detectTimer = null; if (!M || !img) return;
  if (tracing) { if (detectWork(tracing.d, want) === 'trace') retrace({ ...want }); return; }   // other changes follow when it is done
  if (!ready) { detectSoon(); return; }   // still fitting the first time: wait
  const work = detectWork(M.detect, want);
  if (!work) return;
  if (work === 'trace') { retrace({ ...want }); return; }
  let list = [], lost = 0;
  if (want.fit !== M.detect.fit) list = RM ? setRegionFit(M, want.fit) : setFit(M, want.fit);
  if (want.rounding !== M.detect.rounding) { const r = RM ? setRegionCorner(M, want.rounding) : setCorner(M, want.rounding); list = [...new Set([...list, ...r.todo])]; lost = r.lost; }
  $('detectNote').textContent = lost ? `${lost === 1 ? 'One corner you switched has' : `${lost} corners you switched have`} no corner to go to now and ${lost === 1 ? 'was' : 'were'} reset.` : '';
  const t0 = performance.now(), my = job;
  for (const f of list) { stale(f); f.rough = false; }
  saveLocal(); renderDetect(); renderAll();
  if (!list.length) { window.__timing.detect = 0; return; }
  fitShapes(list, () => { if (my !== job) return; window.__timing.detect = Math.round(performance.now() - t0); saveLocal(); renderDetect(); renderAll(); }, false, true);
  draw();
}
function cancelTrace() { if (tracing) { tracing.cancel = true; tracing = null; } }
// trace the open image again with settings d; the shapes shown stay until the new ones are ready. saved: choices to
// apply instead of carrying the current ones over (a working file opened onto this image)
function retrace(d, saved = null) {
  cancelTrace();
  const T0 = { d, cancel: false }; tracing = T0; detectT = performance.now();
  if (run) { run.stop = true; kick(); }
  lowerStop(); ready = false; setReady(); renderAll(); renderDetect();
  setBusy('Tracing again…', false, true);
  $('busyStop').onclick = () => { if (tracing !== T0) return; cancelTrace(); want = { ...M.detect }; ready = true; setBusy(null); setReady(); renderAll(); renderDetect(); lowerStart(); };
  const gen = traceImage(img.rgba, img.w, img.h, traceOptions(d)), old = M;
  const step = () => {
    if (T0.cancel || tracing !== T0) return;
    let r; const t = performance.now();
    try { do r = gen.next(); while (!r.done && performance.now() - t < 30); }
    catch (err) { tracing = null; want = { ...M.detect }; ready = true; setBusy(null); setReady(); renderDetect(); $('detectNote').textContent = `Could not trace again: ${err.message}.`; return; }
    if (!r.done) { setTimeout(step, 0); return; }
    tracing = null; job++; run = null; fitting = false;
    start(r.value, saved, { ...d }, saved ? null : old);
  };
  setTimeout(step, 0);
}
// one step up or down from the value shown. Areas go by a fifth of what is there (at least one), so a picture of a
// hundred areas is not a hundred presses from ten.
const stepped = (k, dir) => { const v = +dShown(k); return k === 'areas' ? (dir > 0 ? Math.max(v + 1, Math.round(v * 1.25)) : Math.min(v - 1, Math.round(v / 1.25))) : v + dir * DETECT[k].step; };
$('detect').addEventListener('click', e => { const b = e.target.closest('button[data-d]'); if (!b || !M) return;
  const k = b.closest('.step').dataset.k; detectSet(k, stepped(k, +b.dataset.d)); });
$('detect').addEventListener('change', e => { const k = e.target.id && e.target.id.startsWith('d-') ? e.target.id.slice(2) : null; if (!k || !M) return;
  if (e.target.type === 'checkbox') { detectSet(k, e.target.checked ? 1 : 0); return; }
  const v = e.target.value.trim().replace(',', '.');
  if (v === '' && DETECT[k].def === null && k !== 'speck') { detectSet(k, null); e.target.value = fmt(k, dShown(k)); return; }   // emptied: back to the picture's own
  if (v === '' || !Number.isFinite(+v)) { e.target.value = fmt(k, dShown(k)); return; } detectSet(k, +v); e.target.value = fmt(k, dShown(k)); });
$('detect').addEventListener('keydown', e => { const k = e.target.id && e.target.id.startsWith('d-') ? e.target.id.slice(2) : null; if (!k || !M || e.target.type === 'checkbox') return;
  if (e.key === 'Enter') { e.target.blur(); return; }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); if (dShown(k) !== null) detectSet(k, stepped(k, e.key === 'ArrowUp' ? 1 : -1)); e.target.value = fmt(k, dShown(k)); } });
$('dReset').onclick = () => { if (!M) return; want = detectDefaults(); renderDetect(); detectSoon(0); };

// ================= the Shapes tab =================
const nameOf = o => RM ? o.name : `Shape ${o.i + 1}`;
const ptsOf = o => RM ? objPoints(o) : o.npts();
const adjusted = s => s.off || s.cst.some((v, q) => v !== !!s.junc[q].s) || (s.ell && !s.useEll);
const layers = () => (RM ? rOrder(M) : orderOf(shapes)).reverse();   // top layer first
// Cut-outs. A shape inside another shape (ink: its parent; regions: a region or shape whose outline is exactly a hole
// in another's) with no fill is a cut-out: part of that shape's outline, a hole showing what is behind it. It is
// listed indented under it, with no handle, and moves with it. With a fill it is a layer of its own.
let holes = null, holesKey = '';
function innerOf(o) {
  if (!M || !o || o === ALL || o === BG) return null;
  if (!RM) return o.parent >= 0 ? shapes[o.parent] || null : null;
  const key = shapes.map(q => q.kind === 'shape' ? `s${q.id}${q.hidden ? 'h' : ''}` : `${q.hidden ? 'h' : ''}`).join(',');
  if (!holes || key !== holesKey) { holes = holeParents(M); holesKey = key; }
  return holes.get(o) || null;
}
const isCut = o => !o.fill && !!innerOf(o);
const tops = () => layers().filter(o => !isCut(o));   // rows with a handle: what can be restacked
// the rows as listed: each layer, then the cut-outs in it (and in them), indented: [object, level]
function rowOrder() {
  const L = layers(), out = [], kids = new Map(), seen = new Set();
  for (const o of L) if (isCut(o)) { const p = innerOf(o); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(o); }
  const put = (o, lv) => { if (seen.has(o)) return; seen.add(o); out.push([o, lv]); for (const c of kids.get(o) || []) put(c, lv + 1); };
  for (const o of L) if (!isCut(o)) put(o, 0);
  for (const o of L) if (!seen.has(o)) put(o, 0);   // (a loop of cut-outs cannot happen; listed anyway)
  return out;
}
const EYE_OPEN = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M1.5 10S5 4 10 4s8.5 6 8.5 6-3.5 6-8.5 6S1.5 10 1.5 10z"/><circle cx="10" cy="10" r="2.6"/></svg>';
const EYE_SHUT = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3.2 4.5 8 4.5 8-4.5 8-4.5"/><path d="M4.5 12.8 3 15M10 14.5V17M15.5 12.8 17 15"/></svg>';
const GRIP = '<svg viewBox="0 0 10 14" aria-hidden="true"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="7" r="1.3"/><circle cx="7" cy="7" r="1.3"/><circle cx="3" cy="11" r="1.3"/><circle cx="7" cy="11" r="1.3"/></svg>';
const WHY = { small: 'too small', unfit: 'not fitted' };
const swatch = f => `<span class="sw ${f ? '' : 'nofill'}" style="${f && okHex(f.hex) ? 'background:' + f.hex + (f.op < 1 ? `;opacity:${0.3 + 0.7 * f.op}` : '') : ''}" title="${f ? esc(f.hex) : 'No fill'}"></span>`;
// The list: All shapes, Background, then a block per layer that can move (its row and the cut-outs nested under it,
// joined to it by a line), top first. Blocks are dragged by their handle (src/ui/layerdrag.js, @dnd-kit/dom).
let listDirty = false;
function renderList() {
  if (!M) { $('list').innerHTML = ''; return; }
  if (layerDnd.dragging) { listDirty = true; return; }   // drawn again when the drag ends
  listDirty = false;
  const row = (k, name, { fill, hidden, handle, eye, extra = '', level = 0, last = false }) => {
    const on = k === ALL ? isAll() : k === BG ? targets.has(BG) : targets.has(shapes[+k]);
    return `<div class="srow ${on ? 'on' : ''} ${hidden ? 'hid' : ''} ${k === ALL || k === BG ? 'special' : level ? `nest${last ? ' last' : ''}` : 'top'}" role="option" aria-selected="${on}" data-k="${k}"${level ? ` style="--lv:${level}" aria-level="${level + 1}"` : ''}>` +
      (level ? '' : `<span class="handle ${handle ? '' : 'none'}" ${handle ? `tabindex="0" role="button" aria-label="Move ${esc(name)}" title="Drag to change the layer order"` : 'aria-hidden="true"'}>${handle ? GRIP : ''}</span>`) +
      `<input type="checkbox" ${on ? 'checked' : ''} aria-label="Select ${esc(name)}" tabindex="-1">` +
      `<span class="name">${esc(name)}${extra}</span>${fill === undefined ? '<span></span>' : swatch(fill)}` +
      (eye ? `<button class="eye" data-eye="${k}" aria-label="${hidden ? 'Show' : 'Hide'} ${esc(name)}" title="${hidden ? 'Show' : 'Hide'}">${hidden ? EYE_SHUT : EYE_OPEN}</button>` : '<span></span>') + `</div>`;
  };
  let h = row(ALL, 'All shapes', {}) + row(BG, 'Background', { fill: bg().fill });
  h += '<div class="lend" aria-hidden="true">Top</div>';
  const R = rowOrder(), tops = [];
  R.forEach(([o, level], n) => {
    const i = shapes.indexOf(o), tag = o.hidden ? (RM ? 'hidden' : WHY[o.why] || 'hidden') : level ? 'cut out' : RM && o.kind === 'shape' ? 'yours' : '';
    if (!level) { if (tops.length) h += '</div>'; tops.push(o); h += `<div class="lblock" role="presentation">`; }
    const last = level > 0 && !(R[n + 1] && R[n + 1][1] >= level);
    h += row(i, nameOf(o), { fill: o.fill, hidden: o.hidden, handle: !level, eye: true, level, last, extra: tag ? `<span class="k">${tag}</span>` : '' });
  });
  if (tops.length) h += '</div>';
  $('list').innerHTML = h + '<div class="lend" aria-hidden="true">Bottom</div>';
  layerDnd.bind([...$('list').querySelectorAll('.lblock')], tops);
}
// ---- sheets: a view that takes over its panel's frame (the shape selector, the colors editor). Its
// buttons and Done are in a bar at the top; the rest fills the frame and scrolls. Closing it puts the panel back as it
// was: the panel's own groups, scrolled where they were, and the focus on what opened it.
const sheetWas = new Map();   // pane -> { top, opener }
const hostOf = pane => pane.parentElement && pane.parentElement.classList.contains('dhost') ? pane.parentElement : null;
const sheetOn = id => $(id).classList.contains('on');
function openSheet(id, opener) {
  const sh = $(id), pane = sh.closest('.pane'), cur = pane.querySelector(':scope > .sheet.on');
  if (cur === sh) return;
  if (!sheetWas.has(pane)) { const h = hostOf(pane); sheetWas.set(pane, { top: h ? h.scrollTop : 0, opener }); }
  if (cur) cur.classList.remove('on');
  sh.classList.add('on'); pane.classList.add('sheeting'); sh.querySelector('.sbody').scrollTop = 0;
  sh.focus({ preventScroll: true });
}
function closeSheet(id) {
  const sh = $(id); if (!sh.classList.contains('on')) return;
  const pane = sh.closest('.pane'), was = sheetWas.get(pane) || { top: 0 };
  sh.classList.remove('on'); pane.classList.remove('sheeting'); sheetWas.delete(pane);
  if (id === 'listSheet') { $('sPick').setAttribute('aria-expanded', 'false'); }
  const h = hostOf(pane); if (h) h.scrollTop = was.top;
  const o = was.opener && (was.opener.isConnected ? was.opener : was.opener.id && $(was.opener.id));
  if (o && h && h.contains(o)) o.focus({ preventScroll: true });
}
function closeSheets() { for (const sh of document.querySelectorAll('.sheet.on')) closeSheet(sh.id); }
// the one sheet open in a panel that is in front (for Esc)
const frontSheet = () => [...document.querySelectorAll('.sheet.on')].find(sh => { const p = sh.closest('.pane'); return hostOf(p) && dock.visible(p.id.slice(5)); }) || null;

function openList(open) {
  $('sPick').setAttribute('aria-expanded', open);
  if (!open) { closeSheet('listSheet'); return; }
  renderList(); openSheet('listSheet', $('sPick'));
  const b = $('list').querySelector('.srow.on:not(.special)'); if (b) b.scrollIntoView({ block: 'nearest' });
}
$('sPick').onclick = () => { if (M) openList(!sheetOn('listSheet')); };
$('listDone').onclick = () => openList(false);
const keyOf = el => { const k = el.closest('.srow').dataset.k; return k === ALL || k === BG ? k : shapes[+k]; };
$('list').addEventListener('click', e => {
  if (!M || e.target.closest('.handle')) return;
  const r = e.target.closest('.srow'); if (!r) return;
  const eye = e.target.closest('.eye'); if (eye) { setHidden(keyOf(eye), null); return; }
  const t = keyOf(r);
  if (e.target.matches('input[type=checkbox]')) toggleTarget(t); else { selectOnly(t); openList(false); }
});
// dragging a block by its handle changes the layer order (src/ui/layerdrag.js: mouse, touch, pen and keyboard, with a
// line where it will go); ↑ and ↓ on a focused handle move it one layer at once
const focusHandle = o => { const h = $('list').querySelector(`.srow[data-k="${shapes.indexOf(o)}"] .handle`); if (h) h.focus(); };
const layerDnd = layerDrag($('list'), { name: nameOf, onDrop: (o, to) => moveLayer(o, to),
  onEnd: (o, keyboard) => { if (listDirty) renderList(); if (keyboard && o) focusHandle(o); } });
$('list').addEventListener('keydown', e => {
  const hd = e.target.closest('.handle:not(.none)'); if (!hd || layerDnd.dragging || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault(); e.stopPropagation();
  const o = keyOf(hd), L = tops(), i = L.indexOf(o), to = i + (e.key === 'ArrowUp' ? -1 : 1); if (to < 0 || to >= L.length) return;
  moveLayer(o, to); focusHandle(o);
});
// put o at position `to` of the rows with a handle (top first; cut-outs go with the shape they are in): it goes
// between its new neighbours in paint order. Its layer number is set between theirs, then layer numbers are
// renumbered keeping ties (shapes that share a layer and a color are written as one path).
function moveLayer(o, to, quiet = false) {
  const L = tops().filter(q => q !== o); L.splice(to, 0, o);
  const above = L[to - 1] || null, below = L[to + 1] || null;   // above: painted over o; below: painted under o
  if (above && below && above.z > below.z) o.z = (above.z + below.z) / 2;
  else if (above && below) { L.slice().reverse().forEach((q, z) => { q.z = z; }); }   // neighbours share a layer: number every layer
  else if (below) o.z = below.z + 1; else if (above) o.z = above.z - 1;
  const zs = [...new Set(shapes.map(q => q.z))].sort((a, b) => a - b); for (const q of shapes) q.z = zs.indexOf(q.z);
  if (quiet) return;
  if (!show.infill) { show.infill = true; show.diff = false; renderShow(); }
  changed();
}
// a cut-out given a color becomes a layer of its own: painted right above the shape it is in, unless it already is above it
function liftOut(o, wasCut) {
  if (!wasCut || !o.fill) return; let p = innerOf(o); while (p && isCut(p)) p = innerOf(p); if (!p) return;
  const order = RM ? rOrder(M) : orderOf(shapes); if (order.indexOf(o) > order.indexOf(p)) return;
  const T = tops().filter(q => q !== o); moveLayer(o, Math.max(0, T.indexOf(p)), true);
}
function setHidden(o, v) {
  if (o === ALL || o === BG || !o) return;
  o.hidden = v === null ? !o.hidden : v; o.why = o.hidden ? 'you' : '';
  if (RM) { if (o.hidden && sel === o) selLine = null; recompute(); }
  else if (!o.hidden && !o.built) { o.why = ''; refit([o]); }
  changed();
}
function selectOnly(t, zoom) {
  targets = new Set([t || ALL]); sel = single(); selLine = null; autoLine(); lowerFirst();
  if (zoom && sel) fitView(sel);
  renderAll(); draw();
  const r = $('list').querySelector('.srow.on'); if (r && sheetOn('listSheet')) r.scrollIntoView({ block: 'nearest' });
}
function toggleTarget(t) {
  if (t === ALL) { selectOnly(ALL); return; }
  targets.delete(ALL); if (targets.has(t)) targets.delete(t); else targets.add(t);
  if (!targets.size) targets.add(ALL);
  sel = single(); selLine = null; autoLine(); lowerFirst(); renderAll(); draw();
}
const select = (s, zoom) => selectOnly(s || ALL, zoom);
function stepSel(d) {   // the background first, then the shown shapes, top layer first
  const L = [BG, ...layers().filter(o => !o.hidden)];
  let j = selBg() ? 0 : sel ? L.indexOf(sel) : (d > 0 ? -1 : 1);
  if (sel && j < 0) j = 0;
  const t = L[((j + d) % L.length + L.length) % L.length];
  selectOnly(t, t !== BG);
}
function changed() { for (const o of targetObjs()) o.cache = null; saveLocal(); renderAll(); renderSize(); draw(); }
function renderAll() { renderTarget(); if (sheetOn('listSheet')) renderList(); renderPoints(); renderCorners(); renderFill(); totals(); }

function renderTarget() {
  if (!M) return;
  const objs = targetObjs();
  $('sTitle').textContent = $('listTitle').textContent = isAll() ? ('All shapes') : selBg() ? 'Background' : sel ? nameOf(sel) + (sel.hidden ? ' (hidden)' : '') : `${targets.size} selected`;
  $('allWarn').hidden = !isAll();
  $('zsel').disabled = !isAll() && !objs.length;
  $('zsel').textContent = isAll() ? 'Zoom all' : 'Zoom to shape';
  $('zsel').title = isAll() ? 'Show every shape' : objs.length > 1 ? 'Zoom to the selected shapes' : 'Zoom to the selected shape';
  if (RM) {
    const regs = objs.filter(o => o.kind === 'region'), mine = objs.filter(o => o.kind === 'shape');
    $('listOps').hidden = isAll() || selBg();
    $('joinGo').disabled = !ready || fitting || regs.length < 2 || mine.length > 0 || !connected(M, regs.map(o => o.r));
    $('joinGo').title = regs.length < 2 ? 'Tick two or more regions that touch' : connected(M, regs.map(o => o.r)) ? 'Join the ticked regions into one shape' : 'The ticked regions must all touch';
    $('sDelete').disabled = !mine.length || regs.length > 0 || targets.has(BG);
    const lines = sel && !sel.hidden ? objLines(sel) : [];
    $('lineInfo').hidden = !sel || sel.hidden || lines.length < 2;
    if (sel && !sel.hidden && lines.length > 1) {
      if (!selLine) $('lineInfo').textContent = `${lines.length} lines · no line picked`;
      else { const others = shapes.filter(q => q !== sel && !q.hidden && objLines(q).includes(selLine)).map(q => q.name);
        $('lineInfo').textContent = `Line ${lines.indexOf(selLine) + 1} of ${lines.length} picked${others.length ? ` · shared with ${others.join(', ')}` : ''}`; }
    }
  } else { $('listOps').hidden = true; $('lineInfo').hidden = true; }
}
// the fitter − and + work on: ink, the selected shape; regions, the picked line
const target = () => RM ? (selLine && done(selLine.f) ? selLine.f : null) : (sel && done(sel) ? sel : null);
const fitsOf = objs => RM ? [...new Set(objs.filter(o => !o.hidden).flatMap(o => objLines(o)))].map(st => st.f) : objs;
function renderPoints() {
  if (!M) return;
  const f = target(), objs = targetObjs().filter(o => !o.hidden), one = !!sel && !selBg();
  for (const id of ['kMinus', 'kPlus']) $(id).disabled = !f || !ready;
  if (f) {
    $('kMinus').disabled = f.k <= (f.floor ? f.kmin : f.lowest()) || f.want != null || !ready; $('kPlus').disabled = f.k >= f.kmax || !ready;
    $('sKVal').textContent = f.want != null ? '…' : `${f.npts()} ${f.npts() === 1 ? 'point' : 'points'}`;
    if (RM && sel && objLines(sel).length > 1) $('sKVal').textContent += ` (line)`;
  } else {
    const ok = objs.length && objs.every(o => RM ? objReady(o) : done(o));
    $('sKVal').textContent = selBg() ? '–' : ok ? `${objs.reduce((t, o) => t + ptsOf(o), 0)} points` : objs.length ? '…' : '–';
  }
  const mt = one && !sel.hidden && (RM ? objReady(sel) : done(sel)); $('matchW').hidden = !mt; if (mt) $('sMatch').textContent = (match(sel) * 100).toFixed(1) + '%';
  const fs = selBg() ? [] : f ? [f] : fitsOf(objs).filter(q => q.built);
  const atBest = fs.length > 0 && fs.every(q => q.off === 0 && (!q.ell || q.useEll)) && fs.every(q => !q.rough) && (!isAll() || shapes.every(s => s.why !== 'unfit'));
  $('sBest').textContent = isAll() || targets.size > 1 ? 'Best fit all' : 'Best fit';
  $('sBest').classList.toggle('on', atBest); $('sBest').setAttribute('aria-pressed', atBest);
  $('sBest').disabled = !ready || selBg() || (!fs.length && !isAll());
  $('sBest').title = atBest ? 'At best fit' : 'Back to best fit';
}
function setK(k) { const f = target(); if (!f) return;
  const lo = f.floor ? f.kmin : f.lowest(); f.off = Math.min(Math.max(k, lo), f.kmax) - f.rec; f.place(); if (RM) saveLine(M, f); changed();
  if (f.want != null) fitShapes([f], () => { if (RM) saveLine(M, f); changed(); }, false); }   // fewer points than worked out so far: work out the counts below
$('kMinus').onclick = () => { const f = target(); if (f) setK(f.k - 1); };
$('kPlus').onclick = () => { const f = target(); if (f) setK(f.k + 1); };
$('sBest').onclick = () => {
  if (!ready || selBg()) return;
  if (isAll()) { allBest(); return; }
  const f = target(), list = f && !(RM && targets.size > 1) && !(RM && !selLine) ? [f] : fitsOf(targetObjs());
  const todo = [];
  for (const q of list) { q.off = 0; if (q.ell) q.useEll = true; q.cache = null; if (q.rough || !q.built) todo.push(q); else q.place(); if (RM) saveLine(M, q); }
  if (!RM) for (const s of targetObjs()) if (s.why === 'unfit') { s.hidden = false; s.why = ''; if (!todo.includes(s)) todo.push(s); }
  if (todo.length) refit(todo); changed();
};
function allBest() {
  if (RM) {
    for (const [k, v] of M.lines) { delete v.offset; delete v.curves; if (!Object.keys(v).length) M.lines.delete(k); }
    const todo = [];
    for (const st of M.stretches) { const f = st.f; f.off = 0; f.useEll = !!f.ell; f.cache = null; if (f.rough || !done(f)) todo.push(f); else f.place(); }
    refit(todo); changed(); return;
  }
  const go = () => { ready = true; for (const s of shapes) { s.off = 0; if (s.built) s.place(); s.useEll = !!s.ell; s.cache = null; } changed(); setReady(); };
  const todo = shapes.filter(s => !s.scanned || !s.built); for (const s of todo) if (s.why === 'unfit') { s.hidden = false; s.why = ''; }
  if (todo.length) { ready = false; setReady(); fitShapes(todo, go, true); } else go();
}
// corners: st[q] true = sharp. The shape is refitted around them (in the background).
function setCorners(s, st) { if (!ready || !st.some((v, q) => v !== s.cst[q])) return; s.cst = st; changed(); refit([s]); }
function cornersOf(objs) { return RM ? fitsOf(objs).flatMap(f => f.ell && f.useEll ? [] : f.cst) : objs.filter(s => !s.hidden && !(s.ell && s.useEll)).flatMap(s => s.cst); }
function renderCorners() {
  if (!M) return;
  const objs = selBg() ? [] : targetObjs(), cs = cornersOf(objs), n = cs.length;
  for (const id of ['cSharp', 'cRound']) $(id).disabled = !ready || !n;
  $('cSharp').classList.toggle('on', n > 0 && cs.every(v => v)); $('cRound').classList.toggle('on', n > 0 && cs.every(v => !v));
  $('cSharp').title = n ? `Make ${n === 1 ? 'the corner' : `all ${n} corners`} sharp: one point where the sides cross` : 'No corners here';
  $('cRound').title = n ? `Make ${n === 1 ? 'the corner' : `all ${n} corners`} rounded, as in the image` : 'No corners here';
  const e = RM ? singleLoop(sel) : sel && !sel.hidden ? sel : null, kind = e && e.ell ? (e.ell.circle ? 'circle' : 'ellipse') : '';
  $('sEll').hidden = !kind;
  if (kind) { $('sEll').textContent = e.useEll ? 'Fit with curves' : `Write as ${kind === 'circle' ? 'a circle' : 'an ellipse'}`; $('sEll').title = e.useEll ? `Written as an exact ${kind}` : `This outline matches ${kind === 'circle' ? 'a circle' : 'an ellipse'}`; }
}
for (const [id, m] of [['cSharp', 'sharp'], ['cRound', 'round']]) $(id).onclick = () => {
  if (!ready) return;
  const objs = targetObjs(), list = [];
  if (!RM) { for (const s of objs) { const v = cornerStates(s, m); if (v.some((x, q) => x !== s.cst[q])) { s.cst = v; list.push(s); } } }
  else for (const f of fitsOf(objs)) { const v = cornerStates(f, m); if (v.some((x, q) => x !== f.cst[q])) { f.cst = v; saveLine(M, f); list.push(f); } }
  changed(); refit(list); };
const singleLoop = o => { if (!o || o.hidden) return null; const L = objLines(o); return L.length === 1 && L[0].closed ? L[0].f : null; };
$('sEll').onclick = () => { const f = RM ? singleLoop(sel) : sel; if (!f || !f.ell) return; f.useEll = !f.useEll; f.cache = null; if (RM) saveLine(M, f); changed(); };
const cornerMarks = s => s && !RM && s.junc.length && done(s) && !s.hidden && !(s.ell && s.useEll);   // marks are shown, and clickable, on the selected shape

// ---- fill: color blocks, and the colors editor
const lower = t => t.charAt(0).toLowerCase() + t.slice(1);
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.2 2.3a1.5 1.5 0 0 1 2.1 0l.4.4a1.5 1.5 0 0 1 0 2.1L5.6 12.9 2.5 13.5l.6-3.1z"/><path d="M9.8 3.7l2.5 2.5"/></svg>';
function renderFill() {
  if (!M) return;
  const objs = selBg() ? [bg()] : [...(targets.has(BG) && !isAll() ? [bg()] : []), ...targetObjs()];
  const all = c => objs.length > 0 && objs.every(o => o.fill === c);
  // for shapes inside another shape, no fill is "Cut out of <that shape>" (a hole in it); otherwise plain "No fill".
  // A shape can only be cut out of the shape it is inside, so the button names that shape.
  const inner = !selBg() && !targets.has(BG) && objs.length > 0 && objs.every(o => o !== bg() && innerOf(o));
  const ps = inner ? [...new Set(objs.map(innerOf))] : [], pn = ps.length === 1 ? lower(nameOf(ps[0])) : '';
  const none = inner ? [pn ? `Cut out of ${pn}` : 'Cut out', `No fill: a hole in ${pn || 'the shape each is inside'}, showing what is behind it`]
    : ['No fill', 'Not filled: not drawn. Only a shape inside another can be cut out of it'];
  const op = c => c.op < 1 ? `<span class="opn" aria-hidden="true">${Math.round(c.op * 100)}</span>` : '';
  $('fillRow').innerHTML = `<button data-f="-1" class="txt ${inner ? 'cut' : 'none'} ${all(null) ? 'on' : ''}" title="${esc(none[1])}" aria-pressed="${all(null)}">${esc(none[0])}</button>` +
    M.palette.map((c, i) => `<button data-f="${i}" class="c ${all(c) ? 'on' : ''}" style="--c:${okHex(c.hex) ? c.hex : '#000000'};--a:${Math.round(c.op * 100)}%" title="${esc(c.hex)}${c.op < 1 ? ', ' + Math.round(c.op * 100) + '% opacity' : ''}" aria-label="Fill ${esc(c.hex)}${c.op < 1 ? `, ${Math.round(c.op * 100)}% opacity` : ''}" aria-pressed="${all(c)}">${op(c)}</button>`).join('') +
    `<button id="editColors" class="small icon" title="Edit colors" aria-label="Edit colors">${PENCIL}</button>`;
}
$('fillRow').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !M) return;
  if (b.id === 'editColors') { openColors(); return; }
  const c = +b.dataset.f < 0 ? null : M.palette[+b.dataset.f];
  if (selBg() || targets.has(BG)) bg().fill = c;
  const objs = targetObjs(), was = new Map(objs.map(o => [o, isCut(o)]));
  for (const o of objs) o.fill = c;
  for (const o of objs) liftOut(o, was.get(o));
  colorsChanged();
});
function renderPalette() {
  if (!M) return;
  const palette = M.palette, word = RM ? 'item' : 'shape';
  $('palette').innerHTML = palette.length ? palette.map((c, i) => { const n = shapes.filter(s => s.fill === c).length, onBg = bg().fill === c;
    return `<div class="chip"><input type="color" data-i="${i}" value="${okHex(c.hex) ? esc(c.hex) : '#000000'}" aria-label="Color ${i + 1}"><span class="hex">${esc(c.hex)}</span><span class="n" title="${n} ${word}${n === 1 ? '' : 's'}${onBg ? ' and the background' : ''}">${n} ${word}${n === 1 ? '' : 's'}${onBg ? ' + bg' : ''}</span><span class="op" title="Opacity"><input type="number" data-op="${i}" min="0" max="100" step="5" value="${Math.round(c.op * 100)}" aria-label="Opacity of color ${i + 1}, percent">%</span><button data-rm="${i}" class="small" title="Remove this color; its shapes lose their fill" aria-label="Remove color ${i + 1}">×</button></div>`; }).join('')
    : '<div class="note">No colors yet.</div>';
  $('xInherit').innerHTML = '<option value="-1">None</option>' + palette.map((c, i) => `<option value="${i}" ${X().inherit === c ? 'selected' : ''}>${esc(c.hex)}</option>`).join('');
  renderSize();
}
function openColors() { renderPalette(); openSheet('colors', $('editColors')); }
$('colorsClose').onclick = () => closeSheet('colors');
function infillOn() { if (!show.infill) { show.infill = true; show.diff = false; renderShow(); } }
function colorsChanged() { if (RM) recompute(); infillOn(); saveLocal(); renderPalette(); renderAll(); renderSize(); draw(); }
$('palette').addEventListener('input', e => { const o = e.target.dataset.op;
  if (o != null) { M.palette[+o].op = Math.min(Math.max((+e.target.value || 0) / 100, 0), 1); infillOn(); draw(); return; }
  const i = e.target.dataset.i; if (i == null) return; M.palette[+i].hex = e.target.value;
  e.target.parentNode.querySelector('.hex').textContent = e.target.value; infillOn(); draw(); });
$('palette').addEventListener('change', e => { if (e.target.dataset.i != null || e.target.dataset.op != null) { saveLocal(); renderAll(); renderSize(); } });
$('palette').addEventListener('click', e => { const b = e.target.closest('button[data-rm]'); if (!b) return; const c = M.palette[+b.dataset.rm];
  for (const s of shapes) if (s.fill === c) s.fill = null; if (bg().fill === c) bg().fill = null; if (X().inherit === c) X().inherit = null; M.palette.splice(+b.dataset.rm, 1); colorsChanged(); });
const NEWC = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#6a4ce2', '#ffffff', '#191919'];
$('addColor').onclick = () => { M.palette.push({ hex: NEWC.find(h => !M.palette.some(c => c.hex.toLowerCase() === h)) || '#808080', op: 1 }); saveLocal(); renderPalette(); renderFill(); };
$('resetColors').onclick = () => { if (RM) detectedRegionColors(M); else detectedColors(M); colorsChanged(); };

// ---- joining regions and deleting your shapes (regions), from the selector
$('joinGo').onclick = () => {
  const regs = targetObjs().filter(o => o.kind === 'region').map(o => o.r);
  if (!RM || !connected(M, regs)) return;
  const o = joinRegions(M, regs); dense(o); targets = new Set([o]); sel = o; selLine = null;
  const t0 = performance.now(); recompute(); afterFit(() => { window.__timing.join = Math.round(performance.now() - t0); });
  infillOn(); $('workNote').textContent = ''; changed(); if (sheetOn('listSheet')) renderList();
};
$('sDelete').onclick = () => {
  const mine = targetObjs().filter(o => o.kind === 'shape'); if (!RM || !mine.length) return;
  for (const o of mine) deleteShape(M, o); shapes = M.objects; targets = new Set([ALL]); sel = null; selLine = null; recompute(); changed();
};

// ---- show
const SRC = [['none', 'None'], ['original', 'Original'], ['gray', 'Grayscale']];
const TOG = [['outline', 'Outline', 'The vector outline'], ['points', 'Points', 'The points on it'], ['infill', 'Infill', 'Shapes filled with their colors'], ['diff', 'Noise', 'Where the vector and the source differ']];
function renderShow() {
  $('srcSeg').innerHTML = SRC.map(([k, l]) => `<button data-k="${k}" class="${show.source === k ? 'on' : ''}" aria-pressed="${show.source === k}">${l}</button>`).join('');
  $('toggles').innerHTML = TOG.map(([k, l, t]) => `<button data-k="${k}" class="${show[k] ? 'on' : ''}" aria-pressed="${show[k]}" title="${t}">${l}</button>`).join('');
}
$('srcSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; show.source = b.dataset.k; renderShow(); draw(); });
$('toggles').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.k; show[k] = !show[k];
  if (show[k] && k === 'infill') show.diff = false; if (show[k] && k === 'diff') show.infill = false;   // one or the other
  renderShow(); draw(); });

// ================= the Export tab =================
function totals() {
  if (!M) return;
  const L = shapes.filter(s => !s.hidden), nh = shapes.length - L.length;
  $('tPts').textContent = RM ? L.filter(o => o.fill).reduce((a, o) => a + objPoints(o), 0) : L.reduce((a, s) => a + s.npts(), 0);
  $('tShown').textContent = L.length; $('tShownL').textContent = RM ? 'shown' : L.length === 1 ? 'shape shown' : 'shapes shown';
  $('tHidden').textContent = nh;
  if (RM) { $('tAdj').textContent = M.lines.size; $('tAdjL').textContent = M.lines.size === 1 ? 'line adjusted' : 'lines adjusted'; }
  else { $('tAdj').textContent = L.filter(adjusted).length; $('tAdjL').textContent = 'adjusted'; }
}
const svgOut = () => RM ? svgRegions(M) : svgText(svgState());
window.__svg = () => (ready && !fitting ? svgOut() : null);   // the SVG as exported (for tests)
window.__workers = () => pool.length;   // (for tests)
// the frames (for tests): narrow or not, the panels in each group, which is in front, and each group's box
window.__dock = () => ({ narrow: dock.narrow, groups: dock.api.groups.map(g => g.panels.map(p => p.id)), active: dock.api.groups.map(g => g.activePanel ? g.activePanel.id : null),
  boxes: Object.fromEntries(dock.api.groups.flatMap(g => { const r = g.element.getBoundingClientRect(); return g.panels.map(p => [p.id, { x: r.x, y: r.y, w: r.width, h: r.height }]); })) });
function renderSize() { if (!M) return; renderRaster(); if (!ready || fitting) return; const n = new Blob([svgOut()]).size; $('xSize').textContent = n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(1)} KB`; }
function syncExport() { const x = X(); $('xCrop').value = x.crop; $('xSquare').checked = x.square; $('xPad').value = x.pad; $('xTitle').value = x.title; $('xPrec').value = x.prec; $('xMin').checked = x.minify; $('xIds').checked = x.ids; $('xSeams').checked = x.seams !== false; renderRaster(); }
function exportChanged() { if (!M) return; const x = X(); x.crop = $('xCrop').value; x.square = $('xSquare').checked; x.pad = Math.min(Math.max(+$('xPad').value || 0, 0), 50); x.title = $('xTitle').value; x.prec = +$('xPrec').value; x.minify = $('xMin').checked; x.ids = $('xIds').checked;
  if (RM) x.seams = $('xSeams').checked;
  const i = +$('xInherit').value; x.inherit = i >= 0 ? M.palette[i] : null; saveLocal(); renderSize(); draw(); }
for (const id of ['xCrop', 'xSquare', 'xPad', 'xTitle', 'xPrec', 'xMin', 'xIds', 'xInherit', 'xSeams']) $(id).addEventListener('input', exportChanged);

// ---- image export (src/raster.js): PNG, WebP or JPG, drawn from the SVG at the target size
// formats this browser can write from a canvas (Safari, for one, cannot write WebP)
const canWrite = (() => { const out = {}; for (const [f, mime] of Object.entries(RASTER_MIME)) { try { const c = document.createElement('canvas'); c.width = c.height = 1; out[f] = c.toDataURL(mime).startsWith(`data:${mime}`); } catch (e) { out[f] = false; } } return out; })();
const RX = () => X().raster;
// the box, the artwork's place in it and the frame, for the settings as they are
function rasterPlan() { const fr = frame(), R = RX(), [W, H] = rasterBox(R, fr[2], fr[3], fr[2], fr[3]); return { R, fr, W, H, at: placeArt(W, H, fr[2], fr[3], R.margin) }; }
function renderRaster() {
  if (!M) return; let R = RX(); if (!canWrite[R.format]) { R.format = 'png'; }
  const { W, H, at } = rasterPlan(), jpg = R.format === 'jpg';
  for (const b of $('iFormat').querySelectorAll('button')) { const f = b.dataset.f, on = R.format === f; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !canWrite[f]; }
  const no = Object.keys(canWrite).filter(f => !canWrite[f]).map(f => f === 'jpg' ? 'JPG' : f === 'webp' ? 'WebP' : 'PNG');
  $('iNote').textContent = no.length ? `This browser cannot write ${no.join(' or ')}.` : '';
  if (document.activeElement !== $('iW')) $('iW').value = W;
  if (document.activeElement !== $('iH')) $('iH').value = H;
  $('iMatch').checked = R.match;
  if (document.activeElement !== $('iMargin')) $('iMargin').value = R.margin;
  $('iBgMode').hidden = jpg; $('iBgMode').value = R.solid ? 'solid' : 'clear';
  $('iBg').hidden = !jpg && !R.solid; $('iBg').value = R.bg;
  $('iQualL').hidden = $('iQualW').hidden = R.format === 'png';
  if (document.activeElement !== $('iQual')) $('iQual').value = R.quality;
  $('iOut').textContent = `${W} × ${H} px` + (Math.round(at.w) !== W || Math.round(at.h) !== H ? `, artwork ${Math.round(at.w)} × ${Math.round(at.h)}` : '');
}
function rasterChanged(e) {
  if (!M) return; const R = RX(), fr = frame(), [W0, H0] = rasterBox(R, fr[2], fr[3], fr[2], fr[3]), id = e && e.target.id;
  const px = v => Number.isFinite(+v) && v !== '' ? Math.min(Math.max(Math.round(+v), RASTER_MIN), RASTER_MAX) : null;
  if (id === 'iW') { const v = px($('iW').value); if (v == null) return; R.w = v; if (!R.match) R.h = H0; }
  else if (id === 'iH') { const v = px($('iH').value); if (v == null) return; if (R.match) R.w = matchWidth(v, fr[2], fr[3]); else { R.h = v; R.w = W0; } }
  else if (id === 'iMatch') { R.match = $('iMatch').checked; R.w = W0; R.h = R.match ? null : H0; }
  else if (id === 'iMargin') R.margin = Math.min(Math.max(+$('iMargin').value || 0, 0), MARGIN_MAX);
  else if (id === 'iBgMode') R.solid = $('iBgMode').value === 'solid';
  else if (id === 'iBg') R.bg = $('iBg').value;
  else if (id === 'iQual') R.quality = Math.min(Math.max(Math.round(+$('iQual').value) || 90, 1), 100);
  X().raster = readRaster(R); saveLocal(); renderRaster();
}
for (const id of ['iW', 'iH', 'iMatch', 'iMargin', 'iBgMode', 'iBg', 'iQual']) $(id).addEventListener('input', rasterChanged);
for (const id of ['iW', 'iH', 'iMargin', 'iQual']) $(id).addEventListener('change', () => renderRaster());   // typed values settle on leaving the field
$('iFormat').addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (!b || b.disabled || !M) return; RX().format = b.dataset.f; saveLocal(); renderRaster(); });
async function copyText(text, btn) { const old = btn.textContent; try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch (e) { btn.textContent = 'Copy blocked'; } setTimeout(() => { btn.textContent = old; }, 1400); }
$('cpSvg').onclick = e => { const b = e.currentTarget; if (ready) afterFit(() => copyText(svgOut(), b)); };
// downloads: through the host's downloads capability when there is one, otherwise a download link
let dl = null;
if (window.claude && window.claude.use) window.claude.use('downloads').then(x => { dl = x; }).catch(() => {});
async function save(filename, data, type) {
  if (dl) { try { await dl.save({ filename, data }); return; } catch (e) {} }
  const a = document.createElement('a'); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
$('dlSvg').onclick = () => { if (ready) afterFit(() => save(`${M.stem} ${$('tPts').textContent}pts.svg`, svgOut(), 'image/svg+xml')); };
// the image: the SVG (as written at 2 decimals, the inherited color as its own color) with its viewBox widened to
// the output box, drawn at its own size, so the vector is rendered at the target size, not a bitmap scaled
function imageOf() {
  const { R, fr, W, H, at } = rasterPlan(), x = X();
  const Xi = { ...x, prec: 2, minify: false, ids: false, title: '', inherit: null };
  const svg = rasterSvg(RM ? svgRegions({ ...M, X: Xi }) : svgText({ ...svgState(), X: Xi }), fr, W, H, at);
  const mime = RASTER_MIME[R.format], solid = R.format === 'jpg' || R.solid;
  return new Promise((resolve, reject) => {
    const im = new Image(), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    im.onload = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
      if (solid) { g.fillStyle = R.bg; g.fillRect(0, 0, W, H); }
      g.drawImage(im, 0, 0, W, H); URL.revokeObjectURL(url);
      c.toBlob(b => b && b.type === mime ? resolve({ blob: b, W, H, ext: R.format }) : reject(new Error(`this browser cannot write ${R.format.toUpperCase()}`)), mime, R.format === 'png' ? undefined : R.quality / 100); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('could not draw the SVG')); };
    im.src = url;
  });
}
$('dlImg').onclick = () => { if (!ready) return;
  afterFit(async () => { try { const r = await imageOf(); save(`${M.stem} ${r.W}x${r.H}.${r.ext}`, r.blob, r.blob.type); } catch (e) { $('iNote').textContent = `Could not make the image: ${e.message}`; } }); };
window.__image = async () => { const r = await imageOf(); return { size: r.blob.size, type: r.blob.type, W: r.W, H: r.H }; };   // (for tests)
window.__raster = () => M ? (({ R, W, H, at }) => ({ ...R, W, H, at }))(rasterPlan()) : null;   // (for tests)
window.__canWrite = () => ({ ...canWrite });

// ---- the working file
const workFileOf = () => RM ? { format: WORK_FORMAT, version: WORK_VERSION, ...regionSettings(M), imageFile: { name: img.name, type: img.type, data: toBase64(img.bytes) } }
  : workingFile(M, { name: img.name, type: img.type, base64: toBase64(img.bytes) });
$('svWork').onclick = () => { if (!ready) return; afterFit(() => save(`${M.stem} ${APP_NAME}.json`, JSON.stringify(workFileOf(), null, 1), 'application/json')); };
$('openWork').onclick = () => $('workFile').click();
$('pickWork').onclick = () => $('workFile').click();
$('workFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; openWork(new Uint8Array(await f.arrayBuffer()), f.name); };
// choices without an image, applied to the image that is open. Returns a note for the person, or ''.
function loadChoices(o) {
  if (!o || typeof o !== 'object') throw new Error('not a working file');
  if ((RM ? o.model === 'regions' : o.model !== 'regions') && !sameDetect(readDetect(o.detect), M.detect)) {   // other detection settings: trace again with them, then apply
    if (!RM && o.shapes == null) throw new Error('not a working file');
    want = readDetect(o.detect); renderDetect(); retrace({ ...want }, o); return 'Tracing again with the detection settings in the file.';
  }
  if (RM) {
    const note = applyRegionSettings(M, o); shapes = M.objects; for (const q of shapes) dense(q);
    targets = new Set([ALL]); sel = null; selLine = null; recompute(); saveLocal(); syncExport(); renderPalette(); renderAll(); draw(); return note;
  }
  if (o.model === 'regions') throw new Error('that file is for an image with several colors');
  if (o.shapes != null && o.shapes !== shapes.length) throw new Error(`that file is for an image with ${o.shapes} shapes; this one has ${shapes.length}`);
  applySettings(M, o, true); for (const q of shapes) if (q.built && !q.scanned) { q.scanBest(); q.place(); }
  saveLocal(); syncExport(); renderPalette(); renderAll(); draw(); lowerStart(); return '';
}

// ---- choosing and dropping files
$('pickImage').onclick = () => $('imageFile').click();
$('openImage').onclick = () => $('imageFile').click();
$('imageFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); };
// (only files: a panel's tab dragged over the artwork is dockview's, to dock the panel)
const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
stage.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); stage.classList.toggle('over', !!M); $('drop').classList.add('over'); });
stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) { stage.classList.remove('over'); $('drop').classList.remove('over'); } });
stage.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); stage.classList.remove('over'); $('drop').classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// ---- the guide: its own page. The single-file builds carry it inside (window.__GUIDE) and open it from a Blob;
// if a new tab cannot be opened, it shows over the page instead.
let guideURL = null;
function guideOverlay() {
  const fr = $('guideFrame');
  if (window.__GUIDE) { if (!fr.srcdoc) fr.srcdoc = window.__GUIDE; } else if (!fr.src) fr.src = 'guide.html';
  const d = $('guideBox'); if (d.showModal) d.showModal(); else d.setAttribute('open', ''); $('guideClose').focus();
}
$('guideBtn').addEventListener('click', e => {
  e.preventDefault();
  let url = 'guide.html';
  if (window.__GUIDE && (window.__SINGLE || location.protocol === 'blob:')) { if (!guideURL) guideURL = URL.createObjectURL(new Blob([window.__GUIDE], { type: 'text/html' })); url = guideURL; }
  let w = null; try { w = window.__noPopups ? null : window.open(url, '_blank'); } catch (x) { w = null; }
  if (!w) guideOverlay(); else { try { w.opener = null; } catch (x) {} }
});
$('guideClose').onclick = () => $('guideBox').close();
$('guideBox').addEventListener('click', e => { if (e.target === $('guideBox')) $('guideBox').close(); });

// ---- keys
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]') && !layerDnd.dragging) { const sh = frontSheet(); if (sh) { e.preventDefault(); if (sh.id === 'listSheet') openList(false); else closeSheet(sh.id); return; } }
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || !ready || document.querySelector('dialog[open]')) return;
  if (e.target.closest && e.target.closest('.handle, .dv-tab, .dv-sash, .dv-tabs-and-actions-container')) return;
  if (e.key === 'ArrowRight') { stepSel(1); return; } if (e.key === 'ArrowLeft') { stepSel(-1); return; }
  if (e.key === 'Escape') { selectOnly(ALL); return; }
  const f = target();
  if (f && (e.key === '+' || e.key === '=')) setK(f.k + 1);
  if (f && e.key === '-') setK(f.k - 1);
});
try { $('liveChk').checked = localStorage.getItem('vector-tracer:live') !== '0'; } catch (e) {}
$('liveChk').onchange = () => { try { localStorage.setItem('vector-tracer:live', $('liveChk').checked ? '1' : '0'); } catch (e) {} if (fitting) draw(); };

// ---- hooks for tests
window.__outlinePoint = () => { if (!sel) return null; if (RM) { const f = (selLine || objLines(sel)[0]).f, k = Math.floor(f.n / 2); return [f.x[k] * view.s + view.x, f.y[k] * view.s + view.y]; } return [sel.x[0] * view.s + view.x, sel.y[0] * view.s + view.y]; };   // a point on the selected outline, screen px
window.__marks = () => RM ? (sel && !sel.hidden ? cornerList(sel).map(c => [c[0] * view.s + view.x, c[1] * view.s + view.y]) : []) : cornerMarks(sel) ? sel.junc.map(j => [j.x / 100 * view.s + view.x, j.y / 100 * view.s + view.y]) : [];   // screen positions of the corner marks
window.__lines = () => RM && sel && !sel.hidden ? objLines(sel).map(st => { const f = st.f, k = Math.floor(f.n / 2); return { key: st.key, at: [f.x[k] * view.s + view.x, f.y[k] * view.s + view.y], k: f.k, rec: f.rec, kmin: f.kmin, lowered: !!f.lowered, picked: st === selLine, shared: shapes.filter(o => !o.hidden && objLines(o).includes(st)).length }; }) : [];
window.__objs = () => shapes.map((o, i) => ({ i, name: nameOf(o), kind: RM ? o.kind : 'shape', r: o.r, hidden: !!o.hidden, lines: RM ? (o.hidden ? 0 : objLines(o).length) : 1, z: o.z, fill: o.fill ? o.fill.hex : null, corners: RM ? (o.hidden ? 0 : cornerList(o).length) : o.junc.length, sharp: RM ? (o.hidden ? [] : cornerList(o).map(c => c[2])) : o.cst.slice(), pts: RM ? (o.hidden ? 0 : objPoints(o)) : o.npts(), k: RM ? null : o.k, rec: RM ? null : o.rec, kmin: RM ? null : o.kmin, lowered: RM ? null : !!o.lowered }));
window.__layers = () => M ? layers().map(nameOf) : [];   // top layer first
window.__rows = () => M ? rowOrder().map(([o, lv]) => ({ name: nameOf(o), level: lv, cut: isCut(o), handle: lv === 0, inside: innerOf(o) ? nameOf(innerOf(o)) : null })) : [];   // the selector's rows, as listed
window.__detect = () => M ? { want: { ...want }, applied: { ...M.detect }, noise: M.noise, speck: speckDefault(), tracing: !!tracing } : null;
window.__choices = () => M ? JSON.parse(JSON.stringify(choices())) : null;   // the choices as the working file keeps them
window.__settled = () => !!M && !detectTimer && !tracing && ready && !fitting;   // no detection change waiting or under way, nothing fitting
window.__targets = () => [...targets].map(t => t === ALL ? 'all' : t === BG ? 'bg' : nameOf(t));
window.__view = () => ({ ...view });
window.__targetBox = () => M ? boxOf(targetObjs()) : null;   // the box around the selection, source px (what Zoom to shape shows)
window.__art = () => M ? boxOf(shapes.filter(q => !q.hidden)) || [0, 0, M.D.w, M.D.h] : null;   // what Fit shows: the box around every shape shown, source px
window.__regionAt = (sx, sy) => RM ? regionAt((sx - view.x) / view.s, (sy - view.y) / view.s) : -1;
window.__regionPoint = r => { if (!RM) return null; const o = shapes.find(q => q.kind === 'region' && q.r === r); if (!o) return null;   // a screen point inside a region
  const [x0, y0, x1, y1] = o.bbox; let best = null;
  for (let y = y0; y <= y1; y += 0.5) for (let x = x0; x <= x1; x += 0.5) if (regionAt(x, y) === r) { let ok = true; for (const [dx, dy] of [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]]) if (regionAt(x + dx, y + dy) !== r) ok = false; if (ok) { best = [x, y]; break; } }
  return best ? [best[0] * view.s + view.x, best[1] * view.s + view.y] : null; };

// ================= start =================
let viewed = false;
// the artwork follows the layout: the canvas is sized to its frame (sharp at any size) and the view keeps its centre
let stageW = 0, stageH = 0;
const ro = new ResizeObserver(() => {
  const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;   // parked while dockview moves it
  if (stageW && viewed) { view.x += (w - stageW) / 2; view.y += (h - stageH) / 2; }
  stageW = w; stageH = h;
  resize(); if (M && !viewed) { viewed = true; fitView(); } draw();
}); ro.observe(stage);
renderShow();
// a build made with an image inside opens straight into it (see build.mjs --image)
const pre = window.__PRELOAD;
if (pre && (pre.data || pre.work)) {
  const w = pre.work ? readWorkingFile(pre.work) : null;
  if (w && w.image) openImage(w.image, w.choices);
  else openImage({ name: pre.name, type: pre.type || '', bytes: fromBase64(pre.data) }, w ? w.choices : null);
}
