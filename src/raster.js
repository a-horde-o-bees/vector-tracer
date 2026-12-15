// Image export (PNG, WebP, JPG): the settings the working file keeps (in the export options, as `raster`), the
// output box, and where the artwork goes in it. The image itself is drawn in the page (app.js), from the SVG at the
// target size, so edges are sharp at any size. Pure functions: no DOM.
//
//   format  - 'png', 'webp' or 'jpg'
//   w, h    - the output box, px; null: the artwork's own size, 1 px per source pixel (with the frame "same as
//             the source", the source image's size). With `match` on, h follows w and the artwork's proportions
//             (no empty bands), so only w is used
//   margin  - percent of the box's limiting side (the one the artwork touches), on every side
//   solid   - PNG and WebP: a solid background instead of transparency (JPG always has one)
//   bg      - the background color ('#rrggbb')
//   quality - WebP and JPG, 1 to 100
export const RASTER_FORMATS = ['png', 'webp', 'jpg'];
export const RASTER_MIME = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg' };
export const RASTER_MIN = 8;
export const RASTER_MAX = 8192;
export const MARGIN_MAX = 45;
export const RASTER_DEFAULTS = { format: 'png', w: null, h: null, match: true, margin: 0, solid: false, bg: '#ffffff', quality: 90 };

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const side = v => v == null || v === '' || !Number.isFinite(+v) ? null : clamp(Math.round(+v), RASTER_MIN, RASTER_MAX);

// saved settings (anything, or nothing) -> settings with every field valid; absent means the default
export function readRaster(e) {
  const o = e && typeof e === 'object' ? e : {}, d = RASTER_DEFAULTS;
  return {
    format: RASTER_FORMATS.includes(o.format) ? o.format : d.format,
    w: side(o.w), h: side(o.h),
    match: o.match === undefined ? d.match : !!o.match,
    margin: Number.isFinite(+o.margin) && o.margin !== null && o.margin !== '' ? clamp(Math.round(+o.margin * 10) / 10, 0, MARGIN_MAX) : d.margin,
    solid: !!o.solid,
    bg: typeof o.bg === 'string' && /^#[0-9a-f]{6}$/i.test(o.bg) ? o.bg.toLowerCase() : d.bg,
    quality: Number.isFinite(+o.quality) && o.quality !== null && o.quality !== '' ? clamp(Math.round(+o.quality), 1, 100) : d.quality,
  };
}

// the output box in px: [W, H]. fw, fh: the artwork (the export canvas, source px); sw, sh: the size used when
// w or h is not set (the page passes fw, fh).
// Each side is kept within RASTER_MIN..RASTER_MAX; with `match`, both shrink together so the proportions hold.
export function rasterBox(R, fw, fh, sw, sh) {
  let W = R.w != null ? R.w : sw, H;
  if (R.match) {
    H = W * fh / fw;
    if (H > RASTER_MAX) { W = W * RASTER_MAX / H; H = RASTER_MAX; }
    if (H < RASTER_MIN) { W = W * RASTER_MIN / H; H = RASTER_MIN; }
    W = clamp(Math.round(W), RASTER_MIN, RASTER_MAX); H = clamp(Math.round(H), RASTER_MIN, RASTER_MAX);
  } else {
    H = R.h != null ? R.h : sh;
    W = clamp(Math.round(W), RASTER_MIN, RASTER_MAX); H = clamp(Math.round(H), RASTER_MIN, RASTER_MAX);
  }
  return [W, H];
}

// the width that goes with a height when the box matches the artwork's proportions
export const matchWidth = (H, fw, fh) => clamp(Math.round(H * fw / fh), RASTER_MIN, RASTER_MAX);

// where the artwork (fw x fh) goes in a W x H box: scaled to fit, centred. The margin is a percent of the limiting
// side (the side the artwork would touch), taken off every side; with margin 0 the artwork touches both ends of the
// limiting side. Returns { x, y, w, h, s, m }: the artwork's box in px, its scale, the margin in px.
export function placeArt(W, H, fw, fh, margin) {
  const limW = W / fw <= H / fh, m = (margin || 0) / 100 * (limW ? W : H);
  const s = Math.max(Math.min((W - 2 * m) / fw, (H - 2 * m) / fh), 1e-9);
  const w = fw * s, h = fh * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h, s, m };
}

// an exported SVG redrawn as the whole W x H image: its viewBox widened to the box (the artwork placed as
// placeArt says) and its size set to the box, so drawing it at its own size renders the vector at the target size.
// frame: the export canvas [fx, fy, fw, fh] the SVG was written for.
export function rasterSvg(svg, frame, W, H, place) {
  const [fx, fy] = frame, s = place.s, f = v => +v.toFixed(6);
  const vb = `viewBox="${f(fx - place.x / s)} ${f(fy - place.y / s)} ${f(W / s)} ${f(H / s)}" width="${W}" height="${H}"`;
  const re = /viewBox="[^"]*" width="[^"]*" height="[^"]*"/;
  if (!re.test(svg)) throw new Error('not an exported SVG');
  return svg.replace(re, vb);
}
