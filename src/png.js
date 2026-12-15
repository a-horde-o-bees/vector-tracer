// PNG to 8-bit RGBA, as Pillow's Image.open(...).convert('RGBA') gives it: no color management (gAMA, iCCP
// and sRGB chunks are ignored), no premultiplication. Transparency from tRNS. 16-bit samples keep their
// high byte. The browser's own decoders can premultiply and color-correct, which changes edge pixels, so
// PNGs are decoded here.
//   decodePNG(bytes, inflate) -> { width, height, rgba: Uint8ClampedArray }
//   inflate: async (Uint8Array zlib stream) => Uint8Array   (browser: inflateWeb; Node: zlib.inflateSync)
export const isPNG = b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

export async function inflateWeb(data) {
  const ds = new DecompressionStream('deflate'), out = new Response(new Blob([data]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

export async function decodePNG(bytes, inflate) {
  if (!isPNG(bytes)) throw new Error('not a PNG file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8, W = 0, H = 0, depth = 0, ctype = 0, interlace = 0, plte = null, trns = null; const idat = [];
  while (pos + 8 <= bytes.length) {
    const len = dv.getUint32(pos), type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)), data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { W = dv.getUint32(pos + 8); H = dv.getUint32(pos + 12); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!W || !H) throw new Error('PNG without a header');
  let total = 0; for (const d of idat) total += d.length;
  const z = new Uint8Array(total); let o = 0; for (const d of idat) { z.set(d, o); o += d.length; }
  const raw = await inflate(z);
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!chans) throw new Error('unknown PNG color type');
  const bpp = Math.max(1, (chans * depth) >> 3), out = new Uint8ClampedArray(W * H * 4);
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let rp = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((W - x0) / dx), ph = Math.ceil((H - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil(pw * chans * depth / 8); let prev = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      const f = raw[rp++], line = raw.slice(rp, rp + stride); rp += stride;
      unfilter(f, line, prev, bpp);
      for (let x = 0; x < pw; x++) put(out, ((y0 + y * dy) * W + x0 + x * dx) * 4, line, x);
      prev = line;
    }
  }
  return { width: W, height: H, rgba: out };

  function sample(line, x, c) {      // channel c of pixel x, as 8 bits (16-bit: high byte; < 8 bits: scaled)
    if (depth === 8) return line[x * chans + c];
    if (depth === 16) return line[(x * chans + c) * 2];
    const per = 8 / depth, b = line[(x * chans + c) / per | 0], sh = 8 - depth * ((((x * chans + c) % per)) + 1), v = (b >> sh) & ((1 << depth) - 1);
    return ctype === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  }
  function sample16(line, x, c) { return depth === 16 ? (line[(x * chans + c) * 2] << 8) | line[(x * chans + c) * 2 + 1] : sample(line, x, c); }
  function put(o, i, line, x) {
    if (ctype === 3) { const k = sample(line, x, 0); o[i] = plte[3 * k]; o[i + 1] = plte[3 * k + 1]; o[i + 2] = plte[3 * k + 2]; o[i + 3] = trns && k < trns.length ? trns[k] : 255; return; }
    if (ctype === 0) { const v = sample(line, x, 0); o[i] = o[i + 1] = o[i + 2] = v;
      o[i + 3] = trns && sample16(line, x, 0) === (depth === 16 ? (trns[0] << 8) | trns[1] : scaleKey((trns[0] << 8) | trns[1])) ? 0 : 255; return; }
    if (ctype === 2) { for (let c = 0; c < 3; c++) o[i + c] = sample(line, x, c);
      let clear = !!trns; if (trns) for (let c = 0; c < 3; c++) { const key = (trns[2 * c] << 8) | trns[2 * c + 1]; if (sample16(line, x, c) !== (depth === 16 ? key : key)) clear = false; }
      o[i + 3] = clear ? 0 : 255; return; }
    if (ctype === 4) { const v = sample(line, x, 0); o[i] = o[i + 1] = o[i + 2] = v; o[i + 3] = sample(line, x, 1); return; }
    for (let c = 0; c < 4; c++) o[i + c] = sample(line, x, c);
  }
  function scaleKey(k) { return depth < 8 ? Math.round(k * 255 / ((1 << depth) - 1)) : k; }
}

function unfilter(f, line, prev, bpp) {
  const n = line.length;
  if (f === 0) return;
  if (f === 1) { for (let i = bpp; i < n; i++) line[i] = (line[i] + line[i - bpp]) & 255; return; }
  if (f === 2) { for (let i = 0; i < n; i++) line[i] = (line[i] + prev[i]) & 255; return; }
  if (f === 3) { for (let i = 0; i < n; i++) line[i] = (line[i] + ((i >= bpp ? line[i - bpp] : 0) + prev[i] >> 1)) & 255; return; }
  if (f === 4) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
    }
    return;
  }
  throw new Error('bad PNG filter');
}
