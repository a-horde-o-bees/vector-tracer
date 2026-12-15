# reference: the retired Python tracer (not part of the tool)

This is the Python package Vector Tracer was before it moved to JavaScript. It is kept only as the oracle
for the tests: `make_fixtures.py` runs it to produce the fixtures in `test/fixtures/` that the JavaScript
port is checked against. Nothing in `src/`, `build.mjs` or `cli.mjs` uses it.

- `vector_tracer/`: the package as it was (core.py, regions.py, planar.py, sweep.py, explore.py,
  explorer.html: the old single-image page, __main__.py: the old command line)
- `examples/`: pages the old tool built for the three test images
- `make_fixtures.py`: regenerates the fixtures (needs numpy, opencv-python-headless, pillow; with `--svg`
  also Playwright and Chrome, to capture the old page's SVGs)

To run the old command line: `cd reference && python3 -m vector_tracer export ../test/images/cat.png`.
