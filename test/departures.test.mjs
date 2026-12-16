// Edges that leave a meeting point close together (src/trace/shallow.js): the strip of color between them is too thin
// for the color map, which closes it off early and draws one line. The strip's two edges are read from the pixels and
// carried on to where it closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from './helpers.mjs';
import { runSync } from '../src/trace/trace.js';
import { traceRegions } from '../src/regionmodel.js';

const traced = async name => { const png = await loadImage(name); return runSync(traceRegions(png.rgba, png.width, png.height)); };
// the meeting point nearest a place (image px): how far off it is, and how many line ends it has
const meeting = (R, p) => { let best = null; R.vertices.forEach((v, i) => { const d = Math.hypot(v[0] + R.crop.x - p[0], v[1] + R.crop.y - p[1]); if (!best || d < best.d) best = { d, i }; });
  return { d: best.d, ends: R.edges.reduce((n, e) => n + (e.a === best.i) + (e.b === best.i), 0) }; };

test('sailboat: each sail touches the mast at its tip, and the sliver of background beside it runs all the way there', async () => {
  const R = await traced('sailboat');
  // the source's sails start at 20 2 and 18 5 (viewBox 36, drawn at 10 px a unit from 20, 20): on the mast's edges
  for (const p of [[220, 40], [200, 70]]) { const m = meeting(R, p);
    assert.ok(m.d <= 0.5, `the meeting point at ${p} is ${m.d.toFixed(2)} px off`);
    assert.equal(m.ends, 4, 'the mast\'s edge runs through and the sail\'s two edges end there'); }
  // no meeting point is left where the map closed the sliver off (2.8 px wide, 30 px short of the tip)
  for (const p of [[222, 72], [198, 103]]) assert.ok(meeting(R, p).d > 10, `a meeting point is left near ${p}`);
});

test('umbrella: the band under the pole runs on as a sliver to where it closes, between a line the map had and one it did not', async () => {
  const R = await traced('umbrella');
  // the three arcs of the canopy touch at 19.5 4, under the middle of the pole: the lighter band closes there from both sides
  for (const p of [[213.6, 60], [216.4, 60]]) { const m = meeting(R, p); assert.ok(m.d <= 0.75, `no meeting point within 0.75 px of ${p}: ${m.d.toFixed(2)}`); assert.equal(m.ends, 3); }
  // where the map closed it off (3 px wide, 11 px short)
  for (const p of [[228.3, 63.5], [201.7, 63.5]]) assert.ok(meeting(R, p).d > 3, `a meeting point is left near ${p}`);
});

test('owl: the ear tufts\' edges meet at their tips', async () => {
  const R = await traced('owl');
  // the tufts' tips at 7.722 .75 and 28.278 .75
  for (const p of [[97.22, 27.5], [302.78, 27.5]]) { const m = meeting(R, p); assert.ok(m.d <= 1, `the meeting point at ${p} is ${m.d.toFixed(2)} px off`); }
});
