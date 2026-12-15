# Third-party software

The tracer, the fitter, the SVG writer and the command line use no libraries. The page (`src/app.js` and
`src/ui/`) uses two, for its panels and for dragging layers; the build bundles them, with what they depend on, into
the single HTML file. Versions are pinned exactly in `package.json` (the `overrides` keep the whole dnd-kit family at
the version the owner's mind-meld project uses) and in `package-lock.json`.

| package | version | licence | what for | in the page |
|---|---|---|---|---|
| [dockview-core](https://github.com/dockview/dockview) | 8.11.1 | MIT | the artwork and the Source, Shapes, Export panels: docking, tabs, dividers, the saved layout | yes (script and its stylesheet) |
| [@dnd-kit/dom](https://github.com/clauderic/dnd-kit) | 0.5.3 | MIT | dragging layers in the target selector | yes |
| @dnd-kit/abstract | 0.5.3 | MIT | (part of dnd-kit; the vertical-axis modifier is imported from it directly) | yes |
| @dnd-kit/state, @dnd-kit/geometry, @dnd-kit/collision | 0.5.3 | MIT | (dependencies of @dnd-kit/dom) | yes |
| [@preact/signals-core](https://github.com/preactjs/signals) | 1.15.0 | MIT | (a dependency of @dnd-kit/state) | yes |
| tslib | 2.9.1 | 0BSD | (a dependency of @dnd-kit/dom; nothing of it ends up in the page) | no |
| [esbuild](https://github.com/evanw/esbuild) | 0.28.2 | MIT | the build (a dev dependency) | no |

The MIT licence asks that its copyright and permission notice go with every copy. `build.mjs` therefore writes, at
the top of the page's script, the name, version, licence and full licence text of every package whose code the
bundle contains (it reads them from the packages themselves, using esbuild's list of the files it bundled), and
`test/build.test.mjs` checks that each one is there. 0BSD asks for nothing.

dockview-core's stylesheet is taken from its standalone build (`dist/dockview-core.js`, which carries it as a string;
the module build has none) and inlined, minified, before the page's own `app.css`.
