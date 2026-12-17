# Notes for the next engineer

Vector Tracer used to be a Python tracer that wrote one explorer page per image, with the fitter in the
page. It is now all JavaScript: the page opens any image, traces it, fits it and exports it in the
browser. The Python package lives on in `reference/` only as the oracle the tests compare against.

The tracer was ported so that it produces the same data the Python tracer gave the old page, number for number.
The fitter (`src/fit.js`) was moved out of the old page verbatim, and its piece fit, candidates, corners and
refinement still are. Deliberate changes since, all asked for by the owner: the regions model (several
colors; it extends the fitter with `src/fitopen.js` and did not change any closed-outline result, tagged
`regions-done`); the best-fit rule (below), which changed best-fit counts and so the recorded SVGs; and corners at
bends (below), which changed the corners found and so the recorded SVGs again (branch `ui-tabs`, with the tabbed
page, counts below best fit worked out ahead, pinch zoom and the guide page).
The rule that governs now: **results are deterministic and recorded** (`test/fixtures/*.baseline.svg`, re-made with
`node tools/make_svg_fixtures.mjs` only after a deliberate change), and every piece of a best fit is within its
tolerance.

## Data flow

```
image file bytes
  -> src/png.js decodePNG (PNG, exact) | canvas (other formats)        RGBA pixels
  -> src/regionmodel.js traceImage() (a generator: yields so the page stays responsive)
       analyseSteps (regions.js): palette, labels, color regions
       one flat ink on transparency -> src/trace/trace.js trace(): ink, exactly as before   -> { kind: 'ink', D }
       several colors -> traceRegions(): planar.js partition + planarMap, meeting points
                         merged, region loops, palette, noise floor                     -> { kind: 'regions', R }
ink:     src/model.js createModel(D) -> one fit.js Shape per outline -> fitting -> svg.js svgText()
regions: src/regionmodel.js createRegionModel(R) -> compute(M): shown lines, anchors, through lines, one fitter
         per line (fitopen.js OpenShape, or fit.js Shape for a closed loop) -> fitting -> svgRegions(M)
fitting: Shape.buildGen() in slices, scanBest(), place()   (app.js fitShapes; cli.mjs: fitShape)
```

Page data `D` (ink): `w, h` (cropped canvas, source px), `palette` ('#rrggbb'), `background` (palette index or
-1), `step` (0.5), `noise` (noise floor, px), `shapes[]`: `p` (samples, px x100, x,y interleaved),
`c` (corner sample indices), `cand` (candidate indices), `parent`, `fill`, `hidden` ('small' or ''),
`z`, `ell` (circle/ellipse or null), `lines` ([start, end, dx, dy]), `j` (corners as crossings, fields as
in `reference/vector_tracer/explore.py _junction`). The JS trace adds `crop`, `rgba` and `ink` for drawing.
`trace()` still has the old stacked path for several colors (`loadRegions`); the page no longer uses it, but
the tests (fixtures from the Python reference) and `cli.mjs --stacked` do.

## Module map

