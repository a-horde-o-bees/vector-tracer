# Where the test images come from

Images with a source drawing beside them (`<name>.source.svg`, placed in the image by `<name>.source.json`) are the
ones a trace can be scored against exactly: `node tools/measure/truth.mjs <name>`, and `test/truth.test.mjs` holds
each one's figures. They are test material only. Nothing here is built into the app.

## The bee

`bee.source.svg` is the A Horde O Bees bee (`brand/bee.svg` in the `ahordeobees.com` repository). `bee.png` is that
drawing turned 30 degrees on a black square; `bee.source.json` says how it was found.

## Twemoji

Ten drawings from [Twemoji](https://github.com/jdecked/twemoji), copied unchanged from its `assets/svg/` folder.
Copyright 2019 Twitter, Inc and other contributors. Graphics licensed under
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/).

| Image | Twemoji file | What it tries |
|---|---|---|
| `airplane` | `2708.svg` | long shapes crossing each other, rounded ends |
| `compass` | `1f9ed.svg` | rings, thin spikes, a near-white face on a white ground |
| `gear` | `2699.svg` | one shape: straight runs, arcs and corners between them |
| `house` | `1f3e0.svg` | straight lines, right angles, rounded line ends |
| `key` | `1f511.svg` | one shape: a circle, a hole, small steps |
| `owl` | `1f989.svg` | many overlapping shapes, sharp tips, thin notches |
| `rainbow` | `1f308.svg` | long arcs side by side, each shared by two bands |
| `rocket` | `1f680.svg` | curves crossing, sharp fin tips, a crescent |
| `sailboat` | `26f5.svg` | edges leaving a straight line at a very shallow angle |
| `umbrella` | `2602.svg` | three shapes sharing one point and leaving it along the same curve |

Each `<name>.png` is its drawing at 10 px to the unit with a 20 px margin on a white 400 px square, drawn by
`tools/measure/render.mjs` (16 x 16 samples in every edge pixel), so the image is the drawing to within half a
percent of a pixel's coverage. A browser's own drawing was not used: Chromium puts curved edges up to 0.16 px inside
the true curve, which is as large as the errors being measured. The tool's reading of each file was checked against
Chromium's drawing of it before that (mean difference 0.1 to 1.0 of 765 a pixel, all of it at edges).

## Op art

Seven drawings made for these tests by `tools/make_opart.mjs` (part of this repository, under its license), each
written as its source SVG and then drawn by `tools/measure/render.mjs` like the Twemoji ones. They try what the
icons do not: many long curves side by side, stripes that narrow toward a point until they are under a pixel wide
(the pinch points, where the picture holds only a blend), rings laid over rings and over stripes, and the same edges
in many colors.

| Image | What it tries |
|---|---|
| `spiral` | spokes that twist into a point, under a pixel wide near it; a disc laid over a ring of wider spokes |
| `blobs` | three sets of nested wobbly rings laid over each other and over wavy stripes |
| `colorwaves` | long upright stripes in seven colors on a dark ground that bend together, bunching up and spreading out |
| `colortunnel` | rings in many colors laid over each other, sinking away |
| `rings` | complete rings one inside the next, pressed to one side until each band there is about a pixel wide, never breaking |
| `coil` | one arm coiled seven times round, pressed to one side as the rings are: the same bands, but two regions where the rings have seventeen |
| `twist` | rounded squares one inside the next, each turned until its gap to the next pinches, from 3.5 px outside to 0.12 px inside: where thin bands are still drawn and where they end |
