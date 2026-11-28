#!/usr/bin/env node
/**
 * Deterministic Brand Identity Asset Generator for Poh-company
 * Zero external dependencies (Node.js built-in fs/path/zlib only).
 *
 * Generates matching Pixel-Isometric HQ branding aligned with our Software House base:
 *   - apps/web/public/favicon.svg
 *   - apps/web/public/favicon.ico        (16x16 + 32x32 multi-size ICO)
 *   - apps/web/public/favicon-32x32.png
 *   - apps/web/public/apple-touch-icon.png (180x180)
 *   - apps/web/public/icon-192.png
 *   - apps/web/public/icon-512.png
 *   - apps/web/public/og-image.png       (1200x630 Open Graph / LINE / Discord / X share preview)
 *   - apps/web/public/site.webmanifest
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const OFFICE_ASSETS_DIR = path.join(PUBLIC_DIR, 'assets/office');

// ============================================================================
// Pure Node RGBA PNG Encoder + Decoder (8-bit RGBA) + Multi-Size ICO Encoder
// ============================================================================
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createPngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBytes = Buffer.alloc(4);
  lenBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBytes, typeBytes, data, crcBytes]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, y * stride + stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    createPngChunk('IHDR', ihdr),
    createPngChunk('IDAT', compressed),
    createPngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodeRgbaPng(pngBuffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  const idatChunks = [];
  while (offset < pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString('ascii', offset + 4, offset + 8);
    const data = pngBuffer.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * 4;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (stride + 1);
    const filter = raw[rowOffset];
    const dstOffset = y * stride;
    if (filter === 0) {
      raw.copy(rgba, dstOffset, rowOffset + 1, rowOffset + 1 + stride);
    } else {
      // Minimal Paeth/Sub/Up fallback if ever needed
      for (let x = 0; x < stride; x += 1) {
        const val = raw[rowOffset + 1 + x];
        const left = x >= 4 ? rgba[dstOffset + x - 4] : 0;
        const up = y > 0 ? rgba[dstOffset - stride + x] : 0;
        if (filter === 1) rgba[dstOffset + x] = (val + left) & 0xff;
        else if (filter === 2) rgba[dstOffset + x] = (val + up) & 0xff;
        else if (filter === 3) rgba[dstOffset + x] = (val + ((left + up) >> 1)) & 0xff;
        else rgba[dstOffset + x] = val;
      }
    }
  }
  return { width, height, rgba };
}

function encodePngIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(entries.length, 4);

  const dirBuffers = [];
  const dataBuffers = [];
  let dataOffset = 6 + entries.length * 16;

  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(dataOffset, 12);
    dirBuffers.push(dir);
    dataBuffers.push(entry.png);
    dataOffset += entry.png.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

// ============================================================================
// Pixel Canvas Helper
// ============================================================================
function parseHexColor(hex, alpha = 255) {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b, alpha];
}

class PixelCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.rgba = Buffer.alloc(width * height * 4);
  }

  blendPixel(x, y, r, g, b, a = 255) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height || a <= 0) {
      return;
    }
    const idx = (iy * this.width + ix) * 4;
    if (a >= 255) {
      this.rgba[idx] = r;
      this.rgba[idx + 1] = g;
      this.rgba[idx + 2] = b;
      this.rgba[idx + 3] = 255;
      return;
    }
    const srcA = a / 255;
    const dstA = this.rgba[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    this.rgba[idx] = Math.round((r * srcA + this.rgba[idx] * dstA * (1 - srcA)) / outA);
    this.rgba[idx + 1] = Math.round((g * srcA + this.rgba[idx + 1] * dstA * (1 - srcA)) / outA);
    this.rgba[idx + 2] = Math.round((b * srcA + this.rgba[idx + 2] * dstA * (1 - srcA)) / outA);
    this.rgba[idx + 3] = Math.round(outA * 255);
  }

  fillRect(x, y, w, h, hex, alpha = 255) {
    const [r, g, b, a] = parseHexColor(hex, alpha);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.blendPixel(px, py, r, g, b, a);
      }
    }
  }

  fillRoundedRect(x, y, w, h, radius, hex, alpha = 255) {
    const [r, g, b, a] = parseHexColor(hex, alpha);
    const r2 = radius * radius;
    for (let py = Math.floor(y); py < Math.floor(y + h); py += 1) {
      for (let px = Math.floor(x); px < Math.floor(x + w); px += 1) {
        const dx =
          px < x + radius ? x + radius - px : px >= x + w - radius ? px - (x + w - radius - 1) : 0;
        const dy =
          py < y + radius ? y + radius - py : py >= y + h - radius ? py - (y + h - radius - 1) : 0;
        if (dx * dx + dy * dy <= r2) {
          this.blendPixel(px, py, r, g, b, a);
        }
      }
    }
  }

  strokeRoundedRect(x, y, w, h, radius, thickness, hex, alpha = 255) {
    const [r, g, b, a] = parseHexColor(hex, alpha);
    const outerR2 = radius * radius;
    const innerR = Math.max(0, radius - thickness);
    const innerR2 = innerR * innerR;
    for (let py = Math.floor(y); py < Math.floor(y + h); py += 1) {
      for (let px = Math.floor(x); px < Math.floor(x + w); px += 1) {
        const dxO =
          px < x + radius ? x + radius - px : px >= x + w - radius ? px - (x + w - radius - 1) : 0;
        const dyO =
          py < y + radius ? y + radius - py : py >= y + h - radius ? py - (y + h - radius - 1) : 0;
        if (dxO * dxO + dyO * dyO > outerR2) continue;

        const insideInnerBox =
          px >= x + thickness &&
          px < x + w - thickness &&
          py >= y + thickness &&
          py < y + h - thickness;
        if (insideInnerBox) {
          const ix = x + thickness;
          const iy = y + thickness;
          const iw = w - thickness * 2;
          const ih = h - thickness * 2;
          const dxI =
            px < ix + innerR
              ? ix + innerR - px
              : px >= ix + iw - innerR
                ? px - (ix + iw - innerR - 1)
                : 0;
          const dyI =
            py < iy + innerR
              ? iy + innerR - py
              : py >= iy + ih - innerR
                ? py - (iy + ih - innerR - 1)
                : 0;
          if (dxI * dxI + dyI * dyI <= innerR2) continue;
        }
        this.blendPixel(px, py, r, g, b, a);
      }
    }
  }

  fillCircle(cx, cy, radius, hex, alpha = 255) {
    const [r, g, b, a] = parseHexColor(hex, alpha);
    const r2 = radius * radius;
    for (let py = Math.floor(cy - radius); py <= Math.ceil(cy + radius); py += 1) {
      for (let px = Math.floor(cx - radius); px <= Math.ceil(cx + radius); px += 1) {
        const dx = px - cx;
        const dy = py - cy;
        if (dx * dx + dy * dy <= r2) {
          this.blendPixel(px, py, r, g, b, a);
        }
      }
    }
  }

  radialGlow(cx, cy, radius, hex, maxAlpha) {
    const [r, g, b] = parseHexColor(hex, 255);
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + radius));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + radius));
    for (let py = y0; py <= y1; py += 1) {
      for (let px = x0; px <= x1; px += 1) {
        const dist = Math.hypot(px - cx, py - cy);
        if (dist >= radius) continue;
        const t = 1 - dist / radius;
        const a = Math.round(t * t * maxAlpha);
        if (a > 0) {
          this.blendPixel(px, py, r, g, b, a);
        }
      }
    }
  }

  blitNearest(src, dx, dy, scale = 1, srcRect = null) {
    const sx0 = srcRect ? srcRect.x : 0;
    const sy0 = srcRect ? srcRect.y : 0;
    const sw = srcRect ? srcRect.w : src.width;
    const sh = srcRect ? srcRect.h : src.height;
    const dw = Math.round(sw * scale);
    const dh = Math.round(sh * scale);

    for (let py = 0; py < dh; py += 1) {
      const sy = sy0 + Math.min(sh - 1, Math.floor(py / scale));
      for (let px = 0; px < dw; px += 1) {
        const sx = sx0 + Math.min(sw - 1, Math.floor(px / scale));
        const idx = (sy * src.width + sx) * 4;
        const a = src.rgba[idx + 3];
        if (a === 0) continue;
        this.blendPixel(
          dx + px,
          dy + py,
          src.rgba[idx],
          src.rgba[idx + 1],
          src.rgba[idx + 2],
          a,
        );
      }
    }
  }

  toPng() {
    return encodeRgbaPng(this.width, this.height, this.rgba);
  }
}

// ============================================================================
// 1. Canonical 16x16 Pixel-Isometric HQ Logo Matrix
//    Matches our dark Software House Base:
//      - Dark slate background badge (#09090b + #1e293b frame)
//      - Isometric tech base cube: top roof (#1e293b / #334155) + glowing emerald
//        beacon core (#34d399 / #10b981)
//      - Left glass facade (#132238) with cyan code-monitor windows (#38bdf8)
//      - Right dark slate wall (#18181b) with warm CEO amber light (#fbbf24)
// ============================================================================
const LOGO_PALETTE = {
  '.': null, // transparent (filled by dark rounded badge)
  K: '#0b1120', // deep outline
  T: '#334155', // roof top highlight
  R: '#1e293b', // roof top surface
  G: '#34d399', // emerald core bright
  E: '#10b981', // emerald core mid
  D: '#059669', // emerald core shadow
  L: '#162742', // left glass wall
  C: '#38bdf8', // cyan glowing window
  B: '#7dd3fc', // bright cyan glint
  S: '#18181b', // right slate wall
  W: '#27272a', // right wall trim
  A: '#fbbf24', // CEO warm amber window
  F: '#f59e0b', // amber accent
};

// 20x20 pixel-art isometric Software House HQ building (clean 2:1 isometric cube)
// Top roof: dark slate diamond with glowing emerald core diamond
// Left facade: deep glass wall with two crisp cyan office windows
// Right facade: dark studio slate wall with warm amber CEO corner window
const LOGO_GRID_20 = [
  '....................',
  '........KKKK........',
  '......KKTTTTKK......',
  '....KKTTRRRRRTKK....',
  '..KKTTRRGGGGRRTTKK..',
  '.KTTRRGGEGGEEGRRTTK.',
  '.KTRRRGGEEEEGGRRRTK.',
  '.KLLKKRRGDDGRRKKWWK.',
  '.KLLLLKKRRRRKKWWWWK.',
  '.KLLCCLLKKKKWWAAWWK.',
  '.KLLCBLLKLLKWWAFFWK.',
  '.KLLLLLLKLLKWWWWWWK.',
  '.KLLCCLLKLLKWSSSSWK.',
  '.KLLCBLLKLLKWSSSWWK.',
  '..KLLLLLKLLKWSSSSK..',
  '...KKLLLKLLKWSSKK...',
  '.....KKLKLLKWKK.....',
  '.......KKLLKK.......',
  '.........KK.........',
  '....................',
];

function renderLogoCanvas(size, { withRoundedBg = true, paddingRatio = 0.08 } = {}) {
  const canvas = new PixelCanvas(size, size);
  const radius = Math.round(size * 0.22);

  if (withRoundedBg) {
    canvas.fillRoundedRect(0, 0, size, size, radius, '#09090b', 255);
    canvas.radialGlow(size * 0.5, size * 0.34, size * 0.46, '#10b981', 52);
    canvas.radialGlow(size * 0.28, size * 0.65, size * 0.36, '#38bdf8', 32);
    const borderPx = Math.max(1, Math.round(size * 0.032));
    canvas.strokeRoundedRect(0, 0, size, size, radius, borderPx, '#27272a', 255);
  }

  const gridSize = LOGO_GRID_20.length;
  const innerSize = size * (1 - paddingRatio * 2);
  const cell = innerSize / gridSize;
  const offset = (size - cell * gridSize) / 2;

  for (let row = 0; row < gridSize; row += 1) {
    const line = LOGO_GRID_20[row];
    for (let col = 0; col < gridSize; col += 1) {
      const ch = line[col];
      const hex = LOGO_PALETTE[ch];
      if (!hex) continue;
      const x0 = Math.floor(offset + col * cell);
      const y0 = Math.floor(offset + row * cell);
      const x1 = Math.floor(offset + (col + 1) * cell);
      const y1 = Math.floor(offset + (row + 1) * cell);
      canvas.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), hex, 255);
    }
  }

  return canvas;
}

function generateFaviconSvg() {
  const gridSize = LOGO_GRID_20.length;
  const step = 28 / gridSize;
  const rects = [];
  for (let row = 0; row < gridSize; row += 1) {
    const line = LOGO_GRID_20[row];
    for (let col = 0; col < gridSize; col += 1) {
      const hex = LOGO_PALETTE[line[col]];
      if (!hex) continue;
      const x = 2 + col * step;
      const y = 2 + row * step;
      rects.push(
        `    <rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${(step + 0.04).toFixed(2)}" height="${(step + 0.04).toFixed(2)}" fill="${hex}" />`,
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" shape-rendering="crispEdges">
  <defs>
    <radialGradient id="poh-glow" cx="50%" cy="32%" r="60%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#09090b" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect x="0.5" y="0.5" width="31" height="31" rx="7" fill="#09090b" stroke="#27272a" stroke-width="1" />
  <rect x="1" y="1" width="30" height="30" rx="6.5" fill="url(#poh-glow)" />
  <g>
${rects.join('\n')}
  </g>
</svg>
`;
}

// ============================================================================
// 2. Crisp 5x7 Pixel Bitmap Font for OG Share Card Typography
// ============================================================================
const PIXEL_FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '·': ['00000', '00000', '00100', '00100', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function drawPixelText(canvas, text, x, y, scale, hex, alpha = 255, letterSpacing = 1) {
  const upper = text.toUpperCase();
  let cursorX = x;
  for (const ch of upper) {
    const glyph = PIXEL_FONT_5X7[ch] ?? PIXEL_FONT_5X7[' '];
    for (let row = 0; row < glyph.length; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < bits.length; col += 1) {
        if (bits[col] === '1') {
          canvas.fillRect(cursorX + col * scale, y + row * scale, scale, scale, hex, alpha);
        }
      }
    }
    cursorX += (5 + letterSpacing) * scale;
  }
  return cursorX - x;
}

// ============================================================================
// 3. 1200x630 Open Graph Share Preview Card
//    Composites REAL pixel-art tiles, glass walls, executive desk, monitors,
//    props, and agent characters from our actual Software House base!
// ============================================================================
function loadOfficeAsset(relPath) {
  const fullPath = path.join(OFFICE_ASSETS_DIR, relPath);
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return decodeRgbaPng(fs.readFileSync(fullPath));
}

function generateOgImage() {
  const W = 1200;
  const H = 630;
  const canvas = new PixelCanvas(W, H);

  // Deep dark command-center background
  canvas.fillRect(0, 0, W, H, '#07090e', 255);

  // Subtle isometric grid lines across background
  for (let gx = -H; gx < W + H; gx += 48) {
    for (let gy = 0; gy < H; gy += 2) {
      const px1 = gx + gy * 2;
      const px2 = gx - gy * 2;
      canvas.blendPixel(px1, gy, 30, 41, 59, 26);
      canvas.blendPixel(px2, gy, 30, 41, 59, 26);
    }
  }

  // Ambient studio glows (emerald top-left, cyan behind office diorama, amber in CEO room)
  canvas.radialGlow(220, 180, 340, '#10b981', 42);
  canvas.radialGlow(870, 320, 420, '#38bdf8', 46);
  canvas.radialGlow(900, 175, 220, '#f59e0b', 34);

  // Outer sleek frame
  canvas.strokeRoundedRect(24, 24, W - 48, H - 48, 22, 2, '#1e293b', 220);

  // --------------------------------------------------------------------------
  // Right Side: Live Isometric Mini-Office Diorama using REAL Software House PNGs
  // --------------------------------------------------------------------------
  const floorTile = loadOfficeAsset('themes/software-house/base/floor-tile.png');
  const floorAlt = loadOfficeAsset('themes/software-house/base/floor-tile-alt.png');
  const floorCeo = loadOfficeAsset('themes/software-house/base/floor-ceo.png');
  const floorCorr = loadOfficeAsset('themes/software-house/base/floor-corridor.png');
  const wallLeft = loadOfficeAsset('themes/software-house/base/wall-left.png');
  const wallRight = loadOfficeAsset('themes/software-house/base/wall-right.png');
  const glassWallRight = loadOfficeAsset('themes/software-house/partitions/glass-wall-right.png');
  const deskCeo = loadOfficeAsset('themes/software-house/furniture/desk-ceo-working.png');
  const deskWorking = loadOfficeAsset('themes/software-house/furniture/desk-working.png');
  const plant = loadOfficeAsset('themes/software-house/props/plant.png');
  const serverRack = loadOfficeAsset('themes/software-house/props/server-rack.png');
  const whiteboard = loadOfficeAsset('themes/software-house/props/whiteboard-kanban.png');
  const coffee = loadOfficeAsset('themes/software-house/props/coffee-station.png');

  const charCeo = loadOfficeAsset('characters/ceo_manager/working.png');
  const charFe = loadOfficeAsset('characters/frontend_dev/working.png');
  const charBe = loadOfficeAsset('characters/backend_dev/working.png');
  const charQa = loadOfficeAsset('characters/qa_engineer/working.png');

  const SCALE = 2;
  const TILE_W = 64 * SCALE;
  const TILE_H = 32 * SCALE;
  const ORIGIN_X = 875;
  const ORIGIN_Y = 175;
  const GRID_N = 5;

  const isoToScreen = (gx, gy) => ({
    x: ORIGIN_X + (gx - gy) * (TILE_W / 2),
    y: ORIGIN_Y + (gx + gy) * (TILE_H / 2),
  });

  // Draw isometric floor (5x5 mini-base with CEO corner + corridor + studio floor)
  if (floorTile && floorAlt && floorCeo && floorCorr) {
    for (let gy = 0; gy < GRID_N; gy += 1) {
      for (let gx = 0; gx < GRID_N; gx += 1) {
        const pos = isoToScreen(gx, gy);
        const isCeoZone = gx >= 3 && gy <= 1;
        const isCorridor = gx === 2 || gy === 2;
        const tile = isCeoZone
          ? floorCeo
          : isCorridor
            ? floorCorr
            : (gx + gy) % 2 === 0
              ? floorTile
              : floorAlt;
        canvas.blitNearest(
          tile,
          Math.round(pos.x - (tile.width * SCALE) / 2),
          Math.round(pos.y - (tile.height * SCALE) / 2),
          SCALE,
        );
      }
    }
  }

  // Back walls meeting cleanly at the apex corner (zero protruding cross-over)
  if (wallLeft && wallRight) {
    for (let gy = 0; gy < GRID_N; gy += 1) {
      const pos = isoToScreen(0, gy);
      const drawX = Math.round(pos.x - (wallLeft.width * SCALE) / 2);
      const drawY = Math.round(pos.y - wallLeft.height * SCALE + TILE_H / 2);
      // Clip right half of corner wall (gy = 0) at ORIGIN_X so corner meets flush
      const maxWidthPx =
        gy === 0 ? Math.max(0, Math.floor((ORIGIN_X - drawX) / SCALE)) : wallLeft.width;
      canvas.blitNearest(wallLeft, drawX, drawY, SCALE, {
        x: 0,
        y: 0,
        w: Math.min(wallLeft.width, maxWidthPx),
        h: wallLeft.height,
      });
    }
    for (let gx = 0; gx < GRID_N; gx += 1) {
      const pos = isoToScreen(gx, 0);
      const drawX = Math.round(pos.x - (wallRight.width * SCALE) / 2);
      const drawY = Math.round(pos.y - wallRight.height * SCALE + TILE_H / 2);
      const cropLeftPx =
        gx === 0 ? Math.max(0, Math.floor((ORIGIN_X - drawX) / SCALE)) : 0;
      canvas.blitNearest(wallRight, drawX + cropLeftPx * SCALE, drawY, SCALE, {
        x: cropLeftPx,
        y: 0,
        w: Math.max(0, wallRight.width - cropLeftPx),
        h: wallRight.height,
      });
    }
  }

  // Helper to place sprite anchored near tile center
  const placeProp = (sprite, gx, gy, offsetY = 8) => {
    if (!sprite) return;
    const pos = isoToScreen(gx, gy);
    canvas.blitNearest(
      sprite,
      Math.round(pos.x - (sprite.width * SCALE) / 2),
      Math.round(pos.y - sprite.height * SCALE + offsetY * SCALE),
      SCALE,
    );
  };

  // Helper to place frame 0 (first 48px slice) of a character spritesheet
  const placeAgentFrame0 = (sheet, gx, gy, offsetY = 4) => {
    if (!sheet) return;
    const frameW = Math.min(sheet.height, Math.floor(sheet.width / 2)) || 48;
    const pos = isoToScreen(gx, gy);
    canvas.blitNearest(
      sheet,
      Math.round(pos.x - (frameW * SCALE) / 2),
      Math.round(pos.y - sheet.height * SCALE + offsetY * SCALE),
      SCALE,
      { x: 0, y: 0, w: frameW, h: sheet.height },
    );
  };

  // Depth-ordered props & working pixel agents (clean, zero overlap)
  placeProp(serverRack, 0.2, 0.4, 10);
  placeProp(whiteboard, 1.5, 0.15, 10);
  placeProp(plant, 4.1, 0.2, 10);

  // CEO executive suite (top-right behind glass wall)
  placeProp(deskCeo, 3.55, 0.85, 12);
  placeAgentFrame0(charCeo, 3.85, 0.55, 8);
  placeProp(glassWallRight, 3, 2, 10);
  placeProp(glassWallRight, 4, 2, 10);

  // Engineering & QA workstations
  placeProp(deskWorking, 1.25, 1.75, 12);
  placeAgentFrame0(charFe, 1.5, 1.48, 8);

  placeProp(deskWorking, 3.25, 3.15, 12);
  placeAgentFrame0(charBe, 3.5, 2.88, 8);

  placeProp(deskWorking, 1.45, 3.55, 12);
  placeAgentFrame0(charQa, 1.7, 3.28, 8);

  placeProp(plant, 0.25, 3.85, 10);
  placeProp(plant, 4.25, 4.25, 10);

  // --------------------------------------------------------------------------
  // Left Side: Brand Logo Badge + Crisp Pixel Title + Live Telemetry Pill
  // --------------------------------------------------------------------------
  // Soft left scrim so text is 100% legible
  for (let px = 26; px < 590; px += 1) {
    const fade = px < 440 ? 1 : Math.max(0, 1 - (px - 440) / 150);
    const a = Math.round(fade * 195);
    if (a <= 0) continue;
    for (let py = 26; py < H - 26; py += 1) {
      canvas.blendPixel(px, py, 7, 9, 14, a);
    }
  }

  // Brand icon emblem (92x92)
  const logoBadge = renderLogoCanvas(92, { withRoundedBg: true, paddingRatio: 0.1 });
  canvas.blitNearest(logoBadge, 72, 102, 1);

  // Live online pill next to logo (generous right padding)
  canvas.fillRoundedRect(184, 124, 206, 34, 17, '#0f172a', 235);
  canvas.strokeRoundedRect(184, 124, 206, 34, 17, 1, '#10b981', 150);
  canvas.fillCircle(206, 141, 5, '#34d399', 255);
  drawPixelText(canvas, 'LIVE AI BASE', 224, 134, 2, '#6ee7b7', 255, 1);

  // Main brand title: POH-COMPANY
  drawPixelText(canvas, 'POH-COMPANY', 72, 232, 7, '#f8fafc', 255, 1);

  // Emerald accent underline bar
  canvas.fillRoundedRect(72, 298, 128, 6, 3, '#10b981', 255);
  canvas.fillRoundedRect(208, 298, 36, 6, 3, '#38bdf8', 220);

  // Subtitle lines
  drawPixelText(canvas, 'AI SOFTWARE HOUSE', 72, 334, 3, '#cbd5e1', 255, 1);
  drawPixelText(canvas, '2.5D ISOMETRIC COMMAND CENTER', 72, 372, 2, '#94a3b8', 255, 1);

  // Feature badges row (minimal dark pills with clean padding)
  const pills = [
    { label: '9 AGENTS', color: '#34d399', x: 72, w: 142 },
    { label: 'SELF-HEALING', color: '#38bdf8', x: 226, w: 190 },
    { label: 'LOCAL WORKER', color: '#fbbf24', x: 428, w: 190 },
  ];
  for (const pill of pills) {
    canvas.fillRoundedRect(pill.x, 428, pill.w, 38, 10, '#111827', 240);
    canvas.strokeRoundedRect(pill.x, 428, pill.w, 38, 10, 1, '#27272a', 255);
    canvas.fillCircle(pill.x + 16, 447, 4, pill.color, 255);
    drawPixelText(canvas, pill.label, pill.x + 30, 440, 2, '#e2e8f0', 255, 1);
  }

  // Mini 9-dot pipeline telemetry strip at bottom-left
  canvas.fillRoundedRect(72, 508, 368, 40, 20, '#09090b', 235);
  canvas.strokeRoundedRect(72, 508, 368, 40, 20, 1, '#27272a', 255);
  for (let i = 0; i < 9; i += 1) {
    const cx = 98 + i * 24;
    if (i > 0) {
      canvas.fillRect(cx - 18, 527, 12, 2, i <= 6 ? '#10b981' : '#27272a', 180);
    }
    const dotColor = i < 6 ? '#34d399' : i === 6 ? '#38bdf8' : '#52525b';
    canvas.fillCircle(cx, 528, 5, dotColor, 255);
  }
  drawPixelText(canvas, '9/9 LIVE', 322, 521, 2, '#a1a1aa', 255, 1);

  return canvas.toPng();
}

function generateWebManifest() {
  return `${JSON.stringify(
    {
      name: 'Poh-company',
      short_name: 'Poh-company',
      description: 'Multi-Company AI Software House Command Center with live 2.5D Isometric Office.',
      start_url: '/',
      display: 'standalone',
      background_color: '#09090b',
      theme_color: '#09090b',
      icons: [
        {
          src: '/icon-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any maskable',
        },
        {
          src: '/icon-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any maskable',
        },
      ],
    },
    null,
    2,
  )}\n`;
}

// ============================================================================
// Write all brand assets to apps/web/public/
// ============================================================================
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

const svgContent = generateFaviconSvg();
const png16 = renderLogoCanvas(16, { withRoundedBg: true, paddingRatio: 0.06 }).toPng();
const png32 = renderLogoCanvas(32, { withRoundedBg: true, paddingRatio: 0.08 }).toPng();
const png180 = renderLogoCanvas(180, { withRoundedBg: true, paddingRatio: 0.1 }).toPng();
const png192 = renderLogoCanvas(192, { withRoundedBg: true, paddingRatio: 0.1 }).toPng();
const png512 = renderLogoCanvas(512, { withRoundedBg: true, paddingRatio: 0.1 }).toPng();
const icoBuffer = encodePngIco([
  { size: 16, png: png16 },
  { size: 32, png: png32 },
]);
const ogPng = generateOgImage();
const manifestText = generateWebManifest();

const outputs = [
  ['favicon.svg', svgContent],
  ['favicon.ico', icoBuffer],
  ['favicon-32x32.png', png32],
  ['apple-touch-icon.png', png180],
  ['icon-192.png', png192],
  ['icon-512.png', png512],
  ['og-image.png', ogPng],
  ['site.webmanifest', manifestText],
];

for (const [name, content] of outputs) {
  const outPath = path.join(PUBLIC_DIR, name);
  fs.writeFileSync(outPath, content);
  const bytes = typeof content === 'string' ? Buffer.byteLength(content) : content.length;
  console.log(`[brand-assets] wrote ${name} (${bytes.toLocaleString()} bytes)`);
}
