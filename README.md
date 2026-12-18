# Vector Tracer

The product name is set in one place, `src/name.js`; the build writes it into the page and the guide.

Turn a raster logo or icon into a clean SVG with as few points as each shape needs, and tune the
result: per-shape point counts, corners, colors, joining regions into shapes, layer order and export options.

It is a static web page. Open an image and everything happens in the browser: the image is traced,
every shape is fitted, and you can change and export the result. Nothing is uploaded.

## What it does

- **Finds the shapes.** An image with one flat color on transparency is traced as ink: each outline is a
  shape. Anything with more colors is cut into **regions**: every connected area of one color is a region, and
  the region covering most of the image border becomes the background. Edges are placed with sub-pixel accuracy
  from the anti-aliased edge pixels.
- **Shared boundaries match exactly.** Where two regions meet, the line between them is traced once and fitted
  once, and both regions use it (one forward, one reversed), so neighbours have identical numbers in their path
  data and no gap or overlap can open between them. Regions are building blocks and stay as found: nothing is
  combined behind your back.
- **Meeting points are corners.** Where three or more colors meet, lines end. A region's outline is a loop of
  lines from one meeting point to the next, and it turns a corner at each. If two of the lines at a meeting point
  continue each other (their directions, read a few pixels out past where the colors blend, are opposite within 20
  degrees), they get one shared direction there, so the color they bound runs through smoothly while the colors
  ending there meet it at a corner. Where two curves cross, the blend can split the crossing into two meeting points
  a few pixels apart; when the lines leaving them pair up into two curves that cross, they are one point. Where
  two curves cross at a shallow angle the sliver between them is too thin to show as a color of its own for several
  pixels: its two edges are then read from the pixels directly (each pixel there is a mix of the color either side
  and the sliver's own, and how much of each lies across the line says where the edges are), and the crossing (or
  the thin lens between two crossings, as a region of its own) is put where the curves through those edges cross.
  The same reading carries a sliver between two edges that leave a meeting point close together (a sail beside a
  mast) on to where it really closes, and a line that ends on another is laid along its own curve up to the meeting
  point, not along the hook the blend draws.
- **Made for flat colors, and says so.** A picture saved with lossy compression (a JPEG of a logo) has noise beside
  every edge; it is recognised and its thin shapes keep their own color. A photograph still opens, but its smooth
  shading comes out as hundreds of ragged areas, and the Source tab then says what the tool is for and points to
  Simplify.
- **Simplify, for photographs and shaded pictures.** Off unless you switch it on in the Source tab. The picture is
  smoothed in a way that keeps its borders, cut into areas as a drawing is, and then the weakest border between two
  touching areas is removed, again and again, so a shaded surface becomes one area in its average color. **Areas**
  says how many to join down to and steps both ways along the same order of joins; **Colors** says how many colors
  the areas keep (the two nearest become one). Nothing is fitted until the areas are settled. It is a switch
  because it costs a clean drawing accuracy: measured on the test drawings, even gentle smoothing loses corners.
- **Joining makes your own shapes.** Pick regions that touch and join them: the new shape is their outline
  together, without the lines between them. The regions stay (hidden, to start with) and can go into other shapes
  too; your shapes can overlap and you decide how they stack. What is fitted follows what is shown: a meeting
  point where only two shown lines are left stops being a meeting point and its corner disappears, so a wing cut
  into pieces by stripes comes out as one smooth outline once the pieces are joined.
