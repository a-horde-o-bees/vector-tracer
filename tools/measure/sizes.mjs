// Whether a drawing traces the same at every size (not part of `node --test` on its own; test/sizes.test.mjs holds
// some of its figures). Each source drawing (test/images/<name>.source.svg) is drawn exactly (render.mjs) at several
// sizes, one of them also moved by part of a pixel and one mirrored, and each picture is traced and scored against
// the source as truth.mjs does. The corners and junctions of the source are then followed from size to size:
//   found      - the fit has a corner there
//   missed     - it can be seen in the picture at that size, and the fit has no corner there
//   not seen   - the picture at that size does not show it (two junctions run together, an edge too short)
// A tracer whose rules belong to the drawing and not to the pixel grid finds a feature at every size from the
// smallest that shows it. What counts against it:
//   lost       - found at one size and missed at a larger one
//   moved      - found or missed differently when the same picture is moved by part of a pixel
//   mirrored   - found or missed differently when the picture is mirrored
// and, at any size, the findings truth.mjs counts (a corner on a smooth edge, an edge off or missed, an edge bent at
// a junction). The number of joints in the fit is given too: the drawing has one number of them, whatever its size.
//   node tools/measure/sizes.mjs owl            the table for one drawing
//   node tools/measure/sizes.mjs --all          one row for every drawing
//   --sizes 0.5,1,2   the sizes to draw, as multiples of the size of the image in test/images
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import os from 'node:os';
import { draw } from './render.mjs';
import { metaOf, truthOf, fitOf, score, bestFitSVG, sources, cornerFound, junctionFound, LIMITS } from './truth.mjs';

export const SIZES = [0.5, 0.75, 1, 1.5, 2, 3];
export const SHIFT = [0.3, 0.7];

// The views of a drawing: each size, then the middle size moved and mirrored.
export function views(sizes = SIZES) {
  const mid = sizes.includes(1) ? 1 : sizes[sizes.length >> 1];
  return [...sizes.map(s => ({ label: `${s}x`, s, shift: [0, 0] })), { label: `${mid}x moved`, s: mid, shift: SHIFT, of: mid }, { label: `${mid}x mirrored`, s: mid, shift: [0, 0], mirror: true, of: mid }];
}

async function placing(name, s, shift) {
  const m = metaOf(name);
  if (!m.size) { const { loadImage } = await import('../../test/helpers.mjs'), png = await loadImage(name); m.size = [png.width, png.height]; }
  return { ...m, size: m.size.map(v => Math.ceil(v * s)), map: { deg: m.map.deg, scale: m.map.scale * s, ox: m.map.ox * s + shift[0], oy: m.map.oy * s + shift[1] } };
}

function mirrorImage({ width: W, height: H, rgba }) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let j = 0; j < 4; j++) out[4 * (y * W + x) + j] = rgba[4 * (y * W + W - 1 - x) + j];
  return { width: W, height: H, rgba: out };
}
// A fit of the mirrored picture, turned back.
function mirrorFit(F, W) {
  for (const s of F.samples) { s.x = W - s.x; if (s.d) s.d = [-s.d[0], s.d[1]]; }
  for (const j of F.joints) { j.x = W - j.x; j.back = [-j.back[0], j.back[1]]; j.out = [-j.out[0], j.out[1]]; }
  return F;
}

// One view traced and scored. Places are given in the units of the image in test/images (`at`), whatever the size.
export async function view(name, v, options = {}) {
  const meta = await placing(name, v.s, v.shift), img = draw(name, meta), t0 = Date.now();
  const fit = await bestFitSVG(name, options, v.mirror ? mirrorImage(img) : img), ms = Date.now() - t0;
  let F = fitOf(fit.svg); if (v.mirror) F = mirrorFit(F, img.width);
  const T = truthOf(name, { meta }), S = score(T, F, fit);
  const at = p => ({ x: +((p.x - v.shift[0]) / v.s).toFixed(1), y: +((p.y - v.shift[1]) / v.s).toFixed(1) });
  const border = p => p.x < 0.5 || p.y < 0.5 || p.x > img.width - 0.5 || p.y > img.height - 0.5;
  const atJunction = c => T.junctions.some(J => Math.hypot(J.x - c.x, J.y - c.y) < J.reach);
  const features = [
    ...T.junctions.map(J => ({ kind: 'junction', ...at(J), reach: J.reach / v.s, found: junctionFound(F, J) })),
    ...T.corners.filter(c => !border(c) && !atJunction(c)).map(c => ({ kind: 'corner', ...at(c), reach: LIMITS.near / v.s, found: cornerFound(F, c), turn: Math.round(c.turn) })),
  ];
  const list = k => S[k].map(f => ({ ...at(f), v: f.v, name: f.name }));
  return {
    label: v.label, s: v.s, of: v.of ?? null, width: img.width, height: img.height, ms, joints: F.joints.length, mean: S.edge.mean, max: S.edge.max, features,
    off: list('off'), missed: list('missed'), kink: list('kink'), through: list('through'),
    findings: S.off.length + S.missed.length + S.kink.length + S.corner.length + S.junction.length + S.through.length,
  };
}