| file | what |
|---|---|
| `src/png.js` | PNG to RGBA as Pillow's `convert('RGBA')` (no gamma/ICC, no premultiplication; tRNS; 16-bit keeps the high byte). Inflate is passed in: `DecompressionStream` in the browser, `zlib` in Node |
| `src/num.js` | numpy/Python arithmetic where it matters: `rint` (half to even), `npRound` (numpy `round`), `pyRound` (Python `round(x, n)`, exact via BigInt), glibc's `hypot` (ported, bit-exact), a correctly rounded cube, numpy's pairwise `sum`, `linspace`, `median` |
| `src/trace/resize.js` | `cv2.resize(..., INTER_CUBIC)` by an integer factor: 8-bit fixed point; float32 |
| `src/trace/gaussian.js` | `cv2.GaussianBlur(src, (0,0), sigma)`: 8-bit bit-exact fixed point; float32 |
| `src/trace/morph.js` | 3x3/7x7 rectangle min/max, 5x5 ellipse open/close on 0/1 masks |
| `src/trace/contours.js` | `findContours` (Suzuki-Abe, `CHAIN_APPROX_NONE`; list, external, ccomp) and `contourArea` |
| `src/trace/components.js` | `connectedComponentsWithStats`, OpenCV's label order |
| `src/trace/ellipse.js` | `fitEllipse` (float32 points) |
| `src/trace/fill.js` | `fillPoly` (LINE_8, integer vertices), `pointPolygonTest` |
| `src/trace/regions.js` | port of `regions.py`: palette, labels, components, stacking, layer coverage |
| `src/trace/trace.js` | port of `core.load` and everything under it; returns the page data |
| `src/trace/planar.js` | port of `planar.py` (regions with shared edges and vertices); `partitionSteps` is the same as a generator |
| `src/prep.js` | outline prep: `resample`, `smooth`, `round2`, `corners`, `lines`, `ellipse`, `candidates`, `junctions`, `shapeNoise`, `noiseFloor`, `prepare`; for open lines `resampleOpen`, `smoothOpen`, `cornersOpen`, `linesOpen`, `candidatesOpen`, `endDirection`, `prepareOpen`, and `junctions(..., open)` |
| `src/fit.js` | the fitter (`class Shape`): piece fit and refinement from the old page; the best-fit rule, the table, kept pieces (`memo`), `deepenGen` |
| `src/fitworker.js`, `fitworker-entry.js` | fitting in a Web Worker: `runJob` (also used by the tests), the worker's message loop |
| `src/fitopen.js` | `OpenShape`: the fitter for a line with two fixed ends (no wrap-around, given end directions) |
| `src/regionmodel.js` | the regions model: `traceImage`, `traceRegions`, `compute`, joining, `svgRegions`, settings v3 |
| `src/svg.js` | SVG text, export frame, paint order (from the old page) |
| `src/model.js` | page state without the DOM: shapes, palette, choices (`settings` / `applySettings`), restacking, working files, base64, pixel hash |
| `src/app.js`, `app.css`, `index.html` | the page (see "The page" below) |
| `src/ui/dock.js` | the frames: the artwork and the Source, Shapes, Export panels with dockview-core (see "Libraries") |
| `src/ui/layerdrag.js`, `src/ui/drag.js` | dragging layers in the target selector with @dnd-kit/dom; the sensors (as mind-meld's `lib/drag.ts`) |
| `src/guide.html` | the guide: a page of its own, written next to each build and carried inside it |
| `build.mjs` | single-file build with esbuild (`bundle()`, `dockviewCss()`, used by the build test) |
| `cli.mjs` | command line |

What changed in the fitter when it moved (the diff is printed in the commit that added `src/fit.js`):
the noise floor is `this.noise` (passed to the constructor) instead of the page constant `NOISE`; paths
are made through `Shape.path` (the page sets it to `d => new Path2D(d)`); the traced outline's `dense`
path and the area-match measurement moved to the page (`app.js`). Later: the best-fit rule and the table (see
"The best-fit rule" below), kept pieces (`memo`), and `open` outlines through `OpenShape`.

## The best-fit rule

Before: every count was solved from very low up, over a table of pieces missing by up to 40x the noise floor,
and best fit was the fewest points whose least-error outline missed by under 2.5x noise, or came within 15% of
the lowest miss reached. The chart and slider that needed every count are gone, so now (`Shape.buildGen`, `solve`):

- **Best fit** is the fewest points for which no piece misses the outline by more than TOL = 2.5x the noise floor
  (`SETTLE`), never fewer than the structural points (one per corner drawn sharp, two per rounded corner, pins);
  among outlines with that count, the one with the least total error (the same dynamic programme). If no outline
  gets under TOL, TOL is raised by 15% (`ESCALATE`) until one does; `tolUsed` records it (on the cat and the bee no
  shape or line needed it).
- **The table** only holds pieces within the cutoff (TOL); others are stored as unusable. A row of the table stops
  after 3 pieces in a row that miss by more than 3x the cutoff (`Shape.LOOK`, `Shape.FAR`). Stopping at the cutoff
  itself was measured unsafe (`tools/measure/lookahead.mjs`: on the cat it missed 5857 of 107449 usable pieces
  and changed 11 best-fit counts); at 3x it misses 148 on the cat and changes no count (2 outlines differ
  slightly), 1 on the bee and changes nothing; 4x would miss 42 and change nothing at all, at 20% more time.
- **Refinement** (nudging points off the candidate grid) never takes a piece past the cutoff its count was solved at.
- **+ above best fit** comes from the same table (more layers of the programme), up to the old stop rule (error
  at 0.9x noise, or adding points stopped helping).
- **− below best fit** needs worse pieces. `lowerGen()` doubles the cutoff and rebuilds the table (reusing every
  kept piece), up to 40x noise (`PRUNE`), while the fewest points found so far still has an RMS error within
  `CEIL` = 5x the noise floor; it then keeps the counts from best fit down to the fewest within 5x noise (the old
  points slider's start, commit 99fb09e "slider floor at 5x noise"; that is the "noise ceiling" used here) and sets
  `floor`, so nothing lower is offered. The page runs it for every outline in the background right after best fit
  is shown (in the workers, op `'lower'`, or here in 15 ms slices), selected outline (or picked line) first, so −
  is instant once that pass has reached the outline; before that, − runs it for that outline on demand (`want`, as
  before). A refit (a corner switched) throws the lower counts away; the pass picks the outline up again when the
  refit is done. `deepenGen(k)` (one count, on demand) is still there for the worker op `'deepen'` and its test.
  `model.js settle` (the command line) lowers the same way, so an offset survives corner changes.
- **Kept pieces** (`memo`, key a x n + b -> [error, largest miss]) replace the earlier table reuse: a refit after a
  corner or pin change keeps every piece whose inputs did not change (`validMemo`), a wider table reuses the
  narrower one's pieces, and a worker's pieces are put in here.

Measured at the best-fit rule change, before corners at bends (Node, best fit per shape or line; `tools/measure/bestfit.mjs`):

| | cat before | cat after | bee before | bee after |
|---|---|---|---|---|
| points in the SVG | 414 | 403 | 291 | 276 |
| pieces over the tolerance | (rule allowed up to 15% over the lowest) | 0 | | 0 |
| fit time, Node, one core | 22.1 s | 9.3 s | 6.6 s | 4.1 s |
| rendered mismatch vs source (`tools/measure/accuracy.py`) | 3240 px, 533 wrong px, largest miss 0.90 px | 3294 px, 663, 0.90 px | 329 px, 9, 1.00 px | 338 px, 9, 1.00 px |

On the cat the owner's reference shapes (head = shape 2, eye = 7, an L = 18, the A = 21, inside of the A = 34) come
out identical, point for point. Changed: the frame (shape 1) keeps 13 points with its largest miss down from 0.43 to
0.40 px (it was over the tolerance of 0.40 before); shapes 5, 8, 9, 10, 15, 20, 29 lose 1 to 4 points each with
their largest miss now at the tolerance (about 0.40 px) instead of well under; shapes 6 and 13 gain one.

### What the counts below best fit cost (asked by the owner)

Measured on this 2-core machine (`tools/measure/timing.py`, headless Chrome; Node single core with
`/tmp`-style scripts calling `Shape.lower()`):

| | cat | bee |
|---|---|---|
| best fit shown after (fit, 2 workers / none) | 5.4 s / 8.9 s | 2.2 s / 3.4 s |
| background pass until every outline has its lower counts (2 workers / none) | 8.4 s / 10.9 s | 1.1 s / 1.9 s |
| the same work in Node, one core | 13.6 s (fit 8.9 s) | 2.3 s (fit 3.7 s) |
| counts made available below best fit, all outlines | 44 | 51 |
| 3 x − below best fit (after the pass; before this change: on demand) | 0.27 s (was 1.4 s) | 0.19 s (was 0.8 s) |

Best fit appears as fast as before (the pass starts after it); the page answers within 7 ms with workers and within
50 ms without while the pass runs. On the cat most of it is the frame (shape 1, 7273 samples): 11 s of the 13.6 s
in Node, its widest table (40x noise) to reach 10 points from 16. Stopping table rows earlier for these wider
tables (`Shape.FAR` 1.2 to 3) made no difference to the time, so it was left as is.

## Corners at bends

The owner saw corners missed where a straight run meets a curve, or two curves meet, with a rounding wider than
about 3 px (the frame's right foot, the eye's left tip, the bottoms of the body shapes, the tail meeting the body,
the ends of every C). Corners used to be found only by a turn of 50 degrees within ±1.5 px (`corners`) or as the bend
between two straight runs. `prep.js bends()` now finds them at several scales: at sample i and half-length s (3, 4,
6, 8, 11, 15 samples, so stretches of 3 to 15 px), the turn T of the tangent across [i - s, i + s] must be at least 35
degrees, and the turn across each side (2s samples beyond each end) at most 0.35 T, scaled down by 3.5 px / R once
the stretch's mean radius R is over 3.5 px; a stretch with R over 12 px is never a bend. Smaller scales are taken
first; a larger stretch that overlaps a bend already found is skipped (it would be two corners as one, such as the
two corners of a C's cap). The bend's position is where half its turn is done.

`junctions()` (with `PREP.bends`, on in use) takes each bend that is not near an old-style corner and not inside a
straight run: one inside the gap between two straight runs is that pair's corner (unless the gap is much longer than
the bend, a curve and then a corner); the others are spots of their own, with a straight run as a side when its end
is within reach. Then the existing side fits, crossing, radius and acceptance. The acceptance changed, with bends on:
a bend corner may take up to 0.6 of the outline to the next corner (instead of half of each side's fitted length:
the C's cap is mostly rounding), the rounding may fit within 2.5x noise instead of 1.75x (the eye's crescent tip), a
corner whose sides meet exactly at two runs' ends (gap 0) is kept (the synthetic rectangles' corners were lost), and
a rounding wider than 12 px is a curve, not a corner, however it was found (the rounded squares in the synthetic
images had 1 or 2 of their 4 corners found; now none, consistently). With `PREP.bends` off, the corners are exactly
the Python reference's, and `test/trace.test.mjs` checks that.

Results (corners per outline, before -> after; `tools/measure/bestfit.mjs` gives the totals):

- cat (shape numbers as on the page): 1 frame 1 -> 4 (both feet, inner and outer side); 2 head 0 -> 7; 3, 4 inner
  ears 1 -> 4, 0 -> 3; 5 left eye 1 -> 2 (now like 7, the right eye, 2); 6 right body 0 -> 6 (bottom left, bottom right
  where the flat bottom meets the tail's curve, the tail meeting the body, and three at the neck); 8 nose 1 -> 2;
  9, 11 whiskers 1 -> 2; 10 left body 1 -> 5 (both bottom corners); 15 K 9 -> 12; 20, 23, 29 the C's 1, 2, 1 -> 4 each;
  27 the second L 4 -> 6 (now like the other L's, 6); 33 the last E 11 -> 12 (now like the other E, 12). Unchanged:
  the L (18) 6, the A (21) 8, inside the A (34) 3, the O's, the N, I's, T's, V, the hyphen. Total 123 -> 167. Three
  existing corners moved slightly (12, 16, 17: radius 3.5-4.1 -> 4.5-5.2, the same place).
- Known asymmetry left: the head's right jaw (where the side meets the whisker bar) is not found, the left is; on the
  right a small notch sits in the rounding and the fitted radius comes out 0 with a poor fit.
- bee (regions, corners in the lines shown at start): 8 -> 19, mostly the square ends of the abdomen stripes (two
  corners each) and the head's lower corners; its eyes, oval with soft ends, now have none (one had one, of radius 13).
- synthetic: `three` 2 -> 4 (the square's four corners), `stripe` 1 -> 4 (the bar's four corners), `shapes` and
  `hole` 2 -> 0 and 1 -> 0 (rounded squares of radius 14 and 22: curves), `split` 0 -> 0.
- best fit: cat 403 -> 427 points, largest miss 0.402 -> 0.404 px (tolerance 0.404); bee (regions) 276 -> 287,
  largest miss 0.365 -> 0.367 px. More points because a rounded corner costs two points.

**Corners lost to a failed pair** (asked by the owner: the bee's left antenna had no corner where its left edge meets
the head). `junctions()` first pairs neighbouring straight runs and takes the one corner (or bend) in the gap between
them as their corner, with the runs' lines as its sides. When those lines do not cross at it (on the bee, the antenna's
edge paired with a 7 px flat of the head's top arc 40 px away), the pair is dropped, and the corner was dropped with
it: it had been marked used, so it never got its own try. Now (with bends on) a failed pair hands each corner and bend
in its gap on as a spot of its own (`corSpot`, `bendSpot`), tried after the others. With bends off nothing changes (the
Python reference loses them too, and the tests hold that). Found only additions, all real corners: cat 167 -> 168 (the
inner tip of an ear's counter), the bee's stacked shapes +16 at meeting points of colors, the bee's dark ink +2; the
bee's best fit 525 -> 522 points, the cat's 427 unchanged. The antenna's middle bend is a different matter: in the
original drawing (`ahordeobees.com` repository, `brand/bee.svg`; `bee.png` is it turned 30 degrees and scaled 1.176) the
antenna is a 5.5-wide stroke bent round an arc of radius 8, so the outside of the bend is a rounding of 10.75 x 1.176 =
12.6 px, just over the 12 px limit: a curve unless the largest corner rounding is raised (it is found at 15 px and over;
the traced rounding measures wider than the drawn one).

Mirror images with different corners (the cat). The left inner ear had five corners and the right one three; the
nose had a corner where its left flank curves into its neck and none on the right. Two causes, both in
`junctions()` with bends on:

- The two sides of a corner are carried on past their ends to find where they cross, and the reference looks 12 px,
  whatever the sizes. When the sides are moved back from a wide rounding (the gap grows with the rounding, to 8 px)
  the crossing of a thin tip lies further: 12.2 px on the right ear's tip and notch, so both were dropped. On the
  left ear straight runs were found beside the same corners and stood in for the sides (two lines cross at any
  distance). Now the sides are carried on as far as the longer of them is long: no pixel number. A reach of the
  shorter side's length loses a corner of a letter; 12 px plus the extra gap gives the same result as the rule used.
- Two straight runs with a rounding between them are a corner when the rounding takes at most half of the shorter
  run. The nose's flank (16.5 px) and a 5.5 px straight piece of its neck passed with a 36 degree turn and a 7.6 px
  rounding; the same place on the right had no straight piece. Now such a pair is not a corner when the rounding is
  wider than the shorter run is long, no sharp turn was found there and the bend finder saw no bend. (Without the
  last condition three real 70 degree corners of the bee went too.)

Cat 168 -> 169 corners, 427 -> 428 points; the right ear's largest miss 0.35 -> 0.29 px. Nothing else changes in
the fixtures (shapes, bee, the bee's dark ink) or in the eleven measured drawings. Still different between the two
sides: the right ear's two new corners are placed from curved sides read 8 px back, so their marks sit a few px
further out than the left ear's; and the head has a corner at the left whiskers' root (220, 363) with none at the
mirrored place.

Fixed pixel distances. The corner finder and the meeting-point code hold some sixty constants in pixels. Some
belong to the pixel grid (the blend at an edge is a pixel or two wide whatever the drawing's size); others belong
to the drawing (largest corner rounding 12, shortest straight run 4, speck 6, reaches of 12 to 20, the scales bends
are looked for at) and make the same drawing come out differently at another resolution. None of them is a chunk
boundary or a speed-up: they came with the reference as guards and tolerances. *The same drawing at several sizes*
(below) measures what they cost; *Meeting points read by the shape* takes out the first of them and *Corners by
the drawing's size* those of the corner finder that showed.

## Measured against the source drawing

`bee.png` is the A Horde O Bees bee (`brand/bee.svg` in the `ahordeobees.com` repository, copied to
`test/images/bee.source.svg`) turned 30 degrees, scaled 1.1761 and moved onto a 512 px black square
(`bee.source.json`; found by fitting Chrome renders of the SVG to the PNG). So for the bee the true edges are known
exactly, and `node tools/measure/truth.mjs bee [--out DIR]` scores a fit against them (`--svg FILE` scores any SVG in
image pixels; `--out` writes the image with the true edges, the fit and every finding numbered over it).

How it works (`tools/measure/svgtruth.mjs`): the SVG's shapes are read as exact curves (lines, cubics, arcs, the
rounded rectangle, the ellipse, the antennae as round-capped strokes) and painted in order by a point test, not a
raster, so the colour either side of any outline is exact, the translucent wings included. An outline sample is a
visible edge when the colours either side differ by at least the tracer's own colour tolerance (28). Nothing about how
the shapes were stacked is used, only what the picture shows. A junction is where a visible edge starts, stops, or has
what lies beside it change: one edge ending on another, or two crossing (a wing edge crossing the abdomen's outline,
both still seen through the wing). Every outline in the drawing is smooth (no joint turns more than 20 degrees), so the
only true corners are at junctions. Painted through its map (8x8 samples in every edge pixel) the drawing is within
0.51 of `bee.png` per pixel (0..765; half a pixel off gives over 2.5).

The bee's best fit, first as the tool found it (275 joints in the fit; 28 junctions in the drawing):

- The fit was 0.10 px from the true edge on average, 1.12 px at most. The places over 1 px (and the stretches of edge
  more than 1 px from the fit, up to 1.84 px) are all where a wing edge meets the thorax or its dark spot at a
  shallow angle: the sliver between the two edges is under 2 px wide and the tracer's corner lands a few pixels along
  from where they cross.
- Every junction had a corner in the fit, and only 2 corners were on a smooth edge with no junction near: both on the
  right wing, 5 px along from where it meets the thorax (112 degrees) and its spot (15 degrees) at a shallow angle.
- 6 edges that run on smoothly through a junction bent there in the fit, by 11 to 41 degrees: the right wing edge
  crossing the thorax spot (41), the abdomen and the wing edge where each wing crosses the abdomen's outline (25 and 11
  on the left, 17 and 14 on the right), and the right wing edge crossing the second stripe (12). This is what the
  owner saw as curves not continuing through where they meet. Each crossing came out of the label map as two meeting
  points a pixel or two apart (the pixels there blend three or four colors), and the end directions, read from the
  first pixels of each line, were bent by that blend, so the halves of a curve were not paired.

Crossings read past the blend (`src/trace/crossings.js`, below under the regions model) took it to 240 joints, 0.085
px from the true edge on average (1.13 at most), and no edge bends where it runs through a junction. Left then: 4
places off by just over 1 px, 7 stretches of edge missed by up to 1.97 px and a 116 degree corner on the right wing,
all where a wing edge crosses the thorax's outline or its dark spot at a shallow angle.

Those were not misplaced dots but missing ones. Measured against the true edges, the traced dots lie 0.11 px off on
average all along a line (the size of the 0.25 px staircase), and only within 2 px of a meeting point more (0.23 px,
1.1 at most). But 27 px of true edge had no dot within 1 px at all: where two curves cross at a shallow angle the
wedge between them is under 2 px wide for 5 to 8 px either side, every pixel of it is a blend, and the map has no
region there. The crossing came out as two meeting points 4 to 5 px either side of it (3.7 to 4.5 px from the true
crossing), and where the wing edge crosses the spot's outline twice, 20 px apart, the lens between (1.9 px wide) was
not a region at all. `src/trace/shallow.js` rebuilds these (below): now 214 joints, 0.080 px on
average, **0.76 px at most, nothing off or missed by over 1 px**, the six shallow crossings 0.18 to 0.77 px from the
true ones, and both lenses are regions of the right gray, 1.82 and 1.93 px wide (1.9 in the drawing). The one finding left is 15 degrees on the tight bend (4.9
px rounding) of the third stripe 8 px below where the left wing crosses it: the fitter's corner rule meeting a bend
tighter than the rest of the drawing, not a crossing.

Why the map loses them, measured: of the bee's 13,263 blended pixels, 151 are explained over 8 units (of 255) better
by another pair of palette colors than the pair the tracer gave them (off by 26 to 43 against 1 to 2), and they sit
exactly on the lost lenses, the wedge tips and the crossings. `label()` only lets a pixel take a color that has a flat
patch within 3 px, so a sliver with no flat pixel is read as a blend of its two neighbours. Choosing each pixel's
pair by which explains it best would put dots on those edges directly; not done yet (it changes every traced
reference).
- The antenna's middle bend is a curve in the drawing (the outside rounded at 12.6 px). The fit follows it with no
  corner, and with the largest corner rounding at 15 px or more the tool would list the corner that appears there as
  a corner on a smooth edge, giving the drawing's rounding beside it.

### The picture score

The tool also paints the fitted SVG and compares it with the image, pixel by pixel: the mean difference a pixel
(0..765) and the pixels over 120 off, grouped into places. It needs no source, so `node tools/measure/truth.mjs cat`
gives it for any image; with a source the drawing's own score is printed beside it. It answers "does the set of
lines explain the picture" directly, where the edge figures answer "are the lines where the edges are". **It is a
measurement only** (decided with the owner): the app does not paint and compare to choose its lines. One place
did, on a few pixels: `src/trace/shallow.js` shaped the two curves through a shallow crossing by the pixels within
3 px of them. It no longer does: the lost edges are read from the pixels directly (`src/trace/strip.js`, below
under the regions model). Curves alone were tried first and are not enough for a lens: the two curves have no dots
for 30 px and a bend just past one end, and how far apart they run in between is only in the pixels (a plain curve
across the gap drew the lenses 2.2 to 4.9 px wide, depending on one free length, against 1.9).

### Ten more drawings

The bee is one drawing with no drawn corners. `test/images/SOURCES.md` lists ten more, from Twemoji (CC-BY 4.0): flat
colours and simple shapes, the kind of image the app is for (it is not meant for photographs or organic images).
Each image is its drawing made by `tools/measure/render.mjs`, exact to half a percent of a pixel's coverage, so a
perfect trace would be the source and the source's own picture score is near zero (0.03 to 0.07; the bee's 0.51 is
its unknown drawing program). Chromium's drawing was tried first and put curved edges up to 0.16 px inside the true
curve: the same fits measured 0.085 to 0.11 px from the edge against it and 0.05 to 0.065 against the exact image,
so nearly half of what was being measured was the browser.

For these the tool also reads the corners drawn in the source (an outline turning over 20 degrees at one point, in
plain sight): a corner in the fit there is right, and one missing is a finding (`corner`). And a place where one
edge only hands over to another lying along it (the rainbow's bands share their edges, drawn 0.04 px apart) is not a
junction.

`node tools/measure/truth.mjs --all`, as it stands (held by `test/truth.test.mjs`):

| image | joints | mean px | max px | off | missed | kink | corner | junction | through | picture | far | source picture |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| airplane | 74 | 0.071 | 0.54 | 0 | 0 | 0 | 0 | 0 | 0 | 0.238 | 1 | 0.055 |
| bee | 196 | 0.082 | 0.47 | 0 | 0 | 0 | 0 | 0 | 1 | 0.81 | 37 | 0.507 |
| compass | 56 | 0.04 | 0.65 | 0 | 0 | 0 | 0 | 0 | 0 | 6.639 | 0 | 0.065 |
| gear | 58 | 0.039 | 0.17 | 0 | 0 | 0 | 0 | 0 | 0 | 0.133 | 0 | 0.051 |
| house | 72 | 0.021 | 0.18 | 0 | 0 | 0 | 0 | 0 | 0 | 0.107 | 0 | 0.066 |
| key | 20 | 0.045 | 0.33 | 0 | 0 | 0 | 0 | 0 | 0 | 0.115 | 0 | 0.039 |
| owl | 89 | 0.062 | 0.42 | 0 | 0 | 0 | 0 | 0 | 0 | 0.334 | 32 | 0.074 |
| rainbow | 46 | 0.072 | 0.25 | 0 | 0 | 0 | 0 | 0 | 0 | 0.431 | 2 | 0.06 |
| rocket | 76 | 0.065 | 0.7 | 0 | 0 | 0 | 0 | 0 | 0 | 0.321 | 2 | 0.061 |
| sailboat | 34 | 0.043 | 0.44 | 0 | 0 | 0 | 0 | 0 | 0 | 0.197 | 5 | 0.027 |
| umbrella | 55 | 0.056 | 0.53 | 0 | 0 | 0 | 0 | 0 | 0 | 0.176 | 4 | 0.031 |

Along a line the fit is right everywhere: 0.02 to 0.08 px. Before any of what follows was built every finding was
looked at in its overlay, and they were four things, each at the last few pixels before a corner or a meeting point:

- **A sharp tip cut short.** Two edges closing to a point are followed until they are about 2 px apart and joined
  there with a round end. The compass's eight spikes lost 4 px each (2.3 px the short ones), the owl's feet 3.7 px
  and the notch between its brows over 4 px, the rocket's fins 1.9 px and its crescent 1.8 px.
- **An edge leaving another at a shallow angle.** Each sail of the boat leaves the mast's edge along it; the white
  wedge between them is under 2 px wide for 30 px, and the fit started it 30 px late. The same at the umbrella's top
  (three shapes leave one point along the same curve) and the owl's ear tufts.
- **A hook where an edge ends on another.** The last pixel or two of the ending edge bend along the edge it meets:
  1 to 1.4 px off and a bend of 11 to 46 degrees in the edge running through (rocket, airplane, owl, umbrella, the
  house's chimney, the compass's needle on its hub).
- **A drawn corner rounded.** 4 of the house's 16 window corners (0.7 px), two 70 degree corners of the airplane,
  one step of the key, the rocket's nose.

In all four the lines either side are right and the true point is where they meet when carried on; the fit followed
the dots instead, and the dots there are blends of three colours or of a strip too thin to have a flat pixel. All
four are now taken from where the curves, read clear of the blend, meet: corners and tips in *Corners and tips*,
hooks and edges leaving at a shallow angle in *Hooks and slivers at meeting points* (both below). What the table
still shows:

- **owl, junction 3** (0 since *Corners by the drawing's size*: all three are corners of 24 to 26 degrees, found
  now that a corner needs 20). Two are where a wing's edge crosses the body's (88, 107 and its mirror image): past the
  crossing the two source curves run 0.1 to 0.3 px apart for 50 px, the fit carries the sliver between them on to
  where it closes, and the tool, which does not count a sliver under 0.75 px, expects a corner at the crossing.
  The third (84.5, 146) is a concave corner of under 30 degrees between two curved edges, drawn smooth.
- **bee, through 1.** One edge bends 15 degrees at a crossing (241.6, 393.2); it is within 0.3 px of the source.
- **far.** The bee's 37 pixels and the owl's 33 are stretches where a long piece is 0.4 to 0.5 px off, inside the
  fit tolerance, and two of the owl's feet.

Two more things the table shows:

- The compass's face is `#f5f8fa` on a white ground, 13 units from white. That is inside the colour tolerance (28),
  so it is painted white: nothing in the edge figures, 6.7 in the picture.
- The fit's picture score is 3 to 7 times the source's even where there is no finding (gear 0.133 against 0.051).
  That is edges 0.05 to 0.15 px off over whole stretches, each too small for the edge figures to flag.

### The same drawing at several sizes

A drawing is one thing whatever size it is shown at, so a trace of it should be too: the same corners and meeting
points, from the smallest size that shows them. `node tools/measure/sizes.mjs <name>` (or `--all`) draws a source
drawing exactly (`render.mjs`, which now takes any placing) at 0.5, 0.75, 1, 1.5, 2 and 3 times the size of its test
image, and at its own size moved by (0.3, 0.7) px and mirrored, traces each picture and scores it against the source
as `truth.mjs` does (its limits stay in pixels of the picture measured: how exactly an edge can be read is a matter
of pixels). Each corner and junction of the source is then followed through the views: found, missed, or not seen
at that size. Against the tracer: a feature *lost* (found at one size, missed at a larger one), *never* found,
found only from a larger size (*late*; fair where the small picture cannot show it), or found differently when the
picture is *moved* or *mirrored*; and the findings `truth.mjs` counts, in every view.

Before any rule was changed for it (the tables after *Meeting points read by the shape* below are where it stands
now; `test/sizes.test.mjs` holds four of the drawings at three of the sizes):

| drawing | joints at 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | features | lost | never | late | moved | mirrored |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| airplane | 68 | 77 | 74 | 92 | 103 | 94 | 18 | 1 | 0 | 3 | 0 | 0 |
| bee | 187 | 210 | 201 | 227 | 226 | 245 | 28 | 0 | 0 | 6 | 0 | 0 |
| compass | 59 | 60 | 56 | 56 | 56 | 56 | 20 | 0 | 0 | 4 | 0 | 0 |
| gear | 38 | 42 | 58 | 51 | 55 | 52 | 16 | 0 | 0 | 0 | 0 | 0 |
| house | 79 | 72 | 72 | 70 | 70 | 73 | 29 | 0 | 0 | 0 | 0 | 0 |
| key | 17 | 17 | 20 | 20 | 22 | 25 | 7 | 0 | 0 | 1 | 0 | 0 |
| owl | 113 | 83 | 95 | 114 | 106 | 127 | 24 | 7 | 0 | 0 | 1 | 0 |
| rainbow | 48 | 46 | 46 | 49 | 45 | 64 | 15 | 0 | 1 | 0 | 0 | 0 |
| rocket | 64 | 71 | 76 | 83 | 66 | 73 | 19 | 0 | 0 | 0 | 0 | 0 |
| sailboat | 35 | 36 | 34 | 37 | 36 | 41 | 18 | 1 | 0 | 0 | 0 | 0 |
| umbrella | 57 | 49 | 55 | 65 | 81 | 81 | 8 | 0 | 0 | 0 | 0 | 0 |

Findings in each view (corners and junctions missed, corners on smooth edges, edges off, missed or bent):

| drawing | 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | 1x moved | 1x mirrored |
|---|---|---|---|---|---|---|---|---|
| airplane | 3 | 5 | 0 | 4 | 5 | 0 | 1 | 0 |
| bee | 84 | 5 | 0 | 1 | 0 | 0 | 0 | 0 |
| compass | 8 | 13 | 0 | 2 | 0 | 2 | 1 | 0 |
| gear | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| house | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| key | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| owl | 9 | 1 | 3 | 8 | 8 | 9 | 7 | 3 |
| rainbow | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 |
| rocket | 2 | 1 | 0 | 4 | 0 | 2 | 0 | 0 |
| sailboat | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| umbrella | 3 | 0 | 0 | 6 | 12 | 8 | 1 | 0 |
| **all** | **112** | **27** | **3** | **25** | **26** | **22** | **10** | **3** |

By kind, all drawings together: off the edge 32, 8, 0, 7, 5, 5, moved 2; edge missed 39, 3, 0, 5, 4, 3, moved 1;
corner on a smooth edge 22, 4, 0, 4, 10, 5, moved 3; bent at a junction 4, 4, 0, 3, 0, 2; drawn corner missed
5, 2, 0, 2, 2, 1; junction missed 10, 6, 3, 4, 5, 6, moved 4.

What it says:

- **The tracer is set to one size.** Three findings at the size the test images have, 22 to 27 at every other size
  from 0.75x to 3x, larger as well as smaller. The work in *Corners and tips* and *Hooks and slivers* brought the 1x
  column to zero with rules that hold pixel distances, and the same places come back at other sizes: the umbrella's
  shallow slivers at 2x are ended early by a knot of three corners (28, 37 and 57 degrees) 1.5 px off the edge, the
  very fault fixed at 1x.
- **Moving the picture by part of a pixel changes the trace.** Ten findings against three, at the same size: a
  rule is being decided by where the pixel grid happens to fall. The owl loses a junction and gains a corner on a
  smooth edge; the airplane, compass and umbrella one finding each.
- **Mirroring changes nothing here.** Same findings, same features found. (The cat's mirrored ears are an ink
  trace, which this does not cover: it has no source drawing.)
- **The number of joints is not the drawing's.** The gear is 38 to 58, the umbrella 49 to 81, the airplane 68 to
  103; only the compass and the house hold steady. A larger picture is mostly fitted with more pieces though the
  drawing has not changed (why has not been looked into).
- **Below a size, the drawing is not there to be read.** The bee at half size (256 px) has 84 findings; at three
  quarters, 5. Some such limit is the picture's and not a rule's, though where it truly lies for the bee has not
  been worked out.
- The owl's 7 lost features: three are the two wing crossings and the concave corner listed above, found at the
  smallest sizes and missed from 1x up; the other four are found at 1x and missed at 1.5x or beyond.

Where this is going (agreed with the owner): limits that belong to the drawing are to be judged against the shape
itself and against how exactly the picture's edges can be read, not held in pixels; a short arc's reach is its own
shape (the circle it is part of), not a distance; and the smallest shape kept is to be a share of the whole drawing.
This table is the measure for each of those changes: all its columns should come to what the 1x column is.

#### Meeting points read by the shape

The first of those changes, in the meeting-point code (`shallow.js`, `crossings.js`, `tips.js`, `runThrough` in
`regionmodel.js`). The rule followed: a *least* may be in pixels (the least a line must show to say which way it
goes, the blend around a meeting point: both are the pixel grid's), but a *most* (how far a line is read, how far
ahead something may lie) must come from the shape. Each change was made where the size table showed a fault, and
checked against the whole table:

- **A thin tip is read until its point is found.** It was read 3 px past where its two edges, carried on straight,
  meet (16 px past its base where they did not meet). The owl's brow notch has edges that curve toward each other,
  so at 1.5x and up its point lay past that, and the tip was left rounded. The reading now says when the point lies
  further on, and is read again that far, up to the length of the line that outlines the tip.
- **A strip read right up to the far meeting point closes there.** The umbrella's slivers at 2x and 3x were read
  to the far point, but their edges, as straight lines through their last 12 px, did not meet within 10 px of it,
  and they were left. Where a strip that stays open does close is now looked for within the length it was read
  over, from its last third, not within 10 px of its last 12.
- **A line too short to read goes the way of its chord.** At 1.5x the umbrella's top edge is cut by a line 6.5 px
  long between two meeting points, too short to read past the blend at both ends, and the curve could not be
  followed through it.
- **Curves are followed for as far as they go.** Where a line is read on through the meeting points its curve
  runs through, the 100 px limit is gone, and so are the 20 px a side is gathered over at a meeting point and the
  60 px either side of a corner. A side fitted through (`sideFit`) and a curve fitted across a gap (`spanFit`) are
  read over all of the side, then two thirds of that, and so on (`reachesOf`), down to 8 px, where they were read
  over at most 48. By itself this changed nothing in the table; it is kept as the form that has no size in it. It
  needed one fix: whether a wedge is open yet was judged against the whole of the other curve, and once a closed
  curve (the bee's thorax spot) was followed all the way round, its far end came back beside the meeting point. It
  is now judged against the stretch of the other curve as far out.
- **A crossing smeared out is told by its wedges, not by a length.** Two meeting points joined by a line were taken
  for one crossing only if the line was 64 px or shorter. That was a pixel distance standing in for something else:
  with no limit, a 185 px edge of the sailboat at 2x became a crossing (and a line of no length). The smear's
  length depends on the angle, not the drawing (two curves at an angle stay within the blend over about
  blend / sin(half the angle)), but the angle does not separate them either: the compass needle's two long sides,
  7.5 degrees apart, measure like a crossing at 1x. What does: along a smeared crossing, the two wedges read from the
  pixels along the line from either end meet but for the crossing's own blend (at most 9 stations, 2.25 px, on
  the bee at 1x to 3x); along a drawn edge they cover only its ends (the needle: 232 stations of 271 unread at 1x,
  466 of 504 at 2x). That is the test now, at 2 px either side of the crossing.

Tried and not kept: reading the way a side leaves a corner or a meeting point (`readOf` at 12, 8 or 6 px; `nearFit`
at 12 or 8; `leaveDir` at 48 down to 6) over all of the side too. The airplane's wing tips came out clean at 1.5x
and 2x (they are a corner at those sizes now), but at 1x the owl's brow notch was left 1.1 px short and a 14 degree
corner came on its foot, the bee's and the umbrella's lines bent where they run through meeting points, and moved
by part of a pixel the airplane lost two tail corners. A fit can keep close to the dots over a long stretch and
still point a few degrees off at its near end, which is the end that places the corner. These three still read a
set distance; what is needed is a test that weighs the near end (a longer read taken only where its direction at
the near end agrees with the shorter ones', within what their noise allows).

Still in pixels, and why: the blend at a meeting point (`SKIP` 2 px, the clean starts in `CLEAN`), meeting points
merged when under 1.5 px apart (`MERGE_PX`, `MERGE_LEN`), how close dots keep to a fit (`FIT_PX`, `FIT_RMS`,
`FIT_WORST`: the pixel staircase), the least a side must show (`MIN_SPAN`, `LEAST`, `DEPART_MIN`), how far a meeting
point may move onto its curves (`MOVE_PX`), the strip and tip readings (`W_END`, `OFF_MAX`, `WEDGE_PX`, `TIP_W`,
`TIP_BLUR`, `TIP_PAST`, `ROUND_PX`, `TIP_ROUND`, `CAP_PX`: what a pixel's blend can show). Two look like distances
and are not: `WEDGE_MAX` (10 px) is how far out a wedge must be 2 px wide, which is an angle (11.5 degrees) and
the same at every size; `CROSS_LEN` and `BRIDGE_LEN` are what the blend smears and what is too short to read.

Where it stands (`node tools/measure/sizes.mjs --all`):

| drawing | joints at 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | features | lost | never | late | moved | mirrored |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| airplane | 68 | 77 | 74 | 92 | 103 | 94 | 18 | 1 | 0 | 3 | 0 | 0 |
| bee | 187 | 210 | 201 | 219 | 225 | 245 | 28 | 0 | 0 | 6 | 0 | 0 |
| compass | 56 | 56 | 56 | 56 | 56 | 56 | 20 | 0 | 0 | 0 | 0 | 0 |
| gear | 38 | 42 | 58 | 51 | 55 | 52 | 16 | 0 | 0 | 0 | 0 | 0 |
| house | 79 | 72 | 72 | 70 | 70 | 73 | 29 | 0 | 0 | 0 | 0 | 0 |
| key | 17 | 17 | 20 | 20 | 22 | 25 | 7 | 0 | 0 | 1 | 0 | 0 |
| owl | 115 | 83 | 95 | 110 | 104 | 122 | 24 | 8 | 0 | 0 | 1 | 0 |
| rainbow | 48 | 46 | 46 | 49 | 45 | 64 | 15 | 0 | 1 | 0 | 0 | 0 |
| rocket | 64 | 71 | 76 | 83 | 66 | 73 | 19 | 0 | 0 | 0 | 0 | 0 |
| sailboat | 35 | 37 | 34 | 36 | 36 | 41 | 18 | 1 | 0 | 0 | 0 | 0 |
| umbrella | 53 | 49 | 55 | 69 | 71 | 73 | 8 | 0 | 0 | 0 | 0 | 0 |

| drawing | 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | 1x moved | 1x mirrored |
|---|---|---|---|---|---|---|---|---|
| airplane | 3 | 5 | 0 | 4 | 5 | 0 | 1 | 0 |
| bee | 84 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| compass | 0 | 4 | 0 | 2 | 0 | 2 | 1 | 0 |
| gear | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| house | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| key | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| owl | 10 | 1 | 3 | 6 | 7 | 7 | 5 | 3 |
| rainbow | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 |
| rocket | 2 | 1 | 0 | 4 | 0 | 2 | 0 | 0 |
| sailboat | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| umbrella | 2 | 0 | 0 | 4 | 0 | 0 | 1 | 0 |
| **all** | **104** (112) | **18** (27) | **3** (3) | **20** (25) | **13** (26) | **12** (22) | **8** (10) | **3** (3) |

(before in brackets). By kind: off the edge 30, 5, 0, 4, 2, 2, moved 1; edge missed 38, 1, 0, 2, 2, 0; corner on a
smooth edge 22, 4, 0, 6, 2, 0, moved 3; bent at a junction 3, 4, 0, 2, 0, 2; drawn corner missed 5, 2, 0, 2, 2, 1;
junction missed 6, 2, 3, 4, 5, 7, moved 4. The 1x column and every 1x figure in *Ten more drawings* are unchanged.

What is left at the other sizes:

- **The owl's corners and junctions** (6 or 7 at each size from 1.5x): the two pointed ends of its face and belly
  (200, 113.8 and 200, 180.8, two arcs meeting at 37 degrees; at 2x each comes out as two joints a pixel or two
  apart) and the junctions
  where a wing meets the body on one outline. These are not meeting points of the map: they are corners on a line
  between two colors, found by the fitter's corner finder (`prep.js`): see *Corners by the drawing's size* below.
- **The airplane's wing tips** at 1.5x and 2x: a rounded tip made a corner (110 degrees). Reading the corner's sides
  over their whole length fixes it, at the cost above.
- The rocket bends a line by 33 to 60 degrees at two junctions at 1.5x and 3x (not understood yet: the map's
  meeting point is within 0.25 px of the source's there, and its pairs look right); the umbrella's top at 1.5x has a cusp where two slivers close against the
  handle's cap; the compass's two off places (1.2 px at 1.5x and 3x) and the rainbow's junction at 2x and 3x are
  not yet looked at.
- The compass now has 56 joints at every size, and at half size finds the four junctions around its needle's hub
  that it missed before (8 findings there before, none now).

#### Corners by the drawing's size

The corner finder (`prep.js`), measured the same way. Two of its rules made one corner come out differently by size.

- **Sharp or rounded, by how far the rounding lies from the sharp corner.** A corner started out sharp when its
  fitted rounding was no wider than the picture's blur makes at a sharp corner (`SHARP * blunt(phi)`: 0.65 to
  1.95 px, more at a sharper tip). At a shallow turn the radius is hardly read: a 37 degree turn rounded by 4 px
  lies 0.24 px off the sharp corner, under twice the edge noise. The owl's beak (two arcs meeting at 37 degrees,
  (200, 113.8) and (200, 180.8)) measured 1.4 px at 1x, 3.2 at 1.5x, 4.4 at 2x and 5.2 at 3x, so it was sharp at 1x
  and rounded above (two joints with no turn between them), and (249.8, 43.8) the same at 3x. Now (with bends) a
  corner is sharp when how far its rounding cuts the corner, r (1 / sin(phi / 2) - 1), is within twice the edge
  noise (`SHARP_NOISE`) of what the blur alone cuts. The blur's own allowance stays in pixels (it is the pixel
  grid's). On the cat this calls 37 more corners sharp: the lettering's square corners (measured 2.0 to 2.5 px),
  the frame's feet (50 degrees, 4.1 and 4.9 px) and the K's notch (41 degrees, 6.6 px), all drawn sharp in the
  picture. Its best fit goes from 428 to 391 points and the bee's dark ink from 522 to 472, each shape still within
  its fit tolerance (the junction and best-fit fixtures are recorded again). Against it: where the source has a
  small rounding at a shallow turn the picture shows no more than at a sharp one, and the bee gets a corner on a
  smooth edge at 0.75x (64 degrees), 1.5x (37 degrees) and moved (42 degrees).
- **The largest corner rounding is a share of the drawing.** A rounding wider than 12 px was a curve. On a drawing
  of rounded rectangles (radius 5, 8, 12 and 22 px at 1x; a scratch drawing, not kept in the repository) that found
  16 roundings at 0.5x, 8 at 1x and none at 2x or 3x; the bee's antenna bend (12.6 px at 1x) was a corner at half
  size only. The limit is now 2.5% of the drawing's longer side (`ROUNDING`, `roundingPx`): 8 roundings at every size
  from 0.5x to 4x (radius up to 32 px). It is 10 px on the 400 px drawings, 12.8 on the bee (512 px) and 22.8 on the
  cat (913 px of ink), which keeps its 169 corners. The page's setting is in % and saved as `rounding`; a working
  file's old `corner` (px) is not read, so such a file opens at the default.

Tried and not kept: `BEND_RS`, the radius past which the side test tightens (3.5 px), taken in proportion to the
limit. It changed nothing on the measured drawings but gave the cat two corners: the soft top of an arch, and the
nose where its bulb narrows into the neck, on the right side only (the one-sided corner taken out before). Below
that radius the sides are a few pixels long and their turn reads no better than that, so it stays in pixels, as a
least; above it the side test still tightens with the picture's size (a rounding between two curves could be lost
at a large size; no drawing measured shows it).

**A corner turns 20 degrees or more.** Neither change found the owl's four junctions where a wing meets the head,
(84.4, 145.9), (315.6, 146.4), (312.1, 106.7) and (87.9, 106.8): turns of 24 to 26 degrees between two curves, under
the 35 degrees a bend needed (`BEND_TURN`), so they were missed at every size but the smallest ((315.6, 146.4) was
found at 1x only because a straight run of the head's side happened to end there). A corner found with bends was
also dropped when its sides crossed at under 25 degrees (`JUNC_TURN`). Both are now 20 degrees, one number for a
corner however it is found (the reference's pairs of straight runs and its own corners keep 25). An angle has no
size in it; the choice is by measure: at 25 degrees (and 20 for the crossing) the owl gained a little and nothing else
changed; at 20 the owl's findings fall to 0 at 1x and 2, 1, 1 at 1.5x, 2x, 3x, and the cat, the bee's dark ink and
the fixtures are unchanged. Against it: at 3x the bee's left eye gets a rounded corner where its edge's curve
tightens sharply (a knee that shows in the picture), whose ends meet their sides at 12 and 14 degrees, just over what
counts as a corner on a smooth edge. Still missed: (84.4, 145.9) and (315.6, 146.4) at 1.5x, where the rounding
measures 14 px (drawn rounded), and (315.6, 146.4) at 3x.

Two of the junctions are where one edge splits in two (the ear's edge runs on between the face and the wing, and the
head's edge leaves it at 25 degrees toward the background). The fit has the split right: a corner on the outer line,
the inner one running on. The truth tool read the lines at a junction only from the fit's corners there, so it took
the outer line's corner for the ear's edge bent by 25 degrees. It now also counts a fitted line that runs on past the
junction along the edge with no corner of its own there (`tools/measure/truth.mjs`, *through*). And a corner of the
fit is no longer counted on a smooth edge where the source itself turns by more than the 12 degrees that counts: the
owl's beak meets below at 16 degrees (two curves whose handles there have no length), so the corner found there is
right, not a kink. Source corners the fit must find are still those over 20 degrees. With the tool changed and the
tracer as before, the figures fall by three (bee 0.5x and 0.75x, rocket 1.5x, each a corner the source does turn
at); the tables below compare against those.

Still in pixels in the corner finder, and why: the sample spacing and smoothing (`STEP`, `SMOOTH_SIG`), the 1.5 px a
sharp turn is read over (`corners`), how straight a straight run is and how short it may be (`LINE_TOL` 0.3,
`LINE_MIN` 4, `LINE_EDGE`: the staircase), the noise window (`WIN`), the smallest stretches bends are looked for at
(`BEND_SCALES`, from 1.5 px; wider ones are added up to the limit), `BEND_H`, `BEND_RS` (above) and the blur at a
sharp corner. Some mosts remain inside `junctions()`: the gap between two straight runs taken as one corner
(`JUNC_GAP`, 60 px, or a quarter of the outline), a curved side read over at most 30 px, the gap left before the
sides (at most 8 px) and the samples either side of a rounding (8 px past that gap). None of them showed in the size
table or on the rounded drawings up to 4x.

Where it stands (`node tools/measure/sizes.mjs --all`):

| drawing | joints at 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | features | lost | never | late | moved | mirrored |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| airplane | 68 | 76 | 74 | 92 | 103 | 94 | 18 | 1 | 0 | 3 | 0 | 0 |
| bee | 182 | 206 | 202 | 217 | 226 | 264 | 28 | 0 | 0 | 6 | 0 | 0 |
| compass | 56 | 56 | 56 | 56 | 56 | 56 | 20 | 0 | 0 | 0 | 0 | 0 |
| gear | 38 | 42 | 58 | 51 | 55 | 52 | 16 | 0 | 0 | 0 | 0 | 0 |
| house | 79 | 72 | 72 | 70 | 70 | 74 | 29 | 0 | 0 | 0 | 0 | 0 |
| key | 17 | 17 | 20 | 20 | 22 | 25 | 7 | 0 | 0 | 1 | 0 | 0 |
| owl | 113 | 83 | 89 | 103 | 93 | 114 | 24 | 2 | 0 | 1 | 1 | 0 |
| rainbow | 48 | 46 | 46 | 49 | 45 | 64 | 15 | 0 | 1 | 0 | 0 | 0 |
| rocket | 64 | 71 | 76 | 83 | 74 | 73 | 19 | 0 | 0 | 0 | 0 | 0 |
| sailboat | 35 | 38 | 34 | 36 | 36 | 41 | 18 | 1 | 0 | 0 | 0 | 0 |
| umbrella | 53 | 49 | 55 | 69 | 71 | 73 | 8 | 0 | 0 | 0 | 0 | 0 |

| drawing | 0.5x | 0.75x | 1x | 1.5x | 2x | 3x | 1x moved | 1x mirrored |
|---|---|---|---|---|---|---|---|---|
| airplane | 3 | 5 | 0 | 4 | 5 | 0 | 1 | 0 |
| bee | 87 | 5 | 0 | 1 | 0 | 2 (0) | 1 | 0 |
| compass | 0 | 4 | 0 | 2 | 0 | 2 | 1 | 0 |
| gear | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| house | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| key | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| owl | 10 | 0 (1) | 0 (3) | 2 (4) | 1 (5) | 1 (4) | 2 (5) | 0 (3) |
| rainbow | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 |
| rocket | 2 | 1 | 0 | 3 | 0 | 2 | 0 | 0 |
| sailboat | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| umbrella | 2 | 0 | 0 | 4 | 0 | 0 | 1 | 0 |
| **all** | **107** (107) | **17** (18) | **0** (3) | **16** (18) | **7** (11) | **8** (9) | **6** (9) | **0** (3) |

(in brackets: the sharp rule and the rounding share alone, scored by the changed truth tool; before both, scored the
old way, it was 104, 18, 3, 20, 13, 12, 8, 3). The 1x column is clear for the first time: every corner and junction of
the eleven drawings is found at their own size, with no finding against the fit. By kind: off the edge 31, 5, 0, 4, 2,
2, moved 1; edge missed 38, 1, 0, 2, 2, 0; corner on a smooth edge 24, 5, 0, 7, 2, 2, moved 4; bent at a junction 3,
3, 0, 1, 0, 2; drawn corner missed 4, 2, 0, 0, 0, 0; junction missed 7, 1, 0, 2, 1, 2, moved 1. The owl lost 8
corners from one size to a larger one before these changes and now 2.

### Corners and tips

`src/trace/tips.js` (`sharpenCorners`, in `traceRegions` after the shallow crossings and before the through
lines). The map cuts every corner: where two edges of a shape close to a point the strip between them gets too thin
to hold a flat pixel, and the traced line leaves both edges early and rounds across, a fraction of a pixel at a
right angle, four pixels at the tip of a thin spike. The fitter then had to find the corner again in rounded dots
(`prep.js` `corners`, `bends`, `junctions`) and lost some.

- **Where.** A line's turn at each dot is measured between chords 3 px either way; the sharpest dot of each bend of
  30 degrees or more is looked at. Each of the two edges is read close in (`nearFit` in crossings.js: its dots from
  where the other edge (the stretch of it as far out) is 2 px away, 12 px on or to the next bend, as a straight line, or a quadratic where that
  is closer) and carried on; the corner is where the two meet. A longer read or a cubic follows the dots as well
  and points worse at the near end. A side between two corners only a few px apart is read as a straight line
  from what there is of it (the key's bit, the airplane's 7.5 px window ends).
- **Drawn sharp, or rounded.** A rounding of radius r passes r (1 / sin(half the angle) - 1) inside where its edges
  meet. The traced dots of a corner drawn sharp come as near that point as a rounding of 2 px would, or nearer
  (measured: 0.02 to 1.5 px); the bee's true roundings come out at 2.6 px and more, and stay as dots for the fitter
  to round. A check that an edge does not bend on its way to the corner was tried and dropped: it turned away true
  corners between curved edges (the key) and this rule needs no help.
- **Thin tips** (under 60 degrees) cannot be judged by their dots: the map stops where a tip is about 2 px wide,
  rounded or not, and the dots there sit up to half a pixel inside the true edges. The tip is read from the pixels
  instead (`tipRead`): each pixel near it is a mix of the tip's color and the one around it (taken from the pixels
  just inside and just past the tip, since a region's own color is an average), and the amount of the tip's color
  across its axis is its width there and its middle. The width falls to nothing at the point. Where the tip is too
  thin to fill a pixel that fall is blurred, so the point is where the straight fall of the widths before it (3 px
  wide down to 1) reaches zero. A tip drawn rounded is short of that straight fall, and what it is short of adds up
  to the area its rounding cut off: over a 1.2 px rounding's worth, it is left as traced (the airplane's tail tips,
  1.7 px roundings). The color is summed over area with the pixels interpolated; sampling along lines across the
  axis rippled by 0.13 px on a diagonal tip, and spreading each pixel's share evenly over its square by 0.4.
  Measured: the compass's star points come out within 0.05 px of the source's and its needle within 0.2 (they were
  0.6 px past it when the point was taken from the dots); the rocket's crescent, whose edges curve, 0.5 px past.
  Putting the point where the color past the 1 px station makes a triangle was tried: better on the curved
  crescent, worse on straight tips (0.5 px on the sailboat), so the straight fall stays.
  How far along the axis it is read is not a set distance: the tip's two edges, carried on as they leave its base,
  say where to start (3 px past where they meet), and where the reading finds the point further on (the edges
  curve toward each other, as at the owl's brow notch) it is read again that far, up to the length of the line
  outlining the tip. Before, it was read 3 px past where the straight edges met, or 16 px past the base where they
  did not meet: the owl's notch was found at 1x and lost from 1.5x up.
- **What is done with it.** The dots the line cut the corner with are replaced by the two edges up to the corner
  (a tip's by its edges as read), and the line is divided there: the corner becomes a vertex of the map with the
  two parts as its edges (`R.corners` lists these vertices; an edge's end at one carries the direction it leaves in,
  `da` / `db`). In `compute` such a vertex is an anchor with two lines, which never continue each other, so each
  part is fitted on its own between fixed ends and nothing has to find the corner again. Before this the dots were
  only sharpened and left to the fitter, which then lost corners it used to find (the gear's sixteen, three of the
  key's): its corner finder measures the turn between chords 1.5 px either way of a sample, so an exact 67 degree
  turn that falls between two samples measures 57 before smoothing, against a limit of 50, and `junctions` drops
  two corners that lie closer than their own reach.
- **The direction at the corner** is fixed for the fitter, and a few degrees wrong skews a whole arc (0.3 px at the
  middle of 55 px). It is read again once the corner is known (`leaveDir`): a quadratic through the part's points
  over the longest of 48, 24, 12 and 6 px it keeps to, made to pass through the corner where that costs nothing,
  free where the corner is a little off the edge's own curve. Letting the piece at a corner choose its own
  direction from a fan was tried and was worse (fewer points, longer pieces). A tip's edges as read are only a few
  px long and may sit up to 0.75 px from the traced dots where they join them, so a read that starts at the tip
  only ever passed over 6 px: the compass needle's edges came out 0.4 and 1.5 degrees wrong, which bows a 104 px
  edge by 0.5 px. A tip's direction is now read first from the traced dots past its read edges. Those lie on a
  quarter-pixel grid and keep to a true curve by 0.10 to 0.12 px rms (0.16 to 0.28 at worst), so that read has its
  own tolerance (`LEAVE_DOTS`: 0.13 rms, 0.3 at worst; a curve that does not fit measured 0.31 and 0.83). The
  needle's edges are now 0.1 degrees from the source's.
- **Cost.** A corner cannot be switched to rounded in the page any more: it is not a corner of a line but the end
  of two. And each part between corners is fitted to the fit tolerance on its own, so an arc between two corners
  can now be a single curve 0.3 px off where the closed outline had more points: the picture score went up on the
  airplane (0.243 to 0.273), the rocket (0.266 to 0.329), the owl (0.425 to 0.452) and three others by less, with
  fewer joints, while the findings it was built for went (over the eleven images: corner 22 to 3, missed 30 to 19,
  off 18 to 13). The owl also lost one junction's corner (4 for 3; its mirror image was already lost).
  `test/truth.test.mjs` holds the new figures, the raised ones included.
- `prep.js` `junctions` had a tie to break: at a right angle along the pixel grid the two samples either side of
  the corner are equally near it, and moving to the other one left a side with less than no room, so the corner was
  dropped or kept by the last bit of a float. A tie now keeps the sample it started from.

### Hooks and slivers at meeting points

The two kinds of fault left at meeting points after corners and tips. Neither compares a drawing with the image:
both read curves clear of the blend and put the meeting point where they meet.

**Capped tips and cusps** (`tips.js`, more of the above). The owl's feet and the notch between its brows were not
found as tips: the map puts a flat cap across such a tip, so the line has two bends a few px apart and neither is
a corner of under 60 degrees by itself; and their edges are curved, so the two quadratics do not meet where they
are carried on.

- Two bends within 5 px along the line (`CAP_PX`) are tried as the two ends of one tip's cap first, each on its own
  if that is no corner.
- Edges that close without meeting (under 60 degrees between them) are still a tip: it is looked for along the
  line between them, up to 16 px on.
- Edges that curve toward each other close later than the straight fall of their widths says. The point is no
  nearer than 1 px (`TIP_BLUR`) short of where all but 5% of the tip's color past the 1 px station has been met; on
  a straight tip the blur carries its color that far past the point, so there nothing changes. (Taking that place
  itself moved straight tips: the compass's mean went from 0.043 to 0.049.)
- The traced line can leave a tip's edges before the stretch they are read from (the compass's dark needle: the read
  starts where the tip is 2.1 px wide, 4.7 px from its point, and the line has already turned across). The read
  edges are then carried back up to 2 px along their straight fall to reach it (`TIP_EXT`); that tip was the
  compass's last finding (4 px cut off).

**Hooks** (`runThrough` in `regionmodel.js`). A line that ends on another is drawn by the map toward that line for
its last pixel or two.

- Each side of a meeting point is read from where its own dots are clean (`cleanFrom`), not from a fixed 2 px. The
  blend reaches 4 px where the tip of a region between two lines is lost, and a side read from inside it pointed
  the wrong way: with a fixed start, re-laying made three through lines on the airplane bend.
- The meeting point may move onto its curves by 2 px more than the longest of those clean starts (`placeAt`).
- Then the blend dots of every line with a curve there (a through pair's, or a line's own where it ends) are laid
  again along that curve, from the meeting point out to the first clean dot, when the curve passes within 0.75 px
  of the point (`RELAY_OFF`) and the line is 8 px or longer. A line that ends there leaves in its curve's
  direction (`da` / `db`, as at a corner).
- Two other ways of giving a line that ends its direction were measured and are not used. Leaving it to the fitter:
  better on the sailboat (picture 0.197 to 0.133) and rocket, worse on the airplane (0.238 to 0.258) and umbrella,
  and two kinks came back on the owl. Reading it over up to 48 px like a tip's: better on the airplane and sailboat,
  worse on the rainbow (mean 0.072 to 0.086), whose arcs a quadratic over 48 px does not follow.

**Slivers** (`resolveShallow` in `shallow.js`, after the crossings). Two edges leave a meeting point close together
with a strip of a third color between them. The map closes the strip off where it is 2 to 3 px wide, puts the
meeting point there, and draws one line from there on: the sailboat's sails for 30 px, the owl's wings for 60.

- From such a point the strip's two edges are read from the pixels along the one line (`stripEdges`, as for a
  shallow crossing), from the first station clear of anything else at the point, for as long as the strip is open
  (0.08 px) and keeps narrowing. Where it widens again by 0.1 px (`RISE`) something else has come in beside it and
  the reading stops at the narrowest: 6 px short of the sail's tip its other edge comes into the 4 px either side
  that are read, and the widths rose from 0.6 to 2.8.
- **It closes on the way.** The meeting point is moved to where it closes, the two lines run on along the read
  edges, and the one line starts there.
- **It is open as far as it can be read.** It closes where its two edges, each as the straight line through the
  last third of what was read of it, meet when carried on (no further ahead than it was read); read right up to the
  far meeting point, it closes there. If that is within 4 px of the far meeting point, both edges run on to that
  point and the one line goes. The point itself is moved only when the strip's color is on its far side too: then
  the strip's two edges touch there and nothing else places it (the sail's tip on the mast), and it is put at the
  point nearest to four lines, the strip's two edges and the two lines beyond, each read clear of the point. With
  the strip's edges alone it came out 1.4 px past the tip; with all four, 0.2 px. Where something else lies on the
  far side the strip runs on under it and the point stays (the umbrella's outer band under its pole).
- **One side only.** Where four or more lines meet, the strip may lie between one line of the map and a line the
  map does not have (the umbrella's lighter band under the pole: the map has the band's lower edge, which hooks up
  to the pole's corner, and no edge between band and pole). The map's line is laid along the strip's edge as read
  and a new line is made from the meeting point to where the strip closes.
- The longest strips are taken first, and one whose lines or points have changed since is read again. In any
  order, the sail's tip, 1.8 px out of place because of its own sliver, read as the start of a strip 3.5 px long
  along the mast and was moved the wrong way.
- A strip of 3 px is taken up too (the compass's needle on its hub, the house, the airplane): the meeting point
  moves to where the strip closes, which is what it is.

Over the eleven images, against the commit before (the same tool on both): off 13 to 0, missed 19 to 0, kink 10 to 0,
corner 3 to 0, junction 4 to 3, through 7 to 1; the picture score fell on eight (owl 0.452 to 0.339, sailboat 0.282
to 0.197, umbrella 0.283 to 0.176, house 0.173 to 0.107) and rose a little on two (bee 0.804 to 0.81, rainbow
0.426 to 0.431, with its mean edge distance up from 0.063 to 0.072: the cause was not found; it is not the
direction given to lines that end). `test/departures.test.mjs` checks the sails' tips, the umbrella's sliver and
the owl's ear tufts against the sources' own points.

The measuring tool changed in two places with this, because the fit now puts corners where it had none:

- A source line that turns at a junction (a sail's tip touching the mast) is not one that runs through it. The
  tool read a place a step along from the tip as straight and reported a 45 degree bend at every such tip.
- The point of a sliver, where the fit's line turns straight back (over 170 degrees), is two edges meeting and not
  a kink on a smooth edge; off and missed judge it. Without this the two tips of the umbrella's sliver and the
  owl's two long ones count as kinks. The umbrella's sit 1.4 px either side of where its arcs touch (the strip is
  under 0.08 px wide between them).

## Detection settings (branch `detect-settings`)

The Source tab's Detection group (`src/detect.js`: defaults, ranges, what a working file keeps, the tracer's options).
At the defaults every result is exactly as before (the fixtures are unchanged; `test/detect.test.mjs` and the UI test
check Reset gives the recorded SVG byte for byte).

| setting | default | where it acts | a change does |
|---|---|---|---|
| fit tolerance | 2.5 x noise | `Shape.settle` (was the constant `SETTLE`), sent to workers in the job | refit every outline (kept pieces reused: `table(cut)` at the new cutoff) |
| largest corner rounding | 2.5% of the drawing's longer side (was 12 px; *Corners by the drawing's size*) | `bends(p, open, rmax)` and the acceptance in `junctions(..., rmax)` | corners found again (`model.js setCorner`, `regionmodel.js setRegionCorner`), refit the outlines whose corners changed |
| minimum detail (smallest shape kept) | the image's own | ink: `trace()` option `speckArea` (px of area; default `minArea` x height², as before); regions: `traceRegions` `speckArea` (default 6 px, the specks merged into the color around them) | trace again |
| color tolerance | 28 | `regions.js palette(..., merge)` through `partitionSteps` (regions only; the row is hidden for one ink) | trace again |
| simplify | off | `traceImage` option `simplify: { areas, colors }` -> `partitionSteps(..., simplify)` -> `trace/simplify.js` (regions only) | trace again |
| areas, colors (with simplify) | the picture's own (null) | `simplifySteps` `want.areas`, `want.colors` | trace again (the smoothing, the first cut and the order of joins are kept for the last picture) |

- Minimum detail (the smallest shape kept; `speck` in the code) is shown in px across: the side of a square of the same area (the cat's default is 4.7 px:
  22.4 px of area). Stepping or typing within half a step of the default gives the default itself (null), so the
  default behaviour is kept exactly.
- **Corner rounding over 12.** `bends()` only looks at stretches up to 15 samples, too short to hold a wider rounding,
  so for rmax over the default larger scales (20, 27, 36...) are added until one holds a right angle of radius rmax
  (`bendScales`). A rounding that wide on a pixel grid often contains a short straight run (its 45 degree part); for a
  bend found at those scales, a straight run shorter than the bend's own stretch does not hide it and does not pair
  with its neighbours as a corner (`swallowed`). At rmax 12 or less neither applies. The rounded square (radius 14) in
  `shapes.png` gets its 4 corners from 20 px; the square of radius 22 in `hole.png` needs 25.
- **What is kept.** Fit tolerance: every choice (it is a refit). Corner rounding: corners you switched go to the new
  corner within 6 samples (`detect.js mapCorners`); those with no corner left are counted and the page says so. Trace
  again, ink: the outlines are the same, so every choice carries shape by shape (`carryInk`); a shape that became, or
  stopped being, too small starts as found, and the page says how many. Regions: if the regions come out the same
  (count, area within 2%, box within 1.5 px) every choice carries over (line choices too when the edges are the same);
  otherwise only the export options, and the page says what was reset (`carryRegions`).
- **The page.** Changes apply 350 ms after the last step (`detectSoon`). A refit goes through the usual fitting run (a
  change during it joins it and restarts the outlines it touches), with progress and Stop. A trace again runs in
  slices while the old shapes stay shown; a newer change that needs a trace starts it over; Stop cancels it and puts
  the settings back; a fit or corner change made meanwhile is applied when it is done. Hooks: `window.__detect()`,
  `window.__settled()`, `window.__choices()`, `window.__timing.detect`.
- **Kept** in the working file as `detect` (only the settings not at their default; absent means defaults; no version
  change) and in the browser's autosave (read before tracing). `cli.mjs`: `--fit-tolerance`, `--corner-rounding`,
  `--smallest`, `--color-tolerance`, over a working file's own.
- The lower limit for − (`CEIL`, 5x the noise floor, RMS) is unchanged and not a setting.

Measured (Node, one core, `tools/measure/detect.mjs`; largest miss = the largest of every outline's best fit):

| | fit 2.0 | fit 2.5 | fit 3.0 |
|---|---|---|---|
| cat points / largest miss (limit) | 449 / 0.393 px (0.323) | 427 / 0.404 px (0.404) | 417 / 0.473 px (0.485) |
| bee points / largest miss (limit) | 327 / 0.294 px (0.294) | 287 / 0.367 px (0.368) | 259 / 0.440 px (0.441) |

At 2.0 the cat's K (shape 15) cannot get within 0.323 px with its 23 structural points, so the rule raises its
limit to 0.428 px (two 15% steps); every other outline is within 0.323 px. Corners: cat 163 / 167 / 167 at 8 / 12 /
20 px; bee 16 / 19 / 21.

Headless Chrome on this machine, 2 workers (page time from applying the change to fitted; plus the 350 ms wait):
fit tolerance 0.7-1.2 s on the cat, 0.7-0.8 s on the bee; corner rounding 0.25-0.3 s on the cat, 0.06 s on the bee;
trace again 9.3-9.6 s on the cat (trace 4.5 s, fit 5 s), 4.9-7.0 s on the bee.

## Cut-outs

Before this branch, a cut-out (ink: a shape inside another with no fill, written into its parent's path as a hole)
had a row of its own with a drag handle. Dragging it moved the row anywhere in the list and changed its layer number,
but the SVG did not change at all (the hole stays in the parent's path). If it was given a color afterwards it was
painted at that remembered layer: dragged below its parent first, it was painted under the now solid parent and could
not be seen. A nested shape with a color was painted at its own layer, not above its parent by rule (only ties go by
depth); initially its layer is its depth, so it starts above.

Now (`app.js innerOf`, `isCut`, `rowOrder`, `liftOut`; regions `holeParents`): a cut-out is listed indented under the
shape it is in, with no handle (it moves with that shape; the parent's handle drags the group), still with its
checkbox, swatch and eye, and can be selected and have its points and corners changed. In Fill, a shape inside another
gets a "Cut out" button (no fill) instead of the checker block; others get "No fill". A color makes it a layer of its
own (a top-level row); if it is not painted above the shape it is in, it is placed right above it. "Cut out" nests it
again. Drag and arrow keys work over the rows with a handle (`tops()`).

Regions: a region or your shape sits in a hole of another when its one outer loop is exactly an inner loop of the
other's outline (a shown one first, then your shape, then the smallest, when several have that hole). Only those are
offered "Cut out" and nested when unfilled. Every object is painted solid (`regionmodel.js drawnLoops`, run by
`compute`, which sets `o.drawn`): a hole is in the outer object's outline, lines, points, path and traced outline
(`dense`) only while what sits in it is a cut-out (shown, no fill), so the hole shows what is behind. While it is
filled, the outer object is drawn without that loop and the inner one is painted over it (asked by the owner: the
color detector suggests each shape painted solid, and you choose what to cut out); hidden, the outer one stays solid.
A hole with no object in it (the background) stays a hole; a hole cut into several regions is not matched and also
stays (only an exact one-object match counts, as for nesting). A fill change in the regions model calls `recompute()`
(`colorsChanged`), since the outer object's lines change. On the bee that is regions 10
and 11 (in 17) and 16 (in 23), all filled at the start, so nothing is nested until you choose Cut out; in
`shapes.png` the transparent region 1 in region 5 is nested from the start. Regions with no fill elsewhere (not
exactly a hole of one object) keep a plain "No fill" and stay top-level rows.

## Type scale and layer list

Four font sizes, as CSS variables (`--fs-s` 12, `--fs-m` 14, `--fs-l` 16, `--fs-xl` 20 px) in `app.css` and the
guide: small labels, notes, tags and the opacity number on a color block; body, controls and the panels' tabs (form
controls too, which otherwise keep the browser's 13.33 px; dockview's own 13 px is set to `--fs-m`); the target
selector, the point count, % match and the Export readouts; the title. The Points group is − count +,
with % match and Best fit below. The layer list is top layer first (as Photoshop, Illustrator, Figma and Inkscape list
layers) with "Top" and "Bottom" at its ends.

## Workers

The page fits in Web Workers when it can: a pool of min(hardwareConcurrency, 4), started from the bundled source of
`src/fitworker-entry.js` (the build inlines it as `window.__WORKER_SRC`) through a Blob URL, which works from
`file://`. A worker gets the outline's page data, its choices and the pieces already kept, fits every piece the
table needs (and the deeper tables for the counts below best fit: op `'lower'`), and sends the pieces back with progress on the
way; the page puts them into its own fitter and builds and solves there, finding every piece already fitted. Same
code and numbers, so the result is identical with and without workers (`test/workers.test.mjs`; in Chrome the
SVGs match too, `tools/measure/timing.py`). If a Worker cannot be made (or fails), fitting falls back to the
page's own slices. `#noworkers` in the URL forces that. Stop terminates the busy workers and starts new ones.

The old page never had a click handler on the circle/ellipse button ("Write as a circle" / "Fit with
curves instead"). The new page has one. The old page also did not save choices to the browser right
after fitting; neither does the new one, so shapes left unfitted by Stop are not remembered as hidden.

## The page

`src/app.js`, one file, in sections: opening and tracing; fitting (`fitShapes`: workers or slices, one run at a
time, changes join the running one); the background pass for counts below best fit (`lowerStart`, `lowerKick`,
`lowerStep`: it only runs when no fitting run is going, uses the same workers, and is restarted from `finish()`);
the canvas (drawing, picking, pointers); the panel; the Shapes tab; the Export tab; hooks.

- **Frames** (`src/ui/dock.js`, see "Libraries"). The artwork (`#stage`) and the three panes are dockview panels. The
  panes keep their ids; while a pane's tab is not in front it waits in a hidden element in the document (the
  renderer's `onHide`/`onShow` move it), so `getElementById` always finds its controls and a tab keeps its scroll
  position. Before an image is open, Shapes and Export show a short note instead of their groups (`.app.open`).
  `setTab(t)` is `dock.show(t)`. A pane wider than 700 px shows its groups side by side (a container query).
- **Fit and zoom.** `fitView()` with no target frames the box around every shape shown (`boxOf`; the whole image
  if none is), with 30 px to spare: Fit, double-click, Zoom all and opening an image. Zoom to shape frames the box
  around the selection, at most 10x.
- **Sheets** (full-frame views: the target list `#listSheet`, the colors editor `#colors`). A `.sheet` is a child of
  its pane, so it moves with the pane when dockview parks and shows it. `openSheet(id, opener)` keeps the panel's
  scroll position and the opener, adds `.on` to the sheet and `.sheeting` to the pane: the pane's other children are
  hidden, the pane becomes a column the height of the frame, and the panel body stops scrolling
  (`.panelbody:has(> .pane.sheeting)`), so the sheet's `.shead` (title, buttons, Done) stays put and only its `.sbody`
  scrolls. `closeSheet(id)` undoes it, scrolls the panel back and returns the focus. Esc closes the sheet in the
  panel in front (`frontSheet`), even from a field in it. Picking a row's body in the list closes it (a choice made);
  ticking, the eye and dragging keep it open. The colors editor used to be a modal `<dialog>`; the guide overlay
  still is one. Choices as text (a fold in Export) was removed: the working file carries the same choices with the
  image.
- **The canvas follows its frame.** A `ResizeObserver` on the stage sizes the canvas to the frame times the device
  pixel ratio and moves the view by half the change, so the picture keeps its centre; a 0 x 0 size (the stage
  parked for a moment while dockview rebuilds a layout) is ignored.
- **Targets.** `targets` is a Set of `ALL`, `BG` or shape/region objects; `sel` is the one object when exactly one is
  selected (corner marks, − and +, % match, the picked line). Corners, Fill and Best fit act on every target (All:
  every shape); − and + only on `sel` (regions: the picked line, `selLine`). Clicking the artwork selects one.
- **Layers.** The list is paint order reversed, built as blocks: a layer's row and the cut-outs nested under it
  (`.lblock`), so the parent and its cut-outs drag as one and no gap between them is offered. Dragging is
  `src/ui/layerdrag.js` (dnd-kit, below); the drop calls `moveLayer(o, to)`, as do the arrow keys on a focused handle:
  the moved shape's `z` goes between its new neighbours' (or every layer is numbered when the neighbours tie), then the
  distinct `z` values are renumbered keeping ties, because the ink SVG writes shapes that share a layer, depth and
  color as one path (so an untouched file stays byte for byte the same). Cut-out shapes (holes) are listed too:
  they are part of their parent's path unless they get a fill of their own. While a drag is on, the list is not drawn
  again (`listDirty`); it is when the drag ends. A nested row has no handle column; its elbow (`::before`, and
  `::after` to carry the line on past it to a later sibling) is drawn in `--ink`, the muted line color.
- **Pointers on the artwork.** A map of active pointers: one pointer drags (pans) or clicks; a second starts a
  pinch, which zooms about the midpoint and keeps the artwork point under it under the moving midpoint (so two
  fingers also pan); no click fires until every finger is up. A trackpad pinch arrives as `wheel` with `ctrlKey`
  (more gain than the scroll wheel); Safari's `gesture*` events are handled too.
- **Guide.** The Guide link opens `guide.html` in a new tab; a single-file build opens its embedded copy from a
  Blob; if `window.open` returns nothing, the guide shows in a dialog (an iframe).
- **Groups.** Source: Vector Tracer file (Open working file, `workNote`), Image, Show, Detection. Export: Vector Tracer
  file (Save working file), Canvas (frame, square, padding, close seams), SVG export (stats, the
  SVG-only options, Copy / Save SVG, size), Image export. A group's button is in a `.foot` row, its last child
  (the UI test checks it). Close seams went to Canvas, not SVG export, because the image is drawn from the same SVG
  and seams show in it too; decimals, minify, ids, title and the inherited color do not reach the image.
- **Image export** (`src/raster.js` for the numbers, `imageOf()` in app.js for the drawing). The settings live in
  the export options as `X.raster` (`readRaster` validates; absent = defaults), so the working file, the browser
  autosave, and `carryInk` / `carryRegions` carry them with no extra code; `svgText` and
  `svgRegions` never read them, so no SVG changes. `rasterBox` gives the box (null w / h: the frame's own size;
  with `match`, h follows w), `placeArt` the artwork's place (fit, centred, margin = % of the limiting side,
  taken off every side), `rasterSvg` rewrites the root's `viewBox`/`width`/`height` so the SVG *is* the whole
  image at W x H: drawn at its own size into a W x H canvas (after a fillRect for JPG or a chosen color) it is
  rasterized at the target size, never a scaled bitmap. The SVG drawn is written with prec 2, no minify, no ids, no
  title and no inherited color (the real color). Which formats the browser can write is found once with
  `toDataURL` on a 1 x 1 canvas; `toBlob` is checked again (a blob of another type is an error). Sizes are
  clamped to 8..8192 per side; with `match` both sides shrink together.
- **Product name.** `src/name.js` `APP_NAME`; `build.mjs` replaces `%APP_NAME%` in `src/index.html` and
  `src/guide.html` (`named()`), and app.js uses it for the document title and the working file's name
  (`<stem> Vector Tracer.json`). Served from `src/` without a build, app.js replaces the tokens in the page itself;
  the raw guide then shows `%APP_NAME%`.

## Libraries (branch `helper-libs`)

Until this branch the project had no dependencies. The owner asked for the panel and drag libraries of their other
project, mind-meld (React: `dockview-react` 8.11.1, `@dnd-kit/react` 0.5.3). This page is plain JavaScript, so it uses
their framework-free cores: **dockview-core 8.11.1** and **@dnd-kit/dom 0.5.3** (and `@dnd-kit/abstract` 0.5.3 for the
vertical-axis modifier), pinned exactly; `overrides` keep `@dnd-kit/{abstract,collision,geometry,state}` at 0.5.3 as
in mind-meld's lockfile. All MIT (`THIRD-PARTY.md`). `@headless-tree/core` was not added: the layer list is one level
of nesting with a fixed rule (cut-outs under the shape they are in), which the blocks below cover without a tree model.
Only page code (`src/app.js`, `src/ui/`) imports them; `test/build.test.mjs` walks the imports of the command line,
the worker and every Node test and fails on any package import, so `node --test` and `node cli.mjs` run without
`node_modules` (checked by moving `node_modules` aside: all pass, the two build tests skip).

- **dockview** (`src/ui/dock.js`). `createDockview` with a theme of our own (`dv-theme-app`: dockview's variables set
  from the page's `--surface-*`, `--text-*`, `--border`, `--series-1`, so light and dark follow the page; tabs at
  `--fs-m`, 36 px), a tab renderer that is just the title (no close button), no context menu, no floating groups (and
  no popout windows: never called). The artwork's group has its header hidden and `locked = true` (splits around it
  only, never a tab in it) and a minimum of 40% of the dock each way (`setConstraints` with functions), so it stays
  the largest. Delete or Backspace on a tab (dockview's close keys) is swallowed; if a panel were removed anyway the
  starting layout is rebuilt. The layout is saved on every change as `api.toJSON()` in `vector-tracer:layout` and
  restored with `fromJSON` (a layout that does not hold exactly the four panels, or fails to load, is dropped).
  Without one, the old `vector-tracer:panel` anchor (right, left, bottom) picks the side of the starting layout once,
  and is removed. Under 700 px wide (`NARROW`) the layout is built fixed (artwork over the panels' tabs) with
  `disableDnd`, and nothing is saved; going wide again restores the saved layout. Tabs are dockview's: `role=tab`,
  roving tabindex, arrow keys, Enter. dockview's mouse drags are HTML5 drag and drop (`dndStrategy` 'auto'; touch and
  pen use pointer events); the stage's own file drop now ignores drags that carry no files.
  dockview's stylesheet only ships inside its standalone build (`dist/dockview-core.js`, as a string it injects); the
  module build the page bundles has none, so `build.mjs dockviewCss()` reads it from there, minifies it and inlines it
  before `app.css`. Content renderer `onHide`/`onShow` park and return each pane (see "The page").
- **dnd-kit** (`src/ui/layerdrag.js`, `src/ui/drag.js`). A `DragDropManager` with mind-meld's `DRAG_SENSORS` (mouse:
  start after 5 px, so a click on a handle stays a click; touch: hold 250 ms within 5 px; keyboard), the default
  plugins with `Feedback` (the block itself is lifted, a hidden placeholder keeps its place; no drop animation, since
  the list is redrawn in its new order), `AutoScroller` (the list scrolls near its edges), `Accessibility` (our
  announcements and instructions) and `RestrictToVerticalAxis`. Each block is a `Draggable` with its row's handle;
  there are no droppables: the gap is worked out from the pointer against the middles of the other blocks (dnd-kit's
  collision detection answers "which item", not "which gap"), and a 2 px line in `--series-1` (with a ring at its
  start, like a text caret's) is placed in that gap; none is shown where the block already is. With the keyboard
  (Space or Enter picks up) the sensor's moves are prevented and each arrow moves the line one gap; Space or Enter
  drops, Escape cancels, and the handle keeps the focus. Arrow keys alone on a handle still move one layer at once.

## Build

`build.mjs` bundles `src/app.js` and `src/fitworker-entry.js` with esbuild (`buildSync`, IIFE, minified, es2022)
and inlines the page script, dockview's stylesheet, `app.css`, the worker's source and the guide into `index.html`
as classic scripts (so it works from `file://` and as one file with no siblings). esbuild is loaded only when a
build is made (`createRequire`), so importing nothing else from it needs `node_modules`. The worker bundle must
contain no library (the build fails otherwise). Licence notices: esbuild's metafile lists every bundled file; the
packages they come from are read (name, version, licence, the licence file) and written as a `/*! ... */` comment at
the top of the page script. Minifying does not change the numbers: the page's SVGs are byte for byte the recorded
cat and, for the bee, what `node cli.mjs export` writes (both checked in the UI test).

Sizes (bytes; gzip -9 in brackets), before this branch -> now:

| file | `main` | `helper-libs` |
|---|---|---|
| `dist/index.html` | 417,527 (130,260) | 873,066 (223,160) |
| `dist/cat.html` | 2,531,420 (1,707,902) | 2,986,959 (1,799,712) |
| `dist/bee.html` | 454,744 (159,565) | 910,283 (252,567) |

The libraries are the difference: dockview-core is about 381 KB of minified script (it has little to tree-shake: the
dock component pulls in most of it), dnd-kit with its signals about 95 KB, dockview's stylesheet about 110 KB
minified; minifying the page's own code with esbuild saved about 20 KB. Page load (headless Chrome, median of 5,
`loadEventEnd`): `index.html` 74 -> 128 ms, `cat.html` 192 -> 237 ms (about 35 ms more script to parse and run).

`--image` / `--work` embed a file as `window.__PRELOAD = { name, type, data (base64), work }`; the page
opens it on load. Every build carries the guide as `window.__GUIDE` (and `window.__SINGLE` for `--image`/`--work`
builds, whose Guide button then opens it from a Blob), and writes `src/guide.html` next to the output.
Hooks for tests: `window.__ready` (true once fitting is done, false while refitting), `window.__lowered` (every
outline has its counts below best fit), `window.__timing` ({trace, fit, lower, join} ms), `window.__svg()` (the SVG
as exported), `window.__image()` (the image Save image makes: size, type, W, H), `window.__raster()` (the image settings, the box
and the artwork's place), `window.__canWrite()` (formats the browser can write), `window.__marks()` (screen positions of the
corner diamonds), `window.__outlinePoint()` (a point on the selected outline), `window.__objs()` (every shape or
region: name, hidden, z, fill, corners and how they are drawn, points, best fit, lowest count), `window.__layers()`
(names, top layer first), `window.__targets()`, `window.__view()`, `window.__workers()`, and for regions
`window.__lines()` (the selected object's lines, a screen point on each), `window.__regionPoint(r)` (a screen point
inside region r), `window.__regionAt(x, y)`. `window.__noPopups = true` makes the Guide show over the page.

## Working file

Pins are gone from the page. Files that have them still open: the pins are left out, and the page says how many
(`model.js pinsIn`); new files do not write them. The fitter still supports pins (`refit.test.mjs` uses them).

Version 2 (ink images): the choices as before (`image`, `shapes`, `offset`, `pins` (no longer written), `corners`,
`background`, `hidden`, `curves`, `colors`, `opacity`, `fill`, `order`, `export`) plus
`format: "vector-tracer working file"`, `version: 2` and `imageFile: { name, type, data (base64 of the
original file bytes) }`. Opening one needs nothing else. Both versions keep the image export settings in `export.raster` (`{ format, w, h, match,
margin, solid, bg, quality }`, see `src/raster.js`); a file without them gets the defaults, and the version numbers
did not change (an older page ignores the key). A file without `imageFile` (the old format, also
legacy keys `points` and `dropped`) applies to the image that is open, if its shape count matches.

Version 3 (multi-color images, `model: "regions"`): `regions` (count), `background`, `colors`, `opacity`,
`hidden` (region numbers), `fill` (per region), `yourShapes` ([{ n, members (region numbers), fill, hidden }]),
`order` (paint order, bottom first: `r<number>` and `s<n>`), `lines` ({ key: { offset, corners ('s'/'r' per
corner), pins (sample indices), curves } }) and `export` (with `seams`). A line's key is its edges in the
planar map with directions, in its canonical direction (`o:12+.13-` open, `c:7+` a closed loop); the edge
numbers are the planar map's own, so they are stable for the same image. Line choices are kept for lines not
shown at the moment too, so hiding and showing again brings them back. A version 1 or 2 file for a multi-color
image (the old stacked shapes) cannot map onto regions: its colors (when the palette has the same size) and
export options apply, and the page says what was not carried over.

The browser keeps choices per image in `localStorage` under `vector-tracer:<hash of the decoded pixels>` (ink) or
`vector-tracer:r:<hash>` (regions); the image itself is never stored there.

## Tests

- `node --test` runs `test/*.test.mjs` (about 3.5 minutes on 2 cores; `fit.test.mjs` fits all three images; no
  `npm install` needed):
  - `opencv.test.mjs`: the OpenCV ports on random cases recorded from OpenCV (`fixtures/opencv.json.gz`)
  - `png.test.mjs`: decoded pixels against Pillow's (sha256)
  - `trace.test.mjs`: every field of every traced shape against the Python page data, for the three
    images and for the bee traced as dark ink on a light ground (a path none of them takes on its own); junctions
    against Python with bends off, and against `fixtures/<image>.junctions.json.gz` with bends on
  - `planar.test.mjs`: label map, regions, vertices and edges against `planar.py`
  - `fit.test.mjs`: pixels to best-fit SVG, byte for byte the recorded SVG (the multi-color images through
    the old stacked path, which the page no longer uses: it pins the fitter and the tracer)
  - `workers.test.mjs`: a fit done through `runJob` (what a worker runs) gives the same table and outlines as a
    fit on the page, also two counts below best fit; fitting is deterministic
  - `refit.test.mjs`: a refit after a switched corner or an added pin (reusing pieces) is identical to a fresh fit
  - `tips.test.mjs`: drawn corners and thin tips become meeting points at the source's own points (compass, key,
    airplane, gear), corners drawn rounded do not (the bee's stripe ends, the airplane's tail tips), and a divided
    edge's parts carry the corner and the direction they leave it in
  - `departures.test.mjs`: slivers between edges that leave a meeting point close together are carried on to where
    they close (the sailboat's sails on its mast, the umbrella's band under its pole, the owl's ear tufts)
  - `soft.test.mjs`: pictures with compression noise (black rings on white with a fixed noise beside every edge,
    made in the test): every ring 3 px wide is found in its own color, 4 px rings trace without the tip-reading
    error, a clean drawing is labelled the same with the noise test as without, and a picture with almost no flat
    pixel still gets its colors
  - `simplify.test.mjs`: the optional step for photographs, on a shaded ball and a flat square with grain (made in
    the test): smoothing keeps a border and evens the grain; bands without the step and three areas with it; more
    areas only ever divide the ones there and stepping back gives the same cut; colors reduced to a number; off
    unless asked for
  - `regions.test.mjs`: the regions model on the bee and `split`, `three`, `stripe`, `hole` (made by drawing at 8x
    and box-filtering down): shared lines identical (reversed) in both neighbours' exported path data, every
    outline closed, joining the split disc gives the circle, each stripe edge crosses a bee wing's outline at one
    meeting point, which stays when the wing is joined, and the wing runs smoothly through it, the two lenses
    under the wing edges are regions between two crossings each and the six shallow crossings are within 1 px of
    the source drawing's, through lines have no kink (under 1 degree)
    and corners are corners (over 20 degrees), working file v3 round trip and the note for an old file
  - `workfile.test.mjs` as before
  - `truth.test.mjs`: for the bee and the ten Twemoji drawings (`test/images/SOURCES.md`), the source drawing
    painted through its map is the image (so the map and the reading are right) and the junctions and corners read
    from it are as recorded, then the best fit scored against the drawing's edges and the picture
    (`tools/measure/truth.mjs`; see *Measured against the source drawing*), each figure held where it stands
    (about 2.5 minutes: it traces and fits all eleven)
  - `sizes.test.mjs`: four of the source drawings (airplane, house, owl, umbrella) drawn at 0.75, 1 and 1.5 times
    their size, and at their size moved by part of a pixel and mirrored, each traced and scored against the source
    (`tools/measure/sizes.mjs`; see *The same drawing at several sizes*): the findings in each view and the
    features lost, never found, or found differently when moved or mirrored, held where they stand (about 2
    minutes)
  - `build.test.mjs`: the build is one file with nothing loaded from elsewhere, dockview's stylesheet inlined, every
    bundled library's licence notice in it, a worker with no library in it (skipped, saying why, without esbuild);
    and, without anything installed, that the command line, the worker and every Node test import no package
  - `detect.test.mjs`: the detection settings: defaults and clamping, each setting's effect (fit tolerance 2 on the
    cat: at least as many points, every miss within 2x noise but where the rule raises it; corner rounding 20 finds
    the rounded square's corners in `shapes.png`; smallest shape and color tolerance traced again), a change on a
    fitted model identical to fitting with it from the start, choices carried over, regions in holes, the working
    file and the command line
- `python3 test/browser/ui_test.py` drives the built page in headless Chrome (Python Playwright, Chrome
  at `/usr/bin/google-chrome` or `--chrome PATH`). Build `dist/index.html`, `dist/cat.html` and `dist/bee.html`
  first. About 11 minutes (it also changes each detection setting, checks cut-out nesting and that only the four font
  sizes are used, docks panels left and at the bottom, drags a divider, reloads, resets, narrows the window, and
  checks after each that the canvas is sharp, Fit centres the image and a click still selects; `--no-shots` skips the
  36 screenshots of every tab of the cat and the bee, light and dark, desktop, phone and panels at the bottom; the
  few of docking, a layer drag in progress, the nested cut-outs and the opacity number are always taken).
  Screenshots land in `/tmp/vector-tracer-ui/`. Touch drags and pinches are synthetic PointerEvents
  (`pointerType: 'touch'`, `isPrimary` for the first finger, which dnd-kit requires) dispatched in the page; a
  layer's touch drag waits 300 ms after the finger goes down (the hold). A trackpad pinch is a WheelEvent with
  `ctrlKey`. Panel tabs are dragged with the real mouse (Chrome runs dockview's HTML5 drag and drop under
  Playwright). Hooks: `window.__dock()` (narrow, the panels in each group, which is in front, each group's box),
  `window.__art()` (the artwork's size).
- `tools/measure/seams.mjs` + `seams.py` (seams between touching colors, rsvg and Chrome at 1x and 2x),
  `tools/measure/accuracy.py` (rendered SVG against the source), `tools/measure/truth.mjs` (a trace against the
  drawing it was rendered from) and `tools/measure/sizes.mjs` (the same at several sizes; about 10 minutes for
  `--all`) are measurements; only the last two have tests.
- `python3 reference/make_fixtures.py [--svg]` regenerates the fixtures from the Python reference
  (`--svg` drives the old page to capture its SVGs). The test images are in `test/images/` (`cat.png` is
  the No-Kill Cat Collective logo, `bee.png` an opaque multi-color icon, `shapes.png` synthetic).

## Parity with the Python reference (measured)

For all three test images (cat: 34 shapes, ink path; bee: 37 shapes, regions path with a background;
test shapes: 5 shapes, regions path), and for the bee forced through the dark-ink path (11 shapes), every
field of the page data is identical: number and order of
shapes, palette, background, canvas size, and per shape every outline sample (px x100), corner,
candidate, straight run, ellipse, nesting, fill, stacking and junction field. Two exceptions, neither of
which reaches the fitter's output:

- **Noise floor**: within 4e-14 relative (cat 2.47e-14, test shapes 1.61e-14, bee 2.2e-15, bee as dark
  ink 3.6e-14). The noise
  floor is built from cubic Bezier fits whose numpy code computes `t**3`; numpy here uses its own AVX-512
  (SVML) `pow`, which is not correctly rounded, and the port uses a correctly rounded cube. The Python
  result itself depends on the CPU, so there is no single "right" value to match. The SVGs are identical.
- **Signed zeros**: 7 line-direction components in the cat are `-0` here and `0` in Python (the principal
  direction is computed from a 2x2 covariance instead of an SVD). JSON writes both as `0`.

End to end, until the best-fit rule changed (tag `regions-done` and before), the best-fit SVGs for the three
images were byte-identical to the old page's (cat 414 points, bee 480, test shapes 16), in Node and in headless
Chrome, and an old choices-only working file gave the same SVG as the old page. Since then the fixtures are this
code's own (cat 403, bee stacked 452, test shapes 17).

### Things that had to be exactly right (and why)

- **Rounding ties.** Smoothed samples are rounded to 0.01 px, and many land exactly on x.xx5 (the
  resampled points sit on a 1/8 px grid). So the smoothing must reproduce numpy's convolution exactly:
  a plain left-to-right sum, and the Gaussian taps must be glibc's `exp` values (V8's `Math.exp` differs
  in the last bit for two of the five taps; they are pinned in `prep.js`).
- **Contour start points.** Sample indices are used everywhere (corners, candidates, junctions, pins in
  saved working files), so the border follower reproduces OpenCV's start pixel, direction and output
  order exactly. OpenCV 5 pads the image instead of clearing its edge pixels as 4.x did.
- **Connected component order** decides region stacking ties: 8-connected labels follow OpenCV's
  block-based scan (2x2 blocks, block rows top to bottom), 4-connected ones raster order.
- **Summation order** in numpy: `sum()` is pairwise (`num.js npSum`); reductions over the last axis of
  length 2-4 are sequential; numpy's `hypot` is glibc's (ported bit-exactly in `num.js`).
- **OpenCV float arithmetic** (this reference build: OpenCV 5.0.0 with AVX-512 dispatch and IPP): the
  float bicubic upscale is exact when the vertical pass is two fused multiply-adds added together; the
  float Gaussian is exact with a fused row pass and a symmetric fused column pass. Both differ by one
  float32 rounding in a band at the image border (OpenCV's border code sums in another order); in use
  that band is always the crop's empty margin. The 8-bit paths are exact everywhere.
- **Line directions.** A straight run's ends are trimmed where the outline leaves it by 0.15 px, and on
  runs along the image border samples sit exactly 0.15 px off. The direction must have a cross component
  as tiny as numpy's SVD gives (about 1e-32), not the 6e-17 an angle through cos/sin leaves, or the trim
  stops a sample early and the run misses its corner. `prep.js principal()` takes the eigenvector form.
- **Python's `round(x, n)`** rounds the exact binary value (so `round(2.675, 2)` is 2.67), unlike numpy's
  `round`; both are used in the reference and both are reproduced.

### Where exactness could still break

- Images whose blurred mask has values within a float32 rounding of the 128 threshold (the cat has 3
  values within 1e-3 of it; none is that close).
- A different reference build (another OpenCV version or CPU) would itself give slightly different
  float results; the fixtures are what this machine's reference produced.
- Non-PNG images go through the browser's decoder (`createImageBitmap` with `premultiplyAlpha: 'none'`,
  `colorSpaceConversion: 'none'`, then a 2D canvas). Opaque images are exact to the decoder; pixels with
  partial alpha can lose precision because canvas storage is premultiplied. JPEG decoders also differ
  slightly between browsers and Pillow. PNGs are decoded in JS precisely to avoid this.

## Performance (headless Chrome on this 2-core machine)

| image | trace | fit | corner switch | 3 x − below best fit | best-fit points |
|---|---|---|---|---|---|
| cat, before the regions work | 3.7 s | 19.8 s | seconds (blocking) | instant | 414 |
| cat, `regions-done` | 4.4 s | 23.4 s | 0.1 s | 0.4 s | 414 |
| cat, now, 2 workers | 4.2 s | 5.8 s | 0.08 s | 1.4 s | 403 |
| cat, now, no workers | 4.2 s | 9.4 s | 0.07 s | 1.5 s | 403 |
| bee, stacked (before regions) | 2.3 s | 19.5 s | | | 480 |
| bee, regions, `regions-done` | 4.9 s | 6.1 s | 0.1 s | 0.35 s | 291 |
| bee, regions, now, 2 workers | 4.7 s | 2.3 s | 0.09 s | 0.8 s | 276 |
| bee, regions, now, no workers | 4.6 s | 3.6 s | 0.1 s | 0.8 s | 276 |
| cat, `ui-tabs`, 2 workers | 4.5 s | 5.4 s (+ 8.4 s lower counts, in the background) | 0.18 s | 0.27 s | 427 |
| cat, `ui-tabs`, no workers | 4.5 s | 8.9 s (+ 10.9 s) | 0.14 s | 0.24 s | 427 |
| bee, `ui-tabs`, 2 workers | 4.7 s | 2.2 s (+ 1.1 s) | 0.11 s | 0.19 s | 287 |
| bee, `ui-tabs`, no workers | 4.7 s | 3.4 s (+ 1.9 s) | 0.11 s | 0.20 s | 287 |
| cat, `helper-libs`, 2 workers (5 runs, alternating with `main`: median trace 4.62 s vs 4.52 s) | 4.4-5.1 s | 4.7-5.4 s (`main` 4.9-5.8 s) | | | 427 |
| bee, `helper-libs`, 2 workers | 4.9-5.8 s | 1.9-2.3 s | | | 287 |

Bee points are the points in the SVG (a line two regions share counts twice). On `ui-tabs` the − steps are timed
after the background pass for the counts below best fit (before it, − worked them out when asked). The cat's
corner switch is on its biggest outline with corners, which is now the frame (it had no switchable corner
on its right foot before). Joining the bee's left wing (five
regions) and refitting the new lines takes about 0.3 s; tracing the regions is longer than tracing ink because the
map is cut at 4x for every region. Timings from `tools/measure/timing.py` on this 2-core machine.

Tracing runs in slices on the main thread (a Worker would not load from `file://` in the single-file
build); the longest single slice of tracing the cat is about 0.35 s (in Chrome). What made the trace fast enough: binary
morphology on 0/1 masks, and the float blur skipping windows whose inputs are all the same value (their
result is the same value for every such window, so it is computed once; results are unchanged). Images
with more pixels than 4096 x 4096 are refused (tracing works at 4x).

## The regions model

`src/regionmodel.js`. The owner's decisions, and how they are met:

- **Regions are building blocks and stay as generated.** `planar.js` gives regions, edges (crack polylines at
  4x, so 0.25 px steps) and vertices. Nothing is combined. Edges no longer than 2.5 px whose ends are within
  1.5 px are dropped and their ends merged into one meeting point (a crossing of two lines comes out of the
  label map as two vertices under a pixel apart). A crossing the blend smeared further (two vertices up to 4 px
  apart, each with two other lines) is merged too when its four lines pair up into two curves crossing at 20
  degrees or more (`mergeCrossings`, below). Each region's outline is a set of loops of half-edges with the
  region on the left (`cycles`; where a region touches itself at a point, the sharpest left turn is taken).
- **Shared boundaries match.** `compute(M)` works out what is shown: an edge is active if it is on the outline of a
  visible region or shape (the background is a rectangle and has no outline). A vertex with three or more active
  edges is an anchor; with two it dissolves, unless it is a drawn corner (`R.corners`, src/trace/tips.js), which
  stays an anchor between its two lines. A line (stretch) is a maximal run of active edges between anchors,
  or a closed loop. Its canonical direction is the smaller of its two edge sequences; it is prepared once
  (`prepareOpen`, or `prepare` for a loop) and fitted once, and an outline that runs it the other way reverses
  the fitted pieces exactly (`partSegs`), so the numbers in the two paths are the same.
- **Corners where lines meet; smooth through.** Which lines continue each other is read once, when the image is
  traced (`runThrough`, `src/trace/crossings.js`), past the blend: the pixels at a meeting point mix three or four
  colors, so the traced edges bend there for a pixel or two (more where curves meet at a shallow angle). Each line
  is read from 2 px out to 12 px from the point (8 or 6 if the line turns a corner sooner: the first reach over
  which a straight line, or else a quadratic, stays within 0.3 px), and its direction is that fit's at the point.
  Lines whose directions are opposite within 20 degrees continue each other (most opposite first): measured on
  the bee, curves that carry on read 0 to 15 degrees apart, corners 47 and up. A pair's shared direction comes
  from one quadratic through both lines, and the meeting point is moved (2 px at most) to where the curves
  through it cross, or where a line ending on the one curve through it meets that curve when carried on.
  - A line of 10 px or less to another meeting point is too short to read: it is read on through that point along
    the line there that carries on in its chord's direction (`onThrough`).
  - Two meeting points up to 4 px apart are one crossing when the four other lines pair up into two curves (one
    line from each point in each) that cross at 20 degrees or more (`crossingAt`); they are merged before the
    edges are built, and the blend is then left out around each of the merged points.
  - A short line between two meeting points that a curve runs along (one line leaves it at each point, as where
    a wing's edge and the thorax both end on an outline 2 px apart) is bridged: the lines either side are read
    and fitted together (`bridge`).
- **Curves crossing at a shallow angle** (`src/trace/shallow.js`, before the pairs are read). The map shows such a
  crossing as two meeting points with three lines each, joined by one line that stands for both curves, each point
  at the blunt tip of a wedge. Which curve is which follows from the colors: the line between has
  a region L on its left and R on its right; at each end one of the other two lines has L beside it and one has R,
  with the wedge between them. If the two wedges have different colors the curves cross once between the points
  (each changes sides); if the same, twice (a lens) or not at all.
  - The lost edges are read from the pixels along the line between (`src/trace/strip.js`). A pixel near a thin
    strip is a mix of three known colors, the one on the left, the strip's own and the one on the right, and how
    much of each it holds follows from its color (least squares, none negative, summing to 1). Walking across the
    line (4 px either side, every 0.25 px), the amount of the left color met says where the strip's first edge is,
    the amount of the right color where its second is, and the amount of its own how wide it is. A pixel a quarter
    covered holds a quarter of the color wherever in the pixel the strip lies, so the sums are right though no one
    pixel is. Nothing is drawn and compared: it is the reading of a blended pixel that places every other edge, with
    three colors where the map reads two. On the bee the edges read this way are 0.02 to 0.2 px from the true ones,
    right up to where the wedge closes.
  - Each wedge is read from its meeting point for as long as its pixels fit (within 10 of a mix of the three
    colors) and it stays open (0.08 px wide). Where the two wedges have the same color and the strip closes between
    them, the lens's color is the pixel along the middle least like any mix of the three colors (snapped to a
    palette color within the color tolerance), and the lens is read the same way with that color.
  - Each curve then has dots to within a pixel of each crossing. It is one fit through its dots on both sides of
    the crossing (`spanFit` in crossings.js: degree 1, 2 or 3, the simplest as close to the dots as the cubic, by
    distance to the curve and not by place along the pixel staircase, read 12 px either side or four gap lengths
    if that is more, and less where one curve does not hold), and the crossing is where the two fits meet. Each
    of the four lines' own dots are used from where the wedge is 2 px wide (10 px out at most), and each line is
    read on through the meeting points its curve runs through, for as far as it goes on. A line too short to be
    read past the blend at both its ends goes the way of its chord.
  - It is one crossing smeared out only where the two wedges, each read along the line from its own end, meet but
    for the blend at the crossing (2 px either side). Where they do not, the line between is an edge of the drawing
    (the compass needle's long sides, two lines 7.5 degrees apart, looked like one at 2x).
  - One crossing: the two points and the line between become one meeting point where the fits cross, and the four
    lines are carried on to it along the fits and the dots read from the wedges (only the dots within the blend
    are replaced). Two crossings: the line between is replaced by the lens's two edges as read, and the lens is a
    new region (appended, so region numbers do not shift) of the color found. A lens under 0.5 px wide, a color
    less than half the color tolerance from any mix of its neighbours' (it cannot be told from a blend of them,
    so its edges cannot be read), a strip that does not close between the two wedges, or fits that do not cross
    leave the map as it was.
  - The pairs and the direction of each curve at these crossings are handed to `runThrough` as known.

  `compute` applies these pairs at each anchor. Lines too short to be read past the blend fall back on the old
  rule: end directions from a quadratic through the first 1 to 8 px of the line, leaving out the end sample
  (`endDirection`), paired when opposite within 20 degrees. A pair gets one shared direction and its ends are
  `lock`ed: the piece there must be a curve with its handle along that direction (a straight piece would take
  its own chord). Other lines just end there, so outlines turn a corner.
- **Open lines.** `OpenShape` extends `Shape`: same candidates, pieces, corners as crossings, pins, error and
  best-fit rule; it replaces only the wrap-around parts (tangents near the ends, the table running forward
  only, dynamic programming from the first end to the last, refinement without wrap). Its point count is its
  pieces, so the points of a loop of lines add up to the points of the path. `Shape` itself is unchanged.
  The open prep variants mirror the closed ones without wrap-around; smoothing mirrors the line through each end
  point so the ends stay put. `junctions(p, cor, lns, noise, true)` skips a corner whose sides would need samples
  past an end.
- **Joining.** `joinRegions` makes a shape whose loops are the edges with a member on exactly one side. It goes
  on top, takes its largest member's fill, and hides the members: with the members visible, every boundary
  between them would stay active and nothing could dissolve. They stay in the list (Hidden) as building blocks.
  Deleting a shape leaves its regions as they are.
- **Fit only what changed.** Fitters are cached by line key and end directions (`M.fits`); after a hide, show,
  join or delete, `compute` reuses every fitter whose line is unchanged and returns the new ones to fit.
  Choices (offset, corners, pins, curves) belong to the line key (`M.lines`) and are applied when a fitter is
  made, so both neighbours see them.
- **Seams.** Shapes that share an edge exactly leave a hairline when a renderer anti-aliases both (each covers
  part of the edge pixel and the background shows through the rest). `seamLines` lists, for every filled shape,
  the lines it shares with an opaque filled shape painted above it; the SVG strokes them in the shape's own
  color, 1 px wide (`vector-effect="non-scaling-stroke"`, so 1 px at any size), right after the shape. The shape
  above covers the stroke, so no shape gets fatter (measured: the background edge changes by 0.03 of 255 on
  average) and the hairline closes (bee, pixels on boundaries between two light colors with over 15% of the
  background mixed in: rsvg 1x 678 -> 3, 2x 1067 -> 11; Chrome 1x 683 -> 5, 2x 1054 -> 10). Export option
  "close seams", on by default. A shape under a translucent one gets no stroke (it would show).

### Refits reuse pieces

A refit after a local change (a corner switched, a pin added) goes through the same non-blocking fitting as the
first fit, so the page keeps answering (a newer change to the same outline restarts it). `Shape.snapshot()`
remembers the prepared samples, handle directions, model points and straight runs the kept pieces were fitted
from; `validMemo()` compares the new preparation with them and keeps every piece none of whose inputs changed
(samples from its start to its end, directions and model points at its ends, runs it could lie on). The numbers
are the same as fitting it again, so the result is identical (`refit.test.mjs` compares the whole table and every
count's curves with a fresh fit). Measured at `regions-done` (old rule), cat, in Node: a corner switch on the frame
(shape 1, 7273 samples) 66 ms instead of 8165 ms; a pin on it 56 ms instead of 7127 ms; a pin on the head (shape 2,
which has no corners) 11 ms instead of 805 ms.

### Where the fitting time goes

Profile of tracing and fitting the cat in Node (`--cpu-prof`, self time), at `regions-done`: `fitQ` 31%,
`reparam` 31%, `gen` 16% (one cubic piece with fixed end directions: about 78% of the total, close to 90% of the
fitting), the blur 5%, the dynamic programme about 0.6%, refinement about 0.6%. Now: 13 s in all, of which `fitQ`
28%, `reparam` 23%, `gen` 12% (63%; about 8.4 s), the blur 8%. Piece fits still dominate: the table now fits only
pieces up to 3x the tolerance, but each one still runs six reparameterisation passes and the 48-point back-distance
check.

### Pictures that are not clean drawings

The app is for artwork in flat colors. Three pictures from the owner that are not quite that (a photograph of a
carved pumpkin, 600 x 903; a black and white twisting spiral saved as a 429 x 400 JPEG; a photograph of a cut-out
pattern, 236 x 472 JPEG) showed four faults, none particular to photographs:

- **Time in the one-piece step** (`partitionSteps`, `src/trace/planar.js`). Each region is kept in one piece on the
  4x map; the step looked for connected pieces over the whole map once per region, so its time was regions x pixels.
  It now works inside each region's own box (grown as pieces are handed to neighbours) and gives the same map, byte
  for byte (`planar.test.mjs`). The pumpkin (about 900 regions) traced in 226 s in Node before and 11 s after; the
  cut-out pattern 24 s and 6 s. The readings at shallow meeting points (`shallow.js`) look at the first 64 dots of a
  line before reading all of it, and remember each line end's side until the map changes.
- **A piece cut off on the 4x map was given to the color beside it.** That is right for a crumb. A piece of the
  smallest-shape size or more (6 source px by default) is now a region of its own, of the same color. The spiral's
  stripes pinch to under a pixel in four places; a stripe cut there used to lose its larger part to the stripe
  beside it, so whole rings came out in the wrong color (this was so on `main` too). None of the eleven test
  drawings has such a piece: their figures did not change.
- **A thin shape with no flat pixel was labelled as the color beside it** (`label`, `src/trace/regions.js`). A
  pixel that fails the flatness test (3x3 spread under 12) takes the nearest of the colors with a flat pixel within
  3 px. In a JPEG the noise beside every edge fails the test well into a shape, so a stripe 4 or 5 px wide can have
  no flat pixel at all, and a plainly white pixel was labelled black: the wobbles and breaks in the spiral. A noisy
  picture is told by how much of its plainly one-colored area (a pixel and its eight neighbours all within the
  color tolerance of the same color) fails the flatness test: 0.04% to 1.8% in the seventeen test images, 6.5% in
  the pumpkin, 19% in the spiral, 80% in the cut-out pattern; the limit is 5% (`NOISY`). In a noisy picture any 2x2
  block of one color counts as flat. A clean drawing is labelled exactly as before (`soft.test.mjs`). Also, when
  the few flat pixels give no color at all, the colors are read from every pixel.
  - Two rules without the noise test were measured on the eleven drawings first and not kept. "A pixel that is not
    a mix of two colors near it keeps its own nearest color": compass mean 0.04 to 0.226 px with 5 points off,
    umbrella, owl, sailboat and bee worse, 17 tests failing. The 2x2 rule for every picture: compass 0.224 with 3
    off and 2 missed, umbrella 2 kinks, owl and airplane worse (bee and sailboat a little better). The cause is the
    ends of thin shapes: a needle's last pure pixels and a 2 px tick mark gain a label they did not have, and the
    tip reading (`tips.js`) is set for the labels as they were. A clean ring 3 px wide still breaks where it has no
    flat pixel (20 areas for 14 in a synthetic picture); making the 2x2 rule general would mend that and needs the
    tip reading looked at again.
  - What is left in the spiral: at the four pinches its stripes are 1 to 2 px wide and blurred into each other in
    the source, and the trace breaks them into stubs there.
- **An error in the tip reading** (`tipRead`, `src/trace/tips.js`): a read that was still a pixel wide at its far
  end indexed past the end of its stations ("Cannot read properties of undefined (reading 'w')"). It now gives no
  tip. The noisy 4 px rings in `soft.test.mjs` fail this way on the earlier code.

In the page (`openImage`, `src/app.js`) the picture is drawn on a canvas over the stage as soon as it is read, faded,
with the seconds counted in the busy note, and removed when the trace is in: before, nothing but a small note
showed until the trace ended, so a slow picture looked broken. The tracer yields before and after the shallow
readings and after the corner pass so the page keeps answering. A result with more than 300 areas gets a note in
the Source tab saying that this is what a photograph gives and pointing to Simplify (below). Headless
Chrome, 2 cores, opening to settled: spiral 9 s, cut-out pattern 7 s, pumpkin 59 s (longest pause 1.9 s); the
pumpkin comes out as 875 ragged areas and 14,555 points, which is what its smooth shading is in flat colors.

### Simplify: photographs and shaded pictures

Optional (Source tab, `--simplify` on the command line), off by default. `src/trace/smooth.js`,
`src/trace/simplify.js`; tests in `simplify.test.mjs`.

A shaded surface has no flat colors. Cut by color it comes out in bands, one for each step of the shading, and
the borders between bands are not borders of anything. What a real border has is a sudden change. The step:

1. Smooth, keeping borders: a bilateral filter (each pixel becomes the average of the pixels within 4 px that are
   close to it in color; range = the color tolerance; four passes). About 0.4 s a megapixel a pass.
2. Cut into areas of one color exactly as a drawing is (`flatPixels`, `palette`, `label`, `components`).
3. Give every border between two touching areas a strength: the mean color step across it (read one pixel further
   back on each side, so a soft border counts in full) plus a quarter of the difference between the two areas'
   average colors.
4. Remove the weakest border, joining its two areas into one with their average color; a joined area's border with
   a third is its two parts' borders with it together. Repeat to one area, recording the order.
5. Replay the first so-many joins for the number of areas asked. The order is fixed, so the number steps both ways:
   more areas only ever divide the ones there (tested). With no number asked, joining stops when the weakest border
   is six tenths as strong as the color tolerance (`AUTO_SHARE`; at the full tolerance the pumpkin came down to 96
   areas and lost its teeth and the detail of its eyes, which the owner found too much).
6. Reduce the areas' colors: the two nearest become one (their average by area) until the number asked is left, or
   until the nearest two are further apart than the color tolerance. Touching areas of one color are one area.

The result is a color index for every pixel, which goes on through the same map, crossings, corners and fitting
as a drawing. Nothing is fitted before the areas are settled: areas are sets of pixels. The areas have no blended
edge pixels to read, so their borders run along the pixels' own edges (no sub-pixel placing).

What was tried and measured:

- Smoothing every picture. Measured on the eleven drawings with sources (`truth.mjs --all --smooth R,RANGE,PASSES`):
  the gentlest setting tried (2 px, range 10, one pass) already loses two of the compass's corners and adds an
  off-edge point on the rocket and a kink on the owl; 3 px, range 20, two passes is worse everywhere (bee: 6 edges
  bent at meeting points for 1, compass: 8 corners lost). So it is a switch, not a step for every picture.
- Reducing colors only (smooth, then the palette cut to 8 or 5 colors by joining the nearest): the pumpkin's shaded
  side goes to the backdrop's color and its lit side splits in bands; 69 to 156 areas, none of them the pumpkin.
- Joining by border strength alone: the body becomes one area, but its dark side has a weak border with the
  backdrop and goes with it. By average color alone: bands again. The sum used (step + a quarter of the average
  difference) keeps the outline and still joins the bands.

The pumpkin (600 x 903): 342 areas after smoothing (875 without); left to itself 220 areas and 19 colors, 1183
points, 15 s in Node (trace 8 s, fit 7 s); 96 areas: 729 points; 30 areas and 6 colors: 398 points; unsimplified
it is 14,555 points. In the page (headless Chrome, 2 cores) each step of Areas or Colors takes 5 to 6 s at the
lower counts.

Not done: the page traces a photograph in full (a minute for the pumpkin) before Simplify can be switched on; it
could offer it as soon as the first cut shows hundreds of areas. Thin lines are not kept as lines. Borders in a
simplified picture are placed to the pixel, not finer.

### Limits and choices worth knowing

- Region numbers follow the planar map's order, not reading order.
- A meeting point exists only where three colors meet in the label map. Two colors meeting at a sharp bend are a
  corner inside a line, found as before.
- Through directions are read past the blend at the point. A shallow crossing is rebuilt only where the map shows
  the pattern above (two points of three lines each, the wedge regions found at both ends). A curve that ends on
  another at a shallow angle (no crossing) is placed where it meets it when carried on, 2 px at most.