- **Every shape is painted solid.** A color sitting inside another (the bee's eyes in its head) is a layer painted
  over a solid shape: the head's outline, points and path leave the eyes out. Choose *Cut out* for the color inside
  and it becomes a hole in the shape around it instead (on the same line, fitted once); hiding it leaves the shape
  around it solid. A hole that shows the background stays a hole.
- **Solves for the best fit directly.** For each shape the tool lists the places a point may sit (every 1 px
  where the outline bends, sparser where it is gentle, plus every corner, stroke end and inflection), works out
  the error of one piece between each pair of them that could be used, and uses dynamic programming to find the
  fewest points for which no piece misses. Among outlines with that count it takes the one with the least error;
  counts above it come from the same table, and counts below it are worked out in the background once best fit is
  shown. A piece is a straight line wherever that fits at least as well as a curve. Handle lengths are optimised;
  handle directions follow the outline, or the stroke next to a straight stroke.
- **Corners are found at bends, at any size.** A corner is a place where the outline turns a lot (20 degrees or
  more) over a short stretch while the outline on both sides of that stretch is much straighter, checked at several
  scales (stretches of 3 px and up), so a tight corner and a well rounded one (up to the largest corner rounding,
  2.5% of the drawing's longer side) are both found, between two straight runs, a straight run and a curve, or two curves. A plain curve is not a corner: along
  a circle or a gently varying arc the sides turn as much as the stretch, the wider a rounding the straighter its
  sides must be (so the tighter ends of an oval or a squarish counter are not corners), and the round end of a
  stroke has sides that never cross. The ends of a C are a short cap with a corner at each side (4 per C).
- **Corners are crossings, drawn sharp or rounded.** A corner is where two sides meet. Each
  side is laid over the outline away from the corner (the straight stroke next to it, or a
  curve through the nearby samples), both are extended, and the corner sits where they cross,
  never on the traced tip, which tracing always rounds off. A radius is then fitted to the
  rounding found between the sides; a corner starts out *sharp* if that rounding lies no
  further from a sharp corner than tracing alone rounds one off, give or take the edge noise,
  otherwise *rounded*. Either way the choice is yours, per
  corner: sharp is one point at the crossing, rounded is two points where the rounding leaves
  the sides with the rounding as one curve between them. The point count does not decide it;
  the count only covers the rest of the outline. A straight stroke between two corners is
  always one line.
- **Error is thickness-weighted.** Mismatch is the squared distance between piece and outline
  summed along the edge, so a hairline sliver costs almost nothing and a thick scoop a lot.
- **Finds straight strokes.** A run that stays within 0.3 px of a straight line becomes a true
  line with a point at each end, if the outline bends away sharply at both ends. The test
  compares the run with the stretches either side of it: along a curve the neighbours bow
  about as much as the run does, beside a real stroke they bow far more. It works at any size,
  so strokes only 4 px long count. The curves next to a line leave along its direction, so a
  rounded corner between two strokes is one clean curve.
- **Finds circles and ellipses.** An outline within 0.4 px of a fitted circle or ellipse is
  written as two exact arcs.
- **Scales with image quality, not pixels.** With enough points every shape's error flattens at the source's
  own edge roughness, its *noise floor*, measured once per image. Tolerances are multiples of it.
- **Best fit is per shape (or line).** A shape's best fit is the fewest points for which no piece misses the
  traced outline by more than 2.5x the noise floor, never fewer than its structural points (one per corner drawn
  sharp, two per corner drawn rounded). The rare outline that cannot get that close gets the tolerance raised in
  15% steps until it can. Below best fit, counts go down to the fewest points whose RMS error is within 5x the
  noise floor (the old slider's start), each the least-error outline with that many points (allowing worse pieces,
  up to 40x the noise floor); the page works them out in the background right after best fit is shown, selected
  outline first, so − is as quick as +.
- **Keeps joins smooth.** Joins away from corners share a tangent.
- **Closes seams.** Two filled shapes that share an edge exactly still show a hairline where a renderer
  anti-aliases both edges and the background shows through. The export draws a thin stroke of a shape's own color
  under each line it shares with an opaque shape painted above it: the shape above covers it, so nothing gets
  fatter, and the hairline is gone (an export option, on by default).

## The page

Open `dist/index.html` (from disk or any web host), then open an image or drop one on the page.
PNG works best and is decoded exactly; anything else the browser can read (JPEG, WebP, GIF...) also
works. The image is shown, faded, as soon as it is read, while it is traced (a few seconds; the seconds are
counted for a picture that takes longer), then shapes are fitted in the background, in Web Workers on up to
four cores (or on the page if workers are not available), with a progress line, a time estimate, "show it live"
and a Stop button. Explanations live in the guide (`guide.html`, the Guide button in the header); the page itself
keeps to controls and short tooltips.

The artwork and three panels (Source, Shapes, Export) are laid out with dockview: the panels start as three tabs on
the right; drag a tab to dock its panel on any side of the artwork, with another panel's tabs or split beside it, and
drag the dividers to resize. The artwork has no tab, cannot take a panel as a tab and keeps at least 40% of the width
and height; panels cannot be closed and do not float. The arrangement is remembered in the browser; **Reset layout**
in the header (next to the file name and Guide) puts it back. On a screen narrower than 700 px the arrangement is
fixed: the artwork on top, the three panels as tabs below. A panel wider than 700 px (docked at the bottom, say)
shows its groups side by side.

- **Source:** in this order: *Vector Tracer file* (Open working file); *Image* (the file name and size, Open image);
  *Show* (what is drawn under the vector (none,
  original, or a light grayscale that lets the vector stand out); *Detection:* the noise floor (shown), fit tolerance
  (2.5x the noise floor, with the px next to it: the largest miss a best fit may have), largest corner rounding (2.5% of the
  drawing's longer side: wider is a curve; a share, so the same drawing has the same corners at any size), minimum detail (the smallest shape kept, px across; the image's own default) and, for several colors, color
  tolerance (28), Pinch points (a slider, at connect: where bands narrow past what the pixels can show, claws ends them
  in points that meet where the band is narrowest, bands that all narrow into one point end there at any setting, and connect draws every thin band the pixels show and carries stripes too fine for the pixels through) and Simplify (off; for photographs, with its Areas and Colors when on). Each number has
  − and + and takes typed values; Reset puts them back. A change redoes only what it needs
  (fit tolerance: a refit; corner rounding: corners found again, then a refit; the others: a trace again), 350 ms
  after the last step, and keeps each shape's choices wherever they still apply.
- **Shapes:**
  - *The target selector* says what changes apply to. Open it for the list, which takes over the panel's frame (see
    *Full-frame views* below): All shapes, Background, then every
    shape (or, for several colors, every region and your shapes) in layer order, top first (as in drawing apps; the
    list says Top and Bottom at its ends). A cut-out (a shape inside another with no fill: a hole in it) is listed
    indented under that shape, joined to it by an elbow line, with no handle, and moves with it (they drag as one
    block, and nothing can be dropped between them). Each row has a drag handle (layer order, with a line showing
    where it will land: mouse, touch (hold, then drag), the arrow keys on a focused handle for one layer at once, or
    Space, arrows, Space), a checkbox (several can be ticked),
    the name, its fill color and an eye (show or hide; a hidden row stays in place, dimmed, and a selected hidden
    shape is drawn dashed). Clicking a row's body selects just that one and closes the list; ticking keeps it open. All shapes is the default and says that a
    change there replaces each shape's own settings. Clicking the artwork still selects (and steps through) what is
    under the cursor; ← and → step through the shapes. Zoom to shape sits next to it and frames the selected shapes so they fill the artwork (Zoom all with All shapes: every shape shown, as Fit). For several colors, Join (the
    ticked regions, when they all touch) and Delete shape (your shapes) are in the list's top bar, and the line picked on
    the artwork is named ("Line 2 of 5 picked").
  - *Points:* − and + (one shape, or the picked line) around the count; below them % match and Best fit (lit at best
    fit; Best fit all with several or All shapes selected, which also finishes fitting that was stopped).
  - *Corners:* Sharp and Rounded set every corner of the selection; a corner's diamond on the artwork switches that
    one. For an outline that is a circle or an ellipse, "Write as a circle" or "Fit with curves" is here.
  - *Fill:* the colors as blocks (a color under 100% opacity shows the percentage on its block); *Cut out of shape N*
    for a shape inside another (a hole in the shape it is inside, the only shape it can be cut out of; a color makes it
    a layer of its own, placed above that shape) or *No fill* for others; and a pencil, which opens the colors editor
    (change a color or its opacity, add, remove, reset to the colors found), a full-frame view as well.
  - *Full-frame views:* the target list and the colors editor take over the Shapes panel's frame instead of opening
    inside it: a bar at the top with their buttons and Done, and the rest filling the frame and scrolling on its own,
    so the buttons never scroll away (on a phone too). Done or Esc puts the panel back as it was, scrolled where it
    was.
  - *Show:* Outline, Points, Infill, Noise (where vector and source differ; Infill and Noise take turns).
- **Export:** four groups; a group's settings belong to the output its button makes, and that button sits at the
  bottom of the group:
  - *Vector Tracer file:* Save working file.
  - *Canvas* (shared by every output): the frame (same as the source, or tight around the shapes), square, padding,
    and for several colors close seams (it changes how the image looks too).
  - *SVG export:* points in total, shapes shown, hidden and adjusted; title; a color that inherits the page's text
    color; decimals; minify; named shapes; then Copy SVG, Save SVG and the file size.
  - *Image export:* format (PNG, WebP, JPG; one the browser cannot write is crossed out and the group says so), then
    that format's settings: size (width and height in px, 8 to 8192; starts at the artwork's own size, 1 px per
    source px; *match artwork shape*, on by default, keeps it in the artwork's proportions), margin (% of the limiting
    side, on every side), background (PNG and WebP: transparent or a color; JPG: a color, white by default), quality
    (WebP and JPG, 90); then Save image and the output size. The artwork (the Canvas frame) is scaled to fit the
    box and centred: at margin 0 it touches both ends of the limiting side. The image is drawn from the SVG at the
    target size (its viewBox widened to the box), so edges are sharp at any size; it uses the colors themselves (not
    the inherited color) at full detail, whatever the SVG's decimals.
- **Working file:** one file with the image inside and every choice (your shapes, the lines' points and corners
  too). The SVG does not keep your choices, so save the working file to change something later; opening it brings
  everything back, with no other file needed. The image export settings are kept with the export options
  (`export.raster`); a file without them opens with the defaults and the same SVG. Older working files still open; pins in them are left out (pins are
  gone) and the page says so. One saved for a multi-color image under the old stacked shapes brings its colors and
  export options. Choices are also kept in the browser for each image (the image itself is not stored there).
- **Zoom and pan:** scroll or pinch (two fingers on a touch screen, or a trackpad pinch) to zoom about the
  fingers or the cursor, drag to pan, double-click (or Fit) to frame every shape shown. Keys: − and + change points, ← and → step through
  shapes, Esc goes back to All shapes.

## Build

```
npm install                                              # once: the page's two libraries and esbuild (see THIRD-PARTY.md)
node build.mjs                                           # dist/index.html, opens empty
node build.mjs --image logo.png --out dist/logo.html     # opens straight into logo.png
node build.mjs --work "logo Vector Tracer.json" --out dist/logo.html    # into a working file
```

The build needs `npm install` first (Node 18 or later; developed with Node 22). It bundles the page code with
esbuild, together with the two libraries the page uses (dockview-core 8.11.1 for the panels, @dnd-kit/dom 0.5.3 for
dragging layers; both MIT, see `THIRD-PARTY.md`, and their licence notices are written into the page), inlines the
styles (dockview's stylesheet and `app.css`) and the fitting worker (a Blob at run time), and writes one
self-contained HTML file that works from `file://` and from any static host. It writes the guide (`src/guide.html`)
next to it as `guide.html`. The page carries the guide inside it as well: a single-file
build (`--image`, `--work`) has no `guide.html` beside it, so its Guide button opens the guide from a Blob in a new
tab (or over the page if a tab cannot be opened).
`--image` and `--work` together open that image with the working file's choices.

During development, rebuild after a change (`node build.mjs` takes well under a second) and reload `dist/index.html`;
`src/` can no longer be served as it is, because the page imports the libraries by package name.

## Host

`dist/` is a static site: upload its files anywhere that serves HTML. There is no server side and the
page makes no requests.

It is served by Cloudflare Workers as static files with no Worker script (`wrangler.toml`), as one Worker,
`vector-tracer`, like Time Alive and Hourglass Timer. Workers Builds is connected to this repository with build command
`npm ci && npm test && npm run build` (a failing test stops the build). A push to `main` deploys; a push to any other
branch makes a Preview at `<branch>-vector-tracer.<subdomain>.workers.dev` to try first. Previews are enough because
nothing is stored on a server: a preview cannot share or spoil anyone's data on the live site.

The address is https://vectortracer.ahordeobees.com, a Custom Domain named under `routes` in `wrangler.toml`;
Cloudflare made its DNS record and certificate on the first deploy. GitHub Actions (`.github/workflows/checks.yml`)
runs the Node tests, the build and the browser tests on every push to any branch.

## Command line

```
node cli.mjs export logo.png                        # SVG, every shape (or line) at its own best fit
node cli.mjs export "logo Vector Tracer.json"          # SVG from a working file (image inside)
node cli.mjs export logo.png --settings work.json   # SVG from an older, choices-only working file
node cli.mjs shapes logo.png                        # noise floor and each shape's best fit
```

The same modules as the page, run in Node. Export options: `--crop image|tight`, `--pad N` (percent),
`--square`, `--title TEXT`, `--precision 0|1|2`, `--minify`, `--ids` (one named path per shape),
`--fill COLOR` (one color for every filled shape), `--open-seams` (no seam strokes), `-o FILE`. Detection settings:
`--fit-tolerance X`, `--corner-rounding PCT` (% of the drawing's longer side), `--smallest PX` (px across), `--color-tolerance N`, `--pinch X` (0 claws to 1 connect); a working file's own
settings (`detect`) are used unless these are given. `--stacked`
traces a multi-color image as the old stacked shapes. A working file carries its own export options; options
given here override them. Images: PNG only on the command line. Image export (PNG, WebP, JPG) is in the page only:
it draws the SVG with the browser's canvas, and Node has none without a dependency.

## Tests

```
node --test                          # everything in Node (about 4 minutes on 2 cores); needs no npm install
node build.mjs && node build.mjs --image test/images/cat.png --out dist/cat.html && node build.mjs --image test/images/bee.png --out dist/bee.html
python3 test/browser/ui_test.py      # the built page in headless Chrome (Python Playwright), about 11 minutes
```

`node --test` does not need `node_modules`: the tracer, fitter, SVG writer, working files and command line use no
library (a test walks their imports to check), and the two build tests skip themselves, saying why, when esbuild is
not installed.

`.github/workflows/checks.yml` runs both on every push.

The Node tests check the tracer against the retired Python tracer, which is kept in `reference/` only as
the oracle: the OpenCV pieces on random inputs, PNG decoding, every traced shape of the three test
images, the planar map, and the best-fit SVG of each test image end to end (byte for byte the recorded SVG; the
multi-color images through the old stacked path). Corners are checked twice: with corners at bends turned off they
are exactly the Python reference's; as used, against the recorded `test/fixtures/<image>.junctions.json.gz`. The regions model is tested on the bee and on
synthetic images (`split`, `three`, `stripe`, `hole`): shared lines identical on both sides, closed outlines,
meeting points dissolving when regions are joined, lines running smoothly through meeting points, working files.
Drawn corners and thin tips are checked against the source drawings' own points (`tips.test.mjs`), and so are the
meeting points of edges that leave one another at a shallow angle (`departures.test.mjs`).
Pictures with compression noise are checked on rings drawn in the test (`soft.test.mjs`): thin rings keep their
color, and a clean drawing is labelled exactly as it is without the noise test.
Simplify is checked on a shaded ball and a flat square drawn in the test (`simplify.test.mjs`): bands without it,
three areas with it, more areas only ever dividing the ones there, and nothing changed when it is off.
A refit after a corner change (or a pin, which the fitter still supports though the page no longer offers it), a
fit done in a worker and the counts below best fit worked out in a worker are checked to be identical to a fresh fit
on the page. `node tools/make_svg_fixtures.mjs` re-records the best-fit SVGs and the junctions after a deliberate change of rule. `python3 reference/make_fixtures.py`
regenerates the fixtures (it needs numpy, OpenCV and Pillow). `tools/measure/` holds the seam and accuracy
measurements (not part of the suite) and `truth.mjs`, which scores a trace against the drawing it was rendered from
and against the picture itself: the bee's source SVG, ten Twemoji drawings and seven op-art drawings made by
`tools/make_opart.mjs` (stripes and rings narrowing to a pixel or less) are in `test/images/` (`SOURCES.md` there says
where each is from; `render.mjs` draws an image from its source), and `test/truth.test.mjs` holds each
one's best fit to where it stands. `sizes.mjs` does the same with each drawing drawn at several sizes, moved by
part of a pixel and mirrored, to show where a rule depends on the picture's size and not on the drawing
(`test/sizes.test.mjs` holds four drawings at three sizes).

## Layout

- `src/trace/`: pixels to outlines (bicubic upscaling, blur, morphology, border following, connected
  components, ellipse fitting as OpenCV computes them; color regions; `trace.js` puts ink together;
  `planar.js` cuts a multi-color image into regions, edges and meeting points; `crossings.js` reads which lines
  run on through a meeting point, past where the colors blend; `strip.js` reads the two edges of a strip too thin
  for the map from its pixels; `shallow.js` rebuilds crossings at a shallow angle, the thin lenses between them, and slivers between edges that
  leave a meeting point close together;
  `tips.js` finds drawn corners and sharp tips where their two edges meet and divides the line there;
  `subpixel.js` then places each line's dots from the blend of its two colors, finer than the map's grid)
- `src/regionmodel.js`: the regions model (shown lines, meeting points, joining, shared fits, SVG, working file)
- `src/raster.js`: image export settings, the output box and where the artwork goes in it; `src/name.js`: the
  product name
- `src/detect.js`: the detection settings (defaults, ranges, what a working file keeps, the tracer's options)
- `src/prep.js`: outline preparation (resample, smooth, corners, straight runs, ellipses, candidates,
  corners as crossings, noise floor), pure functions on arrays
- `src/fit.js`: the fitter, `src/fitopen.js`: the same for a line with two fixed ends, `src/svg.js`: SVG output, `src/model.js`: choices and working files,
  `src/png.js`: PNG decoding
- `src/app.js`, `src/app.css`, `src/index.html`: the page; `src/ui/dock.js`: the panels (dockview);
  `src/ui/layerdrag.js`, `src/ui/drag.js`: dragging layers (dnd-kit); `src/guide.html`: the guide
- `build.mjs`, `cli.mjs`: build and command line; `package.json`, `package-lock.json`: the pinned libraries;
  `THIRD-PARTY.md`: their licences
- `test/`: tests, test images and fixtures; `reference/`: the retired Python tracer (not part of the tool)