// Every view of a drawing, and its features followed through them. The features are those of the largest size (it
// shows the most); in each view a feature is 'found', 'missed', or 'unseen' when that picture has none there.
export async function sizesOf(name, sizes = SIZES, options = {}) {
  const V = []; for (const v of views(sizes)) V.push(await view(name, v, options));
  const plain = V.filter(v => v.of === null), ref = plain[plain.length - 1];
  const features = ref.features.map(f => ({ kind: f.kind, x: f.x, y: f.y, turn: f.turn, state: [] }));
  for (const v of V) for (const f of features) {
    let best = null, bd = Infinity;
    for (const g of v.features) { const d = Math.hypot(g.x - f.x, g.y - f.y); if (d < Math.max(g.reach, LIMITS.near / v.s) && d < bd) { bd = d; best = g; } }
    f.state.push(best ? (best.found ? 'found' : 'missed') : 'unseen');
  }
  const np = plain.length, base = V.findIndex(v => v.s === V[np].of && v.of === null);
  for (const f of features) {
    const first = f.state.slice(0, np).indexOf('found');
    f.lost = first >= 0 && f.state.slice(first, np).includes('missed');
    f.never = !f.state.slice(0, np).includes('found');
    f.from = f.lost || f.never ? null : plain[first].s;
    f.moved = f.state[np] !== f.state[base]; f.mirrored = f.state[np + 1] !== f.state[base];
  }
  const count = k => features.filter(f => f[k]).length;
  return { name, views: V, features, total: { features: features.length, lost: count('lost'), never: count('never'), moved: count('moved'), mirrored: count('mirrored'), late: features.filter(f => f.from !== null && f.from > plain[0].s).length } };
}

const MARK = { found: '●', missed: '○', unseen: '·' };
export function report(R) {
  const V = R.views, L = [], pad = (s, n) => String(s).padStart(n), w = 14;
  L.push(`${R.name}: ${R.total.features} corners and junctions in the source`);
  L.push('view'.padEnd(w) + ['pixels', 'joints', 'mean', 'max', 'off', 'missed', 'kink', 'through', 'seconds'].map(c => pad(c, 9)).join(''));
  for (const v of V) L.push(v.label.padEnd(w) + [`${v.width}`, v.joints, v.mean, v.max, v.off.length, v.missed.length, v.kink.length, v.through.length, (v.ms / 1000).toFixed(1)].map(c => pad(c, 9)).join(''));
  L.push('', `● found   ○ missed   · not seen at that size`, 'feature'.padEnd(30) + V.map(v => v.label.replace(/^\S+ /, '')).map(c => pad(c, 9)).join(''));
  const order = f => (f.lost ? 0 : f.never ? 1 : f.moved || f.mirrored ? 2 : f.from > V[0].s ? 3 : 4);
  for (const f of [...R.features].sort((a, b) => order(a) - order(b))) {
    const note = [f.lost && 'lost', f.never && 'never found', f.moved && 'moved', f.mirrored && 'mirrored'].filter(Boolean).join(', ');
    L.push(`${f.kind} (${f.x}, ${f.y})${f.turn ? ` ${f.turn}°` : ''}`.padEnd(30) + f.state.map(s => pad(MARK[s], 9)).join('') + (note ? `   ${note}` : ''));
  }
  for (const k of ['kink', 'through', 'off', 'missed']) for (const v of V) for (const f of v[k]) L.push(`${k} at ${v.label}: (${f.x}, ${f.y}) ${f.name}  ${f.v}`);
  const t = R.total;
  L.push('', `lost at a larger size ${t.lost}; never found ${t.never}; found only from a larger size ${t.late}; changed when moved ${t.moved}; changed when mirrored ${t.mirrored}`);
  return L.join('\n');
}

// One drawing's row: its joints at each size, the findings at each, and the features counted.
export function rowOf(R) {
  const plain = R.views.filter(v => v.of === null);
  return { name: R.name, joints: plain.map(v => v.joints), findings: R.views.map(v => v.findings), ...R.total };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const name = process.argv[2] || 'owl', sizes = arg('--sizes') ? arg('--sizes').split(',').map(Number) : SIZES;
  if (process.send) { process.send(await sizesOf(name, sizes)); process.exit(0); }
  if (name !== '--all') { console.log(report(await sizesOf(name, sizes))); process.exit(0); }
  // Every drawing, a few at a time, each in its own process.
  const names = sources(), out = {}, self = fileURLToPath(import.meta.url);
  await new Promise(done => {
    let next = 0, running = 0;
    const go = () => {
      if (next >= names.length) { if (!running) done(); return; }
      const n = names[next++], c = fork(self, [n, '--sizes', sizes.join(',')]); running++;
      c.on('message', R => { out[n] = R; }); c.on('exit', () => { running--; go(); });
    };
    for (let i = 0; i < Math.max(1, Math.min(os.availableParallelism() - 1, 4)); i++) go();
  });
  const V = views(sizes).map(v => v.label), pad = (s, n) => String(s).padStart(n);
  console.log('joints in the fit at each size, and what counts against the fit');
  console.log('name'.padEnd(10) + sizes.map(s => pad(`${s}x`, 6)).join('') + ['features', 'lost', 'never', 'late', 'moved', 'mirrored'].map(c => pad(c, 10)).join(''));
  for (const n of names) { const r = rowOf(out[n]); console.log(n.padEnd(10) + r.joints.map(j => pad(j, 6)).join('') + [r.features, r.lost, r.never, r.late, r.moved, r.mirrored].map(c => pad(c, 10)).join('')); }
  console.log('\nfindings at each view (corners and junctions missed, corners on smooth edges, edges off, missed or bent)');
  console.log('name'.padEnd(10) + V.map(c => pad(c.replace('mirrored', 'mirror'), 11)).join(''));
  for (const n of names) console.log(n.padEnd(10) + rowOf(out[n]).findings.map(c => pad(c, 11)).join(''));
  if (arg('--json')) (await import('node:fs')).writeFileSync(arg('--json'), JSON.stringify(out));
}
