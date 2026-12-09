// Make the app icons from assets/logo.svg (run by hand when the logo changes):
//   build/icon.ico          Windows (16–256 px, PNG-compressed entries)
//   build/icon.icns         macOS (16–1024 px)
//   build/icons/NxN.png     Linux (16–512 px)
// The SVG is drawn once at 1024 px by a headless Edge or Chrome; everything
// else is plain Node.js (zlib), so no image library is needed.
//
//   npm run icons -w tuggo-desktop [-- path-to-browser]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const logo = join(root, '..', '..', 'assets', 'logo.svg');
const out = join(root, 'build');

export interface Image {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel, not premultiplied. */
  data: Uint8Array;
}

// ---------- PNG ----------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buf) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

export function encodePng(img: Image): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Decodes 8-bit RGBA or RGB PNGs without interlacing (what browsers write). */
export function decodePng(file: Buffer): Image {
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat: Buffer[] = [];
  while (pos < file.length) {
    const len = file.readUInt32BE(pos);
    const type = file.toString('latin1', pos + 4, pos + 8);
    const body = file.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, color, , , interlace] = body.subarray(8, 13);
      if (depth !== 8 || (color !== 6 && color !== 2) || interlace !== 0) throw new Error(`Unsupported PNG (depth ${depth}, color ${color}, interlace ${interlace})`);
      channels = color === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    pos += len + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? (pixels[y * stride + x - channels] ?? 0) : 0;
      const b = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0;
      const c = x >= channels && y > 0 ? (pixels[(y - 1) * stride + x - channels] ?? 0) : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = ((line[x] ?? 0) + pred) & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: pixels };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([pixels[i * 3] ?? 0, pixels[i * 3 + 1] ?? 0, pixels[i * 3 + 2] ?? 0, 255], i * 4);
  return { width, height, data };
}

/** Area-average downscale with premultiplied alpha (no dark fringes). */
export function resize(img: Image, size: number): Image {
  const data = new Uint8Array(size * size * 4);
  const sx = img.width / size;
  const sy = img.height / size;
  for (let y = 0; y < size; y++) {
    const y0 = y * sy;
    const y1 = y0 + sy;
    for (let x = 0; x < size; x++) {
      const x0 = x * sx;
      const x1 = x0 + sx;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let area = 0;
      for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
        const wy = Math.min(py + 1, y1) - Math.max(py, y0);
        for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
          const w = wy * (Math.min(px + 1, x1) - Math.max(px, x0));
          const i = (py * img.width + px) * 4;
          const alpha = (img.data[i + 3] ?? 0) / 255;
          r += (img.data[i] ?? 0) * alpha * w;
          g += (img.data[i + 1] ?? 0) * alpha * w;
          b += (img.data[i + 2] ?? 0) * alpha * w;
          a += alpha * w;
          area += w;
        }
      }
      const o = (y * size + x) * 4;
      if (a > 0) data.set([Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round((a / area) * 255)], o);
    }
  }
  return { width: size, height: size, data };
}

// ---------- ICO and ICNS ----------

export function encodeIco(pngs: Map<number, Buffer>): Buffer {
  const sizes = [...pngs.keys()].sort((a, b) => a - b);
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const png = pngs.get(size) ?? Buffer.alloc(0);
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(png.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...sizes.map((s) => pngs.get(s) ?? Buffer.alloc(0))]);
}

/** ICNS element types that hold PNG data, by pixel size. */
export const ICNS_TYPES: ReadonlyArray<readonly [string, number]> = [
  ['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['icp6', 64], ['ic07', 128],
  ['ic08', 256], ['ic13', 256], ['ic09', 512], ['ic14', 512], ['ic10', 1024],
];

export function encodeIcns(pngs: Map<number, Buffer>): Buffer {
  const parts = ICNS_TYPES.map(([type, size]) => {
    const png = pngs.get(size);
    if (!png) throw new Error(`Missing ${size}px PNG for ${type}`);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

// ---------- drawing the SVG ----------

function findBrowser(): string {
  const candidates = [
    process.argv[2],
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  const found = candidates.find((c): c is string => typeof c === 'string' && existsSync(c));
  if (!found) throw new Error('No Edge or Chrome found. Pass its path: npm run icons -w tuggo-desktop -- <browser>');
  return found;
}

function renderSvg(size: number): Image {
  const work = mkdtempSync(join(tmpdir(), 'tuggo-icons-'));
  try {
    const page = join(work, 'page.html');
    const shot = join(work, 'shot.png');
    const svg = readFileSync(logo, 'utf8');
    writeFileSync(page, `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">
<div style="width:${size}px;height:${size}px">${svg.replace('<svg', `<svg width="${size}" height="${size}"`)}</div></body></html>`);
    execFileSync(findBrowser(), [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${join(work, 'profile')}`, '--default-background-color=00000000',
      `--window-size=${size},${size}`, `--screenshot=${shot}`, pathToFileURL(page).href,
    ], { stdio: 'ignore', timeout: 60_000 });
    const img = decodePng(readFileSync(shot));
    if (img.width < size || img.height < size) throw new Error(`Browser drew ${img.width}x${img.height}, expected ${size}x${size}`);
    if (img.width === size && img.height === size) return img;
    // Crop to the top-left square if the browser added a margin.
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) data.set(img.data.subarray(y * img.width * 4, y * img.width * 4 + size * 4), y * size * 4);
    return { width: size, height: size, data };
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// ---------- main ----------

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const master = renderSvg(1024);
  if ((master.data[3] ?? 255) !== 0) throw new Error('The background is not transparent – check the browser flags.');

  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  const pngs = new Map(sizes.map((s) => [s, encodePng(s === 1024 ? master : resize(master, s))]));
  const png = (s: number): Buffer => pngs.get(s) ?? Buffer.alloc(0);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'icons'), { recursive: true });
  writeFileSync(join(out, 'icon.ico'), encodeIco(new Map([16, 24, 32, 48, 64, 128, 256].map((s) => [s, png(s)]))));
  writeFileSync(join(out, 'icon.icns'), encodeIcns(pngs));
  for (const s of [16, 32, 48, 64, 128, 256, 512]) writeFileSync(join(out, 'icons', `${s}x${s}.png`), png(s));
  writeFileSync(join(out, 'icon.png'), png(1024));
  console.log(`Wrote ${out}: icon.ico, icon.icns, icon.png and icons/*.png`);
}
