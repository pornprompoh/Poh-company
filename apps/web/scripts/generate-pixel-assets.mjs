#!/usr/bin/env node
/**
 * Deterministic 16-bit/32-bit Isometric Pixel Art Asset Generator (Multi-Theme)
 * Zero native dependencies (uses Node.js built-in zlib/fs/path only).
 * Outputs crisp RGBA PNG files into apps/web/public/assets/office/ for:
 *   - themes/software-house/  (Dark tech studio)
 *   - themes/cyberpunk-lab/   (Neon cyber grid)
 *   - themes/cozy-loft/       (Warm wood loft)
 *   - characters/<9 roles + default>/
 *   - fx/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  createBlueprintBoard,
  createCeoExecutiveDesk,
  createCeoFloorTile,
  createCorridorFloorTile,
  createGlassDoorFrame,
  createGlassWall,
  createLowPartition,
  createTrophyShelf,
  createWallSign,
  createWaterCooler,
  createWhiteboardKanban,
  createWhiteboardWireframe,
} from './pixel-assets-zoned.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_ROOT = path.resolve(__dirname, '../public/assets/office');

// ============================================================================
// Minimal Zero-Dependency RGBA PNG Encoder (CRC32 + IHDR + IDAT + IEND)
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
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

// ============================================================================
// Pixel-Art Drawing Canvas (Logical Grid + Integer Upscaler)
// ============================================================================
function parseColor(hex, alpha = 255) {
  if (Array.isArray(hex)) {
    return hex;
  }
  const clean = hex.replace(/^#/, '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const a = clean.length === 8 ? Number.parseInt(clean.slice(6, 8), 16) : alpha;
  return [r, g, b, a];
}

function shadeHex(hex, delta) {
  const [r, g, b, a] = parseColor(hex);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v + delta)));
  return [clamp(r), clamp(g), clamp(b), a];
}

class PixelCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4, 0);
  }

  getPixel(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) {
      return [0, 0, 0, 0];
    }
    const idx = (iy * this.width + ix) * 4;
    return [this.data[idx], this.data[idx + 1], this.data[idx + 2], this.data[idx + 3]];
  }

  px(x, y, color, alphaOverride) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) {
      return;
    }
    const [r, g, b, baseA] = parseColor(color);
    const a = alphaOverride !== undefined ? alphaOverride : baseA;
    if (a <= 0) {
      return;
    }
    const idx = (iy * this.width + ix) * 4;
    if (a >= 255 || this.data[idx + 3] === 0) {
      this.data[idx] = r;
      this.data[idx + 1] = g;
      this.data[idx + 2] = b;
      this.data[idx + 3] = a;
      return;
    }
    const srcA = a / 255;
    const dstA = this.data[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    this.data[idx] = Math.round((r * srcA + this.data[idx] * dstA * (1 - srcA)) / outA);
    this.data[idx + 1] = Math.round((g * srcA + this.data[idx + 1] * dstA * (1 - srcA)) / outA);
    this.data[idx + 2] = Math.round((b * srcA + this.data[idx + 2] * dstA * (1 - srcA)) / outA);
    this.data[idx + 3] = Math.round(outA * 255);
  }

  rect(x, y, w, h, color, alphaOverride) {
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        this.px(x + dx, y + dy, color, alphaOverride);
      }
    }
  }

  line(x0, y0, x1, y1, color, alphaOverride) {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      this.px(ix0, iy0, color, alphaOverride);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        ix0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  ellipse(cx, cy, rx, ry, color, alphaOverride) {
    const minX = Math.floor(cx - rx);
    const maxX = Math.ceil(cx + rx);
    const minY = Math.floor(cy - ry);
    const maxY = Math.ceil(cy + ry);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        if (nx * nx + ny * ny <= 1.0) {
          this.px(x, y, color, alphaOverride);
        }
      }
    }
  }

  fillPolygon(points, color, alphaOverride) {
    let minY = this.height;
    let maxY = 0;
    for (const [, py] of points) {
      if (py < minY) minY = Math.floor(py);
      if (py > maxY) maxY = Math.ceil(py);
    }
    minY = Math.max(0, minY);
    maxY = Math.min(this.height - 1, maxY);

    for (let y = minY; y <= maxY; y += 1) {
      const scanY = y + 0.5;
      const intersections = [];
      for (let i = 0; i < points.length; i += 1) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        if ((y1 <= scanY && y2 > scanY) || (y2 <= scanY && y1 > scanY)) {
          const x = x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1);
          intersections.push(x);
        }
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i < intersections.length; i += 2) {
        if (i + 1 >= intersections.length) break;
        const startX = Math.max(0, Math.floor(intersections[i]));
        const endX = Math.min(this.width - 1, Math.ceil(intersections[i + 1]) - 1);
        for (let x = startX; x <= endX; x += 1) {
          this.px(x, y, color, alphaOverride);
        }
      }
    }
  }

  isoBox(cx, topY, halfW, halfH, height, colors) {
    const top = [
      [cx, topY],
      [cx + halfW, topY + halfH],
      [cx, topY + halfH * 2],
      [cx - halfW, topY + halfH],
    ];
    const left = [
      [cx - halfW, topY + halfH],
      [cx, topY + halfH * 2],
      [cx, topY + halfH * 2 + height],
      [cx - halfW, topY + halfH + height],
    ];
    const right = [
      [cx, topY + halfH * 2],
      [cx + halfW, topY + halfH],
      [cx + halfW, topY + halfH + height],
      [cx, topY + halfH * 2 + height],
    ];

    this.fillPolygon(left, colors.left);
    this.fillPolygon(right, colors.right);
    this.fillPolygon(top, colors.top);

    if (colors.highlight) {
      this.line(cx, topY, cx + halfW, topY + halfH, colors.highlight);
      this.line(cx, topY, cx - halfW, topY + halfH, colors.highlight);
    }
    if (colors.outline) {
      this.line(cx, topY, cx + halfW, topY + halfH, colors.outline);
      this.line(cx + halfW, topY + halfH, cx + halfW, topY + halfH + height, colors.outline);
      this.line(cx + halfW, topY + halfH + height, cx, topY + halfH * 2 + height, colors.outline);
      this.line(cx, topY + halfH * 2 + height, cx - halfW, topY + halfH + height, colors.outline);
      this.line(cx - halfW, topY + halfH + height, cx - halfW, topY + halfH, colors.outline);
      this.line(cx - halfW, topY + halfH, cx, topY, colors.outline);
      this.line(cx, topY + halfH * 2, cx, topY + halfH * 2 + height, colors.outline, 190);
    }
  }

  addOutline(outlineColor = '#141824', minAlpha = 140) {
    const copy = Buffer.from(this.data);
    const [or, og, ob, oa] = parseColor(outlineColor);
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];

    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const idx = (y * this.width + x) * 4;
        if (copy[idx + 3] >= minAlpha) continue;
        let touchesOpaque = false;
        for (const [dx, dy] of dirs) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= this.width || ny >= this.height) continue;
          const nIdx = (ny * this.width + nx) * 4;
          if (copy[nIdx + 3] >= minAlpha) {
            touchesOpaque = true;
            break;
          }
        }
        if (touchesOpaque) {
          this.data[idx] = or;
          this.data[idx + 1] = og;
          this.data[idx + 2] = ob;
          this.data[idx + 3] = oa;
        }
      }
    }
  }

  compositeFrom(other) {
    for (let y = 0; y < other.height; y += 1) {
      for (let x = 0; x < other.width; x += 1) {
        const p = other.getPixel(x, y);
        if (p[3] > 0) this.px(x, y, p);
      }
    }
  }

  upscale(factor) {
    if (factor <= 1) return this;
    const out = new PixelCanvas(this.width * factor, this.height * factor);
    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const srcIdx = (y * this.width + x) * 4;
        const a = this.data[srcIdx + 3];
        if (a === 0) continue;
        const r = this.data[srcIdx];
        const g = this.data[srcIdx + 1];
        const b = this.data[srcIdx + 2];
        for (let fy = 0; fy < factor; fy += 1) {
          for (let fx = 0; fx < factor; fx += 1) {
            const dstIdx = ((y * factor + fy) * out.width + (x * factor + fx)) * 4;
            out.data[dstIdx] = r;
            out.data[dstIdx + 1] = g;
            out.data[dstIdx + 2] = b;
            out.data[dstIdx + 3] = a;
          }
        }
      }
    }
    return out;
  }

  toPngBuffer() {
    return encodeRgbaPng(this.width, this.height, this.data);
  }
}

function writeAssetFile(relativePath, buffer) {
  const fullPath = path.join(OUTPUT_ROOT, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);
}

// ============================================================================
// THEME 1: SOFTWARE-HOUSE (Dark Tech Studio — Default)
// ============================================================================
function createSoftwareHouseFloor(isAlt) {
  const c = new PixelCanvas(52, 26);
  const base = isAlt ? '#272f40' : '#2e374a';
  const grain = isAlt ? '#232a39' : '#343f54';
  const bevelLight = isAlt ? '#384359' : '#414e68';
  const bevelDark = '#1a202c';

  c.fillPolygon(
    [
      [26, 0],
      [52, 13],
      [26, 26],
      [0, 13],
    ],
    base,
  );
  for (let y = 1; y < 25; y += 1) {
    for (let x = 2; x < 50; x += 1) {
      const [, , , a] = c.getPixel(x, y);
      if (a > 0 && (x + y * 2) % 7 === 0) c.px(x, y, grain);
    }
  }
  c.line(26, 0, 51, 12, bevelLight);
  c.line(26, 0, 1, 12, bevelLight);
  c.line(1, 13, 25, 25, bevelDark);
  c.line(51, 13, 26, 25, bevelDark);
  c.px(26, 2, '#4c5b78');
  c.px(26, 23, '#151a24');
  return c.upscale(2).toPngBuffer();
}

function createSoftwareHouseWall(side) {
  const c = new PixelCanvas(28, 48);
  const wallFace = side === 'left' ? '#363f52' : '#2d3546';
  const wallTrim = side === 'left' ? '#56637d' : '#4a566e';
  const wallDark = '#1c222e';
  const baseboard = '#1f2533';
  const outline = '#121620';

  const wallH = 31;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = side === 'left' ? 16 : 3;
  const yTopEnd = side === 'left' ? 3 : 16;

  c.fillPolygon(
    [
      [xStart, yTopStart],
      [xEnd, yTopEnd],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    wallFace,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart - 2],
      [xEnd, yTopEnd - 2],
      [xEnd, yTopEnd + 1],
      [xStart, yTopStart + 1],
    ],
    wallTrim,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart + wallH - 4],
      [xEnd, yTopEnd + wallH - 4],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    baseboard,
  );
  c.line(xStart + 1, yTopStart + wallH - 5, xEnd - 1, yTopEnd + wallH - 5, side === 'left' ? '#38bdf8' : '#22d3ee', 130);

  if (side === 'left') {
    const wx0 = 5;
    const wx1 = 23;
    const wyTop0 = yTopStart - Math.round(((wx0 - xStart) / 26) * 13) + 5;
    const wyTop1 = yTopStart - Math.round(((wx1 - xStart) / 26) * 13) + 5;
    const winH = 16;
    c.fillPolygon(
      [
        [wx0 - 1, wyTop0 - 1],
        [wx1 + 1, wyTop1 - 1],
        [wx1 + 1, wyTop1 + winH + 1],
        [wx0 - 1, wyTop0 + winH + 1],
      ],
      wallDark,
    );
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#243850',
    );
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + 7],
        [wx0, wyTop0 + 7],
      ],
      '#395778',
    );
    for (let bx = wx0 + 2; bx < wx1 - 2; bx += 4) {
      const baseY = wyTop0 - Math.round(((bx - wx0) / (wx1 - wx0)) * (wyTop0 - wyTop1)) + winH;
      const bh = 4 + ((bx * 3) % 5);
      c.rect(bx, baseY - bh, 3, bh, '#1b283b');
      c.px(bx + 1, baseY - bh + 1, '#60a5fa', 160);
    }
    c.line(wx0 + 2, wyTop0 + 6, wx0 + 7, wyTop0 + 1, '#93c5fd', 110);
    const midX = Math.floor((wx0 + wx1) / 2);
    const midTopY = Math.floor((wyTop0 + wyTop1) / 2);
    c.line(midX, midTopY, midX, midTopY + winH, wallDark);
  } else {
    const px0 = 5;
    const px1 = 23;
    const pyTop0 = yTopStart + Math.round(((px0 - xStart) / 26) * 13) + 6;
    const pyTop1 = yTopStart + Math.round(((px1 - xStart) / 26) * 13) + 6;
    const panelH = 14;
    c.fillPolygon(
      [
        [px0 - 1, pyTop0 - 1],
        [px1 + 1, pyTop1 - 1],
        [px1 + 1, pyTop1 + panelH + 1],
        [px0 - 1, pyTop0 + panelH + 1],
      ],
      wallDark,
    );
    c.fillPolygon(
      [
        [px0, pyTop0],
        [px1, pyTop1],
        [px1, pyTop1 + panelH],
        [px0, pyTop0 + panelH],
      ],
      '#151c28',
    );
    c.line(px0 + 2, pyTop0 + 3, px1 - 2, pyTop1 + 3, '#38bdf8', 220);
    c.line(px0 + 3, pyTop0 + 7, px1 - 5, pyTop1 + 7, '#22c55e', 180);
    c.line(px0 + 2, pyTop0 + 10, px1 - 3, pyTop1 + 10, '#818cf8', 180);
    c.px(px0 + 4, pyTop0 + 6, '#f59e0b');
    c.px(px0 + 11, pyTop0 + 10, '#38bdf8');
  }

  c.line(xStart, yTopStart - 2, xEnd, yTopEnd - 2, outline);
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, outline);
  c.line(xStart, yTopStart - 2, xStart, yTopStart + wallH, outline, 180);
  c.line(xEnd, yTopEnd - 2, xEnd, yTopEnd + wallH, outline, 180);
  return c.upscale(2).toPngBuffer();
}

function createSoftwareHouseDesk(state) {
  const c = new PixelCanvas(48, 40);
  c.ellipse(24, 31, 18, 8, '#090b10', 110);
  c.rect(10, 22, 2, 10, '#252b38');
  c.rect(23, 28, 2, 9, '#151922');
  c.rect(36, 22, 2, 10, '#151922');

  c.isoBox(33, 20, 4, 2, 8, {
    top: '#323a4c',
    left: '#232938',
    right: '#1a1f2b',
    outline: '#11151d',
  });
  c.px(31, 25, state === 'alert' ? '#ef4444' : state === 'working' ? '#22c55e' : '#38bdf8');
  c.px(31, 27, '#475569');

  c.isoBox(24, 10, 17, 8, 3, {
    top: '#a9825c',
    left: '#85603e',
    right: '#694a2f',
    highlight: '#c59e78',
    outline: '#161922',
  });
  c.line(15, 17, 25, 12, '#997350', 140);
  c.line(19, 21, 31, 15, '#997350', 140);

  c.fillPolygon(
    [
      [23, 15],
      [33, 20],
      [24, 24],
      [14, 19],
    ],
    '#202634',
  );
  c.line(18, 19, 25, 22, '#64748b');
  c.line(19, 18, 26, 21, '#94a3b8');
  c.rect(28, 20, 2, 2, '#94a3b8');
  c.rect(11, 15, 3, 3, '#e2e8f0');
  c.px(12, 15, '#78350f');
  c.rect(22, 12, 4, 3, '#1e2430');
  c.rect(20, 14, 7, 2, '#334155');

  const monX = 14;
  const monY = 2;
  const monW = 20;
  const monH = 11;
  c.rect(monX, monY, monW, monH, '#1b202c');
  c.rect(monX + 1, monY + 1, monW - 2, monH - 2, '#0f141e');
  c.line(monX, monY, monX + monW - 1, monY, '#475569');

  if (state === 'idle') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#1e293b');
    c.line(monX + 4, monY + 4, monX + 10, monY + 4, '#475569');
    c.line(monX + 4, monY + 6, monX + 13, monY + 6, '#334155');
    c.px(monX + monW - 3, monY + monH - 2, '#38bdf8');
  } else if (state === 'working') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#0c2338');
    c.line(monX + 3, monY + 3, monX + 9, monY + 3, '#38bdf8');
    c.line(monX + 11, monY + 3, monX + 15, monY + 3, '#34d399');
    c.line(monX + 4, monY + 5, monX + 14, monY + 5, '#7dd3fc');
    c.line(monX + 3, monY + 7, monX + 11, monY + 7, '#a78bfa');
    c.line(monX + 13, monY + 7, monX + 16, monY + 7, '#fbbf24');
    c.ellipse(24, 17, 9, 4, '#38bdf8', 48);
    c.px(monX + monW - 3, monY + monH - 2, '#22c55e');
  } else {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#3b1118');
    c.rect(monX + 3, monY + 3, monW - 6, 1, '#ef4444');
    c.rect(monX + 3, monY + monH - 4, monW - 6, 1, '#ef4444');
    c.rect(monX + 9, monY + 3, 2, 4, '#fbbf24');
    c.rect(monX + 9, monY + 8, 2, 1, '#fbbf24');
    c.ellipse(24, 17, 10, 4, '#ef4444', 58);
    c.px(monX + monW - 3, monY + monH - 2, '#ef4444');
  }

  return c.upscale(2).toPngBuffer();
}

function createSoftwareHouseServerRack() {
  const c = new PixelCanvas(32, 44);
  c.ellipse(16, 37, 11, 5, '#090b10', 110);
  c.isoBox(16, 4, 10, 5, 24, {
    top: '#444e63',
    left: '#2b3242',
    right: '#1e2330',
    highlight: '#63718d',
    outline: '#12151e',
  });
  const ledColors = ['#22c55e', '#38bdf8', '#22c55e', '#f59e0b', '#22c55e', '#38bdf8'];
  for (let i = 0; i < 6; i += 1) {
    const by = 12 + i * 4;
    c.line(8, by, 14, by + 3, '#151923');
    c.line(8, by + 1, 14, by + 4, '#394256');
    c.px(9, by + 1, ledColors[i]);
    c.px(11, by + 2, i % 2 === 0 ? '#38bdf8' : '#22c55e');
  }
  for (let i = 0; i < 5; i += 1) {
    const by = 13 + i * 4;
    c.line(18, by + 3, 24, by, '#141821');
  }
  return c.upscale(2).toPngBuffer();
}

function createSoftwareHousePlant() {
  const c = new PixelCanvas(24, 32);
  c.ellipse(12, 27, 7, 3, '#090b10', 110);
  c.isoBox(12, 16, 6, 3, 6, {
    top: '#523a29',
    left: '#cbd5e1',
    right: '#94a3b8',
    highlight: '#e2e8f0',
    outline: '#151922',
  });
  c.line(6, 19, 12, 22, '#f1f5f9');
  c.line(12, 22, 18, 19, '#cbd5e1');

  const leaves = new PixelCanvas(24, 32);
  leaves.ellipse(12, 12, 6, 5, '#15803d');
  leaves.ellipse(8, 13, 4, 3, '#16a34a');
  leaves.ellipse(16, 13, 4, 3, '#166534');
  leaves.ellipse(12, 8, 4, 4, '#22c55e');
  leaves.ellipse(10, 10, 3, 2, '#4ade80');
  leaves.ellipse(15, 10, 2, 2, '#22c55e');
  leaves.px(11, 7, '#86efac');
  leaves.px(13, 9, '#86efac');
  leaves.addOutline('#102117', 160);
  c.compositeFrom(leaves);
  return c.upscale(2).toPngBuffer();
}

function createSoftwareHouseCoffeeStation() {
  const c = new PixelCanvas(32, 38);
  c.ellipse(16, 32, 12, 5, '#090b10', 110);
  c.isoBox(16, 15, 11, 5, 11, {
    top: '#cbd5e1',
    left: '#64748b',
    right: '#475569',
    highlight: '#f1f5f9',
    outline: '#141822',
  });
  c.rect(20, 6, 6, 9, '#38bdf8');
  c.rect(21, 7, 2, 7, '#7dd3fc');
  c.rect(24, 7, 1, 7, '#0284c7');
  c.rect(21, 5, 4, 1, '#e2e8f0');
  c.rect(20, 15, 6, 3, '#e2e8f0');
  c.px(22, 16, '#ef4444');
  c.px(24, 16, '#3b82f6');
  c.rect(9, 10, 7, 8, '#1e293b');
  c.rect(10, 11, 5, 2, '#475569');
  c.px(14, 11, '#22c55e');
  c.rect(11, 15, 3, 3, '#f8fafc');
  c.px(12, 15, '#92400e');
  c.px(12, 8, '#e2e8f0', 160);
  c.px(13, 6, '#e2e8f0', 110);
  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// THEME 2: CYBERPUNK-LAB (Neon Cyber Grid — Cyan / Magenta / Dark Violet)
// ============================================================================
function createCyberpunkFloor(isAlt) {
  const c = new PixelCanvas(52, 26);
  const base = isAlt ? '#191229' : '#120d1d';
  const trace = isAlt ? '#24193b' : '#1b1330';
  const neonEdge = isAlt ? '#e879f9' : '#22d3ee';

  c.fillPolygon(
    [
      [26, 0],
      [52, 13],
      [26, 26],
      [0, 13],
    ],
    base,
  );

  // Inner circuit grid diamond
  c.line(26, 5, 41, 13, trace);
  c.line(41, 13, 26, 21, trace);
  c.line(26, 21, 11, 13, trace);
  c.line(11, 13, 26, 5, trace);
  c.line(18, 13, 34, 13, '#2d1e4a');

  // Neon cyan & magenta circuit accents along tile edges
  c.line(26, 0, 51, 12, '#22d3ee', 150);
  c.line(26, 0, 1, 12, '#e879f9', 130);
  c.line(1, 13, 25, 25, '#0b0813');
  c.line(51, 13, 26, 25, '#0b0813');

  // Glowing cyber nodes at center/corners
  c.px(26, 13, neonEdge, 210);
  c.px(26, 2, '#22d3ee', 190);
  c.px(14, 13, '#e879f9', 140);
  c.px(38, 13, '#22d3ee', 140);

  return c.upscale(2).toPngBuffer();
}

function createCyberpunkWall(side) {
  const c = new PixelCanvas(28, 48);
  const wallFace = side === 'left' ? '#1c142e' : '#160f26';
  const wallTrim = side === 'left' ? '#3a275c' : '#2f1f4c';
  const baseboard = '#0d0917';
  const outline = '#090611';

  const wallH = 31;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = side === 'left' ? 16 : 3;
  const yTopEnd = side === 'left' ? 3 : 16;

  c.fillPolygon(
    [
      [xStart, yTopStart],
      [xEnd, yTopEnd],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    wallFace,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart - 2],
      [xEnd, yTopEnd - 2],
      [xEnd, yTopEnd + 1],
      [xStart, yTopStart + 1],
    ],
    wallTrim,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart + wallH - 4],
      [xEnd, yTopEnd + wallH - 4],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    baseboard,
  );

  // Dual horizontal neon LED strips (cyan top trim + magenta bottom trim)
  c.line(xStart + 1, yTopStart + 2, xEnd - 1, yTopEnd + 2, '#22d3ee', 210);
  c.line(xStart + 1, yTopStart + wallH - 5, xEnd - 1, yTopEnd + wallH - 5, '#e879f9', 220);

  if (side === 'left') {
    // Cyber rain-lit window with neon towers
    const wx0 = 5;
    const wx1 = 23;
    const wyTop0 = yTopStart - Math.round(((wx0 - xStart) / 26) * 13) + 6;
    const wyTop1 = yTopStart - Math.round(((wx1 - xStart) / 26) * 13) + 6;
    const winH = 15;
    c.fillPolygon(
      [
        [wx0 - 1, wyTop0 - 1],
        [wx1 + 1, wyTop1 - 1],
        [wx1 + 1, wyTop1 + winH + 1],
        [wx0 - 1, wyTop0 + winH + 1],
      ],
      '#0b0714',
    );
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#150b29',
    );
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + 5],
        [wx0, wyTop0 + 5],
      ],
      '#3b1557',
    );
    for (let bx = wx0 + 2; bx < wx1 - 2; bx += 4) {
      const baseY = wyTop0 - Math.round(((bx - wx0) / (wx1 - wx0)) * (wyTop0 - wyTop1)) + winH;
      const bh = 5 + ((bx * 5) % 6);
      c.rect(bx, baseY - bh, 3, bh, '#0d0718');
      c.px(bx + 1, baseY - bh + 1, bx % 8 === 3 ? '#e879f9' : '#22d3ee');
      c.px(bx + 1, baseY - bh + 3, '#f472b6', 180);
    }
  } else {
    // Right wall: Glowing holographic telemetry screen
    const px0 = 5;
    const px1 = 23;
    const pyTop0 = yTopStart + Math.round(((px0 - xStart) / 26) * 13) + 6;
    const pyTop1 = yTopStart + Math.round(((px1 - xStart) / 26) * 13) + 6;
    const panelH = 14;
    c.fillPolygon(
      [
        [px0 - 1, pyTop0 - 1],
        [px1 + 1, pyTop1 - 1],
        [px1 + 1, pyTop1 + panelH + 1],
        [px0 - 1, pyTop0 + panelH + 1],
      ],
      '#22d3ee',
      160,
    );
    c.fillPolygon(
      [
        [px0, pyTop0],
        [px1, pyTop1],
        [px1, pyTop1 + panelH],
        [px0, pyTop0 + panelH],
      ],
      '#0b1326',
    );
    c.line(px0 + 2, pyTop0 + 3, px1 - 2, pyTop1 + 3, '#22d3ee');
    c.line(px0 + 3, pyTop0 + 7, px1 - 4, pyTop1 + 7, '#e879f9');
    c.line(px0 + 2, pyTop0 + 11, px1 - 3, pyTop1 + 11, '#38bdf8');
    c.px(px0 + 7, pyTop0 + 5, '#f0abfc');
    c.px(px0 + 13, pyTop0 + 9, '#67e8f9');
  }

  c.line(xStart, yTopStart - 2, xEnd, yTopEnd - 2, outline);
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, outline);
  c.line(xStart, yTopStart - 2, xStart, yTopStart + wallH, outline, 180);
  c.line(xEnd, yTopEnd - 2, xEnd, yTopEnd + wallH, outline, 180);
  return c.upscale(2).toPngBuffer();
}

function createCyberpunkDesk(state) {
  const c = new PixelCanvas(48, 40);
  c.ellipse(24, 31, 18, 8, '#080510', 130);

  // Dark metallic cyber legs with cyan edge strip
  c.rect(10, 22, 2, 10, '#2a2042');
  c.rect(23, 28, 2, 9, '#19132a');
  c.rect(36, 22, 2, 10, '#19132a');

  // Neon mini-core PC under desk
  c.isoBox(33, 20, 4, 2, 8, {
    top: '#322552',
    left: '#211838',
    right: '#171029',
    outline: '#0d0917',
  });
  c.line(31, 24, 31, 28, state === 'alert' ? '#ff3b5c' : '#22d3ee');

  // Dark carbon-metallic cyber desk top
  c.isoBox(24, 10, 17, 8, 3, {
    top: '#2e2445',
    left: '#211836',
    right: '#181129',
    highlight: '#52407a',
    outline: '#0d0917',
  });
  // Neon cyan/magenta under-edge trim along front-left and front-right desk edges
  const trimColor = state === 'alert' ? '#ff3b5c' : state === 'working' ? '#22d3ee' : '#a855f7';
  c.line(8, 21, 24, 29, trimColor, 220);
  c.line(24, 29, 40, 21, state === 'alert' ? '#fb923c' : '#e879f9', 220);

  // Glowing holo desk mat & backlit keyboard
  c.fillPolygon(
    [
      [23, 15],
      [33, 20],
      [24, 24],
      [14, 19],
    ],
    '#140f24',
  );
  c.line(18, 19, 25, 22, '#e879f9');
  c.line(19, 18, 26, 21, '#22d3ee');
  c.rect(28, 20, 2, 2, '#67e8f9');

  // Energy drink can on left
  c.rect(11, 14, 3, 4, '#22d3ee');
  c.rect(11, 16, 3, 1, '#e879f9');

  // Holo Monitor Stand & Frameless Bezel
  c.rect(22, 12, 4, 3, '#1a132b');
  c.rect(20, 14, 7, 2, '#3b2b63');

  const monX = 14;
  const monY = 2;
  const monW = 20;
  const monH = 11;
  c.rect(monX, monY, monW, monH, '#161026');
  c.rect(monX + 1, monY + 1, monW - 2, monH - 2, '#0c0817');
  c.line(monX, monY, monX + monW - 1, monY, trimColor);

  if (state === 'idle') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#1f1338');
    c.line(monX + 4, monY + 5, monX + 15, monY + 5, '#a855f7');
    c.px(monX + monW - 3, monY + monH - 2, '#e879f9');
  } else if (state === 'working') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#0c1f3a');
    c.line(monX + 3, monY + 3, monX + 10, monY + 3, '#22d3ee');
    c.line(monX + 12, monY + 3, monX + 16, monY + 3, '#e879f9');
    c.line(monX + 4, monY + 5, monX + 15, monY + 5, '#67e8f9');
    c.line(monX + 3, monY + 7, monX + 11, monY + 7, '#f0abfc');
    c.line(monX + 13, monY + 7, monX + 16, monY + 7, '#22d3ee');
    c.ellipse(24, 17, 10, 4, '#22d3ee', 62);
    c.ellipse(24, 18, 6, 2.5, '#e879f9', 36);
    c.px(monX + monW - 3, monY + monH - 2, '#22d3ee');
  } else {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#420d1d');
    c.rect(monX + 3, monY + 3, monW - 6, 1, '#ff3b5c');
    c.rect(monX + 3, monY + monH - 4, monW - 6, 1, '#ff3b5c');
    c.rect(monX + 9, monY + 3, 2, 4, '#fb923c');
    c.rect(monX + 9, monY + 8, 2, 1, '#fb923c');
    c.ellipse(24, 17, 10, 4, '#ff3b5c', 70);
    c.px(monX + monW - 3, monY + monH - 2, '#ff3b5c');
  }

  return c.upscale(2).toPngBuffer();
}

function createCyberpunkNeonCore() {
  // server-rack.png -> Neon Core Monolith (64x88)
  const c = new PixelCanvas(32, 44);
  c.ellipse(16, 37, 11, 5, '#090612', 130);
  c.isoBox(16, 4, 10, 5, 24, {
    top: '#322352',
    left: '#1c1330',
    right: '#130c22',
    highlight: '#22d3ee',
    outline: '#090611',
  });
  // Vertical glowing cyan & magenta plasma conduits
  c.line(10, 12, 10, 32, '#22d3ee');
  c.line(13, 14, 13, 34, '#e879f9');
  for (let i = 0; i < 6; i += 1) {
    const by = 13 + i * 4;
    c.px(10, by, '#ecfeff');
    c.px(13, by + 1, '#fdf4ff');
    c.line(18, by + 2, 24, by - 1, i % 2 === 0 ? '#22d3ee' : '#a855f7', 160);
  }
  return c.upscale(2).toPngBuffer();
}

function createCyberpunkBonsai() {
  // plant.png -> Cyber Bonsai (48x64)
  const c = new PixelCanvas(24, 32);
  c.ellipse(12, 27, 7, 3, '#090612', 120);
  c.isoBox(12, 17, 6, 3, 5, {
    top: '#24183b',
    left: '#2f204d',
    right: '#1e1433',
    highlight: '#22d3ee',
    outline: '#0b0714',
  });
  c.line(6, 20, 12, 23, '#22d3ee');
  c.line(12, 23, 18, 20, '#e879f9');

  const tree = new PixelCanvas(24, 32);
  // Dark curved bonsai trunk
  tree.rect(11, 12, 2, 7, '#3f2e5e');
  tree.rect(9, 13, 3, 2, '#3f2e5e');
  // Neon cyan & magenta foliage pads
  tree.ellipse(8, 11, 4, 2.5, '#0891b2');
  tree.ellipse(8, 10, 3, 1.5, '#22d3ee');
  tree.ellipse(15, 10, 4, 2.5, '#a21caf');
  tree.ellipse(15, 9, 3, 1.5, '#e879f9');
  tree.ellipse(12, 7, 3.5, 2.2, '#06b6d4');
  tree.px(11, 6, '#67e8f9');
  tree.px(15, 8, '#f5d0fe');
  tree.addOutline('#0d0818', 160);
  c.compositeFrom(tree);
  return c.upscale(2).toPngBuffer();
}

function createCyberpunkSynthDispenser() {
  // coffee-station.png -> Synth Dispenser (64x76)
  const c = new PixelCanvas(32, 38);
  c.ellipse(16, 32, 12, 5, '#090612', 125);
  c.isoBox(16, 14, 11, 5, 12, {
    top: '#322352',
    left: '#1e1536',
    right: '#150e26',
    highlight: '#e879f9',
    outline: '#0a0612',
  });
  // Glowing neon synth tubes
  c.rect(9, 6, 5, 10, '#22d3ee');
  c.rect(10, 7, 2, 8, '#a5f3fc');
  c.rect(15, 7, 5, 9, '#e879f9');
  c.rect(16, 8, 2, 7, '#f5d0fe');
  c.rect(21, 9, 4, 7, '#a855f7');
  // Dispenser bay LEDs
  c.line(8, 22, 14, 25, '#22d3ee');
  c.px(10, 26, '#e879f9');
  c.px(12, 27, '#22d3ee');
  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// THEME 3: COZY-LOFT (Warm Wood Loft — Dark Walnut / Oak / Amber Lamp)
// ============================================================================
function createCozyLoftFloor(isAlt) {
  const c = new PixelCanvas(52, 26);
  const base = isAlt ? '#362820' : '#2c211b';
  const plankAlt = isAlt ? '#3e2e24' : '#33261f';
  const seam = '#1d1511';
  const highlight = isAlt ? '#4d3a2e' : '#403026';

  c.fillPolygon(
    [
      [26, 0],
      [52, 13],
      [26, 26],
      [0, 13],
    ],
    base,
  );

  // Subtle diagonal parquet wood plank bands inside tile
  for (let y = 1; y < 25; y += 1) {
    for (let x = 2; x < 50; x += 1) {
      const [, , , a] = c.getPixel(x, y);
      if (a === 0) continue;
      const band = Math.floor((isAlt ? x - y * 2 + 60 : x + y * 2) / 8);
      if (band % 2 === 0) {
        c.px(x, y, plankAlt);
      }
      if ((isAlt ? x - y * 2 + 60 : x + y * 2) % 8 === 0) {
        c.px(x, y, seam, 140);
      }
    }
  }

  c.line(26, 0, 51, 12, highlight);
  c.line(26, 0, 1, 12, highlight);
  c.line(1, 13, 25, 25, seam);
  c.line(51, 13, 26, 25, seam);
  return c.upscale(2).toPngBuffer();
}

function createCozyLoftWall(side) {
  const c = new PixelCanvas(28, 48);
  const wallFace = side === 'left' ? '#3d2c24' : '#33241d';
  const wallTrim = side === 'left' ? '#634738' : '#573e30';
  const baseboard = '#211712';
  const outline = '#140e0b';

  const wallH = 31;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = side === 'left' ? 16 : 3;
  const yTopEnd = side === 'left' ? 3 : 16;

  c.fillPolygon(
    [
      [xStart, yTopStart],
      [xEnd, yTopEnd],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    wallFace,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart - 2],
      [xEnd, yTopEnd - 2],
      [xEnd, yTopEnd + 1],
      [xStart, yTopStart + 1],
    ],
    wallTrim,
  );
  c.fillPolygon(
    [
      [xStart, yTopStart + wallH - 4],
      [xEnd, yTopEnd + wallH - 4],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    baseboard,
  );

  // Warm amber architectural accent strip
  c.line(xStart + 1, yTopStart + wallH - 5, xEnd - 1, yTopEnd + wallH - 5, '#f59e0b', 140);

  if (side === 'left') {
    // Cozy warm loft window with golden dusk twilight
    const wx0 = 5;
    const wx1 = 23;
    const wyTop0 = yTopStart - Math.round(((wx0 - xStart) / 26) * 13) + 5;
    const wyTop1 = yTopStart - Math.round(((wx1 - xStart) / 26) * 13) + 5;
    const winH = 16;
    c.fillPolygon(
      [
        [wx0 - 1, wyTop0 - 1],
        [wx1 + 1, wyTop1 - 1],
        [wx1 + 1, wyTop1 + winH + 1],
        [wx0 - 1, wyTop0 + winH + 1],
      ],
      '#241812',
    );
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#3a2a38',
    );
    // Warm sunset amber horizon band
    c.fillPolygon(
      [
        [wx0, wyTop0 + 9],
        [wx1, wyTop1 + 9],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#b45309',
    );
    c.fillPolygon(
      [
        [wx0, wyTop0 + 12],
        [wx1, wyTop1 + 12],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#f59e0b',
      170,
    );
    const midX = Math.floor((wx0 + wx1) / 2);
    const midTopY = Math.floor((wyTop0 + wyTop1) / 2);
    c.line(midX, midTopY, midX, midTopY + winH, '#241812');
    c.line(wx0, wyTop0 + 8, wx1, wyTop1 + 8, '#241812');
  } else {
    // Right wall: Wood acoustic slats + warm amber wall sconce lamp
    for (let sx = 4; sx <= 24; sx += 3) {
      const syTop = yTopStart + Math.round(((sx - xStart) / 26) * 13) + 3;
      c.line(sx, syTop, sx, syTop + wallH - 9, '#261a14', 180);
    }
    // Warm amber wall sconce glow in center
    const lx = 14;
    const ly = yTopStart + 14;
    c.ellipse(lx, ly + 1, 6, 5, '#f59e0b', 55);
    c.rect(lx - 1, ly - 1, 3, 4, '#fbbf24');
    c.px(lx, ly, '#fef3c7');
  }

  c.line(xStart, yTopStart - 2, xEnd, yTopEnd - 2, outline);
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, outline);
  c.line(xStart, yTopStart - 2, xStart, yTopStart + wallH, outline, 180);
  c.line(xEnd, yTopEnd - 2, xEnd, yTopEnd + wallH, outline, 180);
  return c.upscale(2).toPngBuffer();
}

function createCozyLoftDesk(state) {
  const c = new PixelCanvas(48, 40);
  c.ellipse(24, 31, 18, 8, '#0c0806', 115);

  // Matte black iron loft legs
  c.rect(10, 22, 2, 10, '#1f1a18');
  c.rect(23, 28, 2, 9, '#171311');
  c.rect(36, 22, 2, 10, '#171311');

  // Warm wooden side drawer unit under right side
  c.isoBox(33, 20, 4, 2, 8, {
    top: '#8c623d',
    left: '#704d2e',
    right: '#593b22',
    outline: '#160f0b',
  });
  c.px(31, 25, '#fbbf24');
  c.px(31, 28, '#fbbf24');

  // Honey-oak tabletop
  c.isoBox(24, 10, 17, 8, 3, {
    top: '#ba8c5e',
    left: '#966b43',
    right: '#785332',
    highlight: '#d4a87a',
    outline: '#1c140e',
  });
  c.line(15, 17, 25, 12, '#a87b4f', 150);
  c.line(19, 21, 31, 15, '#a87b4f', 150);

  // Felt warm-charcoal desk mat + keyboard
  c.fillPolygon(
    [
      [23, 15],
      [33, 20],
      [24, 24],
      [14, 19],
    ],
    '#29221e',
  );
  c.line(18, 19, 25, 22, '#a8a29e');
  c.line(19, 18, 26, 21, '#e7e5e4');
  c.rect(28, 20, 2, 2, '#d6d3d1');

  // Brass amber desk lamp on left corner!
  c.rect(9, 15, 3, 2, '#b45309');
  c.line(10, 15, 11, 10, '#d97706');
  c.rect(10, 9, 4, 2, '#f59e0b');
  if (state === 'working') {
    c.ellipse(13, 16, 6, 3.5, '#fbbf24', 72);
    c.px(12, 11, '#fef3c7');
  } else if (state === 'idle') {
    c.ellipse(13, 16, 4, 2, '#f59e0b', 34);
  }

  // Monitor
  c.rect(22, 12, 4, 3, '#292524');
  c.rect(20, 14, 7, 2, '#44403c');
  const monX = 14;
  const monY = 2;
  const monW = 20;
  const monH = 11;
  c.rect(monX, monY, monW, monH, '#29221e');
  c.rect(monX + 1, monY + 1, monW - 2, monH - 2, '#171210');
  c.line(monX, monY, monX + monW - 1, monY, '#78716c');

  if (state === 'idle') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#29201b');
    c.line(monX + 4, monY + 5, monX + 12, monY + 5, '#78716c');
    c.px(monX + monW - 3, monY + monH - 2, '#f59e0b');
  } else if (state === 'working') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#261c14');
    c.line(monX + 3, monY + 3, monX + 9, monY + 3, '#fbbf24');
    c.line(monX + 11, monY + 3, monX + 15, monY + 3, '#34d399');
    c.line(monX + 4, monY + 5, monX + 15, monY + 5, '#fde68a');
    c.line(monX + 3, monY + 7, monX + 12, monY + 7, '#fb923c');
    c.ellipse(24, 17, 9, 4, '#fbbf24', 52);
    c.px(monX + monW - 3, monY + monH - 2, '#22c55e');
  } else {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#451212');
    c.rect(monX + 3, monY + 3, monW - 6, 1, '#ef4444');
    c.rect(monX + 3, monY + monH - 4, monW - 6, 1, '#ef4444');
    c.rect(monX + 9, monY + 3, 2, 4, '#fbbf24');
    c.rect(monX + 9, monY + 8, 2, 1, '#fbbf24');
    c.ellipse(24, 17, 10, 4, '#f97316', 62);
    c.px(monX + monW - 3, monY + monH - 2, '#ef4444');
  }

  return c.upscale(2).toPngBuffer();
}

function createCozyLoftBookshelf() {
  // server-rack.png -> Warm Studio Bookshelf (64x88)
  const c = new PixelCanvas(32, 44);
  c.ellipse(16, 37, 11, 5, '#0c0806', 115);
  c.isoBox(16, 4, 10, 5, 24, {
    top: '#8c623d',
    left: '#5c3d24',
    right: '#452d1a',
    highlight: '#b07f53',
    outline: '#1a110b',
  });
  // Bookshelf tiers with colorful books on front-left face
  const bookColors = ['#f59e0b', '#14b8a6', '#e7e5e4', '#ef4444', '#38bdf8', '#fb923c'];
  for (let row = 0; row < 5; row += 1) {
    const by = 12 + row * 4;
    c.line(7, by + 1, 15, by + 5, '#2b1b10');
    c.rect(8, by, 2, 2, bookColors[(row * 2) % bookColors.length]);
    c.rect(10, by + 1, 2, 2, bookColors[(row * 2 + 1) % bookColors.length]);
    c.rect(12, by + 2, 2, 2, bookColors[(row * 2 + 3) % bookColors.length]);
  }
  // Small warm amber lamp on top of bookshelf
  c.rect(15, 5, 3, 2, '#fbbf24');
  c.ellipse(16, 6, 4, 2, '#f59e0b', 55);
  return c.upscale(2).toPngBuffer();
}

function createCozyLoftMonstera() {
  // plant.png -> Warm Terracotta Monstera (48x64)
  const c = new PixelCanvas(24, 32);
  c.ellipse(12, 27, 7, 3, '#0c0806', 115);
  c.isoBox(12, 16, 6, 3, 6, {
    top: '#473021',
    left: '#c25930',
    right: '#994120',
    highlight: '#df784c',
    outline: '#1c110b',
  });

  const leaves = new PixelCanvas(24, 32);
  leaves.ellipse(12, 11, 7, 5, '#14532d');
  leaves.ellipse(7, 12, 4, 3.5, '#15803d');
  leaves.ellipse(17, 12, 4, 3.5, '#166534');
  leaves.ellipse(12, 7, 4.5, 3.5, '#16a34a');
  leaves.ellipse(9, 9, 3, 2, '#4ade80');
  leaves.px(11, 7, '#86efac');
  leaves.px(15, 9, '#22c55e');
  // Monstera leaf slits
  leaves.px(8, 12, '#14532d');
  leaves.px(16, 11, '#14532d');
  leaves.addOutline('#0e1f13', 160);
  c.compositeFrom(leaves);
  return c.upscale(2).toPngBuffer();
}

function createCozyLoftEspressoBar() {
  // coffee-station.png -> Warm Espresso Bar (64x76)
  const c = new PixelCanvas(32, 38);
  c.ellipse(16, 32, 12, 5, '#0c0806', 115);
  c.isoBox(16, 15, 11, 5, 11, {
    top: '#b8895a',
    left: '#7a5230',
    right: '#5c3c22',
    highlight: '#d6a97a',
    outline: '#1a110b',
  });
  // Copper / Brass Espresso Machine
  c.rect(9, 8, 9, 9, '#b45309');
  c.rect(10, 9, 7, 3, '#d97706');
  c.rect(11, 13, 5, 4, '#292524');
  c.px(15, 10, '#22c55e');
  // Two ceramic latte mugs on counter
  c.rect(12, 15, 3, 2, '#fef3c7');
  c.rect(20, 14, 3, 3, '#f5f5f4');
  c.px(21, 14, '#78350f');
  c.rect(24, 15, 3, 2, '#fde68a');
  // Rising cozy steam
  c.px(13, 6, '#fef3c7', 170);
  c.px(21, 11, '#fef3c7', 150);
  c.px(22, 9, '#fef3c7', 100);
  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// CHARACTERS (9 ROLES + DEFAULT x 4 STATES = 40 PNGs — Shared Across Themes)
// ============================================================================
const CHARACTER_SPECS = [
  {
    key: 'ceo_manager',
    skin: '#f1c29b',
    hair: '#334155',
    hairStyle: 'swept',
    top: '#1e293b',
    accent: '#f59e0b',
    pants: '#0f172a',
    accessory: 'tie_gold',
  },
  {
    key: 'pm_ba',
    skin: '#f5cba7',
    hair: '#5c3a21',
    hairStyle: 'parted',
    top: '#0284c7',
    accent: '#38bdf8',
    pants: '#1e293b',
    accessory: 'clipboard',
  },
  {
    key: 'architect',
    skin: '#ecc19c',
    hair: '#1e293b',
    hairStyle: 'neat',
    top: '#4f46e5',
    accent: '#818cf8',
    pants: '#1e1b4b',
    accessory: 'glasses_blueprint',
  },
  {
    key: 'ui_designer',
    skin: '#f6d0b1',
    hair: '#6b21a8',
    hairStyle: 'long',
    top: '#db2777',
    accent: '#f472b6',
    pants: '#27272a',
    accessory: 'headphones',
  },
  {
    key: 'frontend_dev',
    skin: '#f2c6a0',
    hair: '#292524',
    hairStyle: 'spiky',
    top: '#16a34a',
    accent: '#4ade80',
    pants: '#1e293b',
    accessory: 'hoodie',
  },
  {
    key: 'backend_dev',
    skin: '#e7b892',
    hair: '#1c1917',
    hairStyle: 'short',
    top: '#0f766e',
    accent: '#2dd4bf',
    pants: '#18181b',
    accessory: 'badge_terminal',
  },
  {
    key: 'qa_engineer',
    skin: '#f1c49d',
    hair: '#7c2d12',
    hairStyle: 'parted',
    top: '#ea580c',
    accent: '#fb923c',
    pants: '#27272a',
    accessory: 'magnifier',
  },
  {
    key: 'visual_reviewer',
    skin: '#f4cba8',
    hair: '#312e81',
    hairStyle: 'long',
    top: '#7e22ce',
    accent: '#c084fc',
    pants: '#1e1b4b',
    accessory: 'glasses_lens',
  },
  {
    key: 'devops_release',
    skin: '#e8ba93',
    hair: '#1e293b',
    hairStyle: 'cap',
    top: '#0891b2',
    accent: '#22d3ee',
    pants: '#18181b',
    accessory: 'cap_lanyard',
  },
  {
    key: 'default',
    skin: '#f0c49e',
    hair: '#3f3f46',
    hairStyle: 'neat',
    top: '#64748b',
    accent: '#cbd5e1',
    pants: '#27272a',
    accessory: 'hoodie',
  },
];

// ============================================================================
// VISITOR CHARACTERS (4 Randomized Guest Skins x 2 Poses = 8 PNGs, 48x64 px)
// ============================================================================
const VISITOR_SPECS = [
  {
    key: 'guest-cyan',
    skin: '#f3c6a5',
    hair: '#1e293b',
    hairStyle: 'swept',
    top: '#0ea5e9',
    accent: '#e0f2fe',
    pants: '#1e293b',
    accessory: 'visitor_satchel',
  },
  {
    key: 'guest-amber',
    skin: '#ecc09c',
    hair: '#5c3a21',
    hairStyle: 'spiky',
    top: '#f59e0b',
    accent: '#fef3c7',
    pants: '#292524',
    accessory: 'visitor_headphones',
  },
  {
    key: 'guest-rose',
    skin: '#f7d2b5',
    hair: '#4c1d95',
    hairStyle: 'long',
    top: '#f43f5e',
    accent: '#ffe4e6',
    pants: '#1f2937',
    accessory: 'visitor_beret',
  },
  {
    key: 'guest-mint',
    skin: '#e8bc96',
    hair: '#0f172a',
    hairStyle: 'parted',
    top: '#10b981',
    accent: '#d1fae5',
    pants: '#1e293b',
    accessory: 'visitor_glasses',
  },
];

function createMailboxProp(themeId) {
  // Interactive Office Mailbox Prop (48x64 px, anchor 0.5, 0.80)
  const c = new PixelCanvas(24, 32);
  c.ellipse(12, 27, 7, 3, '#05070b', 115);

  if (themeId === 'cyberpunk-lab') {
    // Neon holo dropbox post
    c.rect(10, 17, 4, 10, '#1e1b4b');
    c.rect(10, 17, 2, 10, '#312e81');
    c.rect(8, 25, 8, 2, '#0f172a');
    c.isoBox(12, 6, 7, 3.5, 9, {
      top: '#312e81',
      left: '#1e1b4b',
      right: '#0f172a',
      highlight: '#22d3ee',
      outline: '#090514',
    });
    // Neon cyan envelope mail slot on front-left face
    c.line(7, 13, 11, 15, '#22d3ee');
    c.line(7, 14, 11, 16, '#0891b2');
    // Magenta holo flag / beacon on right side
    c.rect(18, 5, 1, 7, '#e879f9');
    c.rect(19, 5, 3, 2, '#f472b6');
    c.px(19, 5, '#fdf4ff');
    // Subtle top holo strip
    c.line(10, 9, 14, 9, '#38bdf8');
  } else if (themeId === 'cozy-loft') {
    // Warm walnut wood post & brass mailbox
    c.rect(10, 17, 4, 10, '#5c3c22');
    c.rect(10, 17, 2, 10, '#7a5230');
    c.rect(8, 25, 8, 2, '#3b2413');
    c.isoBox(12, 6, 7, 3.5, 9, {
      top: '#b8895a',
      left: '#8c5e35',
      right: '#6b4524',
      highlight: '#dfba8a',
      outline: '#1c110b',
    });
    // Brass mail flap + cream envelope peeking out
    c.line(7, 13, 11, 15, '#fbbf24');
    c.rect(8, 12, 3, 2, '#fef3c7');
    // Warm crimson/brass flag on side
    c.rect(18, 5, 1, 7, '#d97706');
    c.rect(19, 5, 3, 2, '#ef4444');
    c.px(19, 5, '#fca5a5');
  } else {
    // Software House: sleek silver-blue tech mailbox + red flag
    c.rect(10, 17, 4, 10, '#334155');
    c.rect(10, 17, 2, 10, '#64748b');
    c.rect(8, 25, 8, 2, '#1e293b');
    c.isoBox(12, 6, 7, 3.5, 9, {
      top: '#94a3b8',
      left: '#475569',
      right: '#334155',
      highlight: '#cbd5e1',
      outline: '#0f172a',
    });
    // Cyan tech mail slot + crisp white letter corner
    c.line(7, 13, 11, 15, '#38bdf8');
    c.rect(8, 12, 3, 2, '#f8fafc');
    // Bright crimson raised mail flag on side
    c.rect(18, 5, 1, 7, '#94a3b8');
    c.rect(19, 5, 3, 2, '#ef4444');
    c.px(19, 5, '#fecaca');
    c.px(12, 9, '#38bdf8');
  }

  return c.upscale(2).toPngBuffer();
}

function createCharacterSprite(spec, pose) {
  const c = new PixelCanvas(24, 32);
  const topHi = shadeHex(spec.top, 26);
  const topLo = shadeHex(spec.top, -28);
  const hairHi = shadeHex(spec.hair, 24);
  const skinLo = shadeHex(spec.skin, -22);
  const shoe = '#111827';

  const headY = pose === 'working' ? 6 : pose === 'alert' ? 4 : 5;
  const torsoY = headY + 8;

  if (pose === 'walk') {
    c.rect(8, torsoY + 7, 3, 5, spec.pants);
    c.rect(7, torsoY + 12, 4, 2, shoe);
    c.rect(13, torsoY + 6, 3, 5, shadeHex(spec.pants, -12));
    c.rect(14, torsoY + 11, 4, 2, shoe);
  } else {
    c.rect(9, torsoY + 7, 3, 5, spec.pants);
    c.rect(12, torsoY + 7, 3, 5, shadeHex(spec.pants, -12));
    c.rect(8, torsoY + 12, 4, 2, shoe);
    c.rect(12, torsoY + 12, 4, 2, shoe);
  }

  c.rect(8, torsoY, 8, 8, spec.top);
  c.rect(8, torsoY, 3, 7, topHi);
  c.rect(14, torsoY + 1, 2, 7, topLo);
  c.rect(11, torsoY, 2, 2, '#f8fafc');
  c.rect(8, torsoY + 7, 8, 1, '#1e293b');

  if (pose === 'working') {
    c.rect(6, torsoY + 1, 2, 4, topHi);
    c.rect(6, torsoY + 5, 3, 2, spec.skin);
    c.rect(16, torsoY + 1, 2, 4, topLo);
    c.rect(15, torsoY + 5, 3, 2, spec.skin);
  } else if (pose === 'alert') {
    c.rect(6, torsoY - 3, 2, 5, topHi);
    c.rect(6, torsoY - 4, 2, 2, spec.skin);
    c.rect(16, torsoY - 3, 2, 5, topLo);
    c.rect(16, torsoY - 4, 2, 2, spec.skin);
  } else if (pose === 'walk') {
    c.rect(6, torsoY + 1, 2, 5, topHi);
    c.rect(6, torsoY + 6, 2, 2, spec.skin);
    c.rect(16, torsoY, 2, 5, topLo);
    c.rect(16, torsoY + 5, 2, 2, spec.skin);
  } else {
    c.rect(6, torsoY + 1, 2, 5, topHi);
    c.rect(6, torsoY + 6, 2, 2, spec.skin);
    c.rect(16, torsoY + 1, 2, 5, topLo);
    c.rect(16, torsoY + 6, 2, 2, spec.skin);
  }

  if (spec.accessory === 'tie_gold') {
    c.rect(11, torsoY + 1, 2, 5, spec.accent);
    c.px(9, torsoY + 2, '#fde047');
  } else if (spec.accessory === 'clipboard') {
    c.rect(15, torsoY + 3, 4, 5, '#e2e8f0');
    c.rect(16, torsoY + 2, 2, 1, '#94a3b8');
    c.line(16, torsoY + 5, 17, torsoY + 5, '#38bdf8');
  } else if (spec.accessory === 'glasses_blueprint') {
    c.rect(15, torsoY + 4, 4, 2, '#38bdf8');
    c.px(16, torsoY + 4, '#e0f2fe');
  } else if (spec.accessory === 'hoodie') {
    c.px(10, torsoY + 2, spec.accent);
    c.px(13, torsoY + 2, spec.accent);
    c.rect(9, torsoY + 4, 6, 2, topLo);
  } else if (spec.accessory === 'badge_terminal') {
    c.rect(13, torsoY + 2, 2, 3, '#0f172a');
    c.px(13, torsoY + 3, '#2dd4bf');
  } else if (spec.accessory === 'magnifier') {
    c.rect(16, torsoY + 3, 3, 3, '#bae6fd');
    c.px(17, torsoY + 6, '#78350f');
  } else if (spec.accessory === 'cap_lanyard') {
    c.rect(11, torsoY + 2, 2, 4, '#22d3ee');
    c.px(11, torsoY + 5, '#f8fafc');
  } else if (spec.accessory === 'visitor_satchel') {
    // Cross-body explorer strap + satchel bag
    c.line(9, torsoY + 1, 14, torsoY + 6, '#e0f2fe');
    c.rect(14, torsoY + 4, 3, 4, '#0369a1');
    c.px(15, torsoY + 5, '#7dd3fc');
  } else if (spec.accessory === 'visitor_headphones') {
    // Headphones resting around collar + bright visitor pass
    c.rect(9, torsoY, 6, 2, '#1e293b');
    c.px(9, torsoY + 1, '#fef08a');
    c.px(14, torsoY + 1, '#fef08a');
    c.rect(11, torsoY + 3, 2, 3, '#fef3c7');
  } else if (spec.accessory === 'visitor_beret') {
    // Crisp scarf & guest badge
    c.rect(9, torsoY, 6, 2, '#ffe4e6');
    c.px(13, torsoY + 3, '#fda4af');
  } else if (spec.accessory === 'visitor_glasses') {
    // Guest lanyard badge
    c.rect(11, torsoY + 1, 2, 4, '#d1fae5');
    c.px(11, torsoY + 4, '#34d399');
  }

  c.rect(8, headY, 8, 8, spec.skin);
  c.rect(14, headY + 1, 2, 6, skinLo);

  if (pose === 'alert') {
    c.rect(9, headY + 4, 2, 2, '#ffffff');
    c.px(10, headY + 4, '#111827');
    c.rect(13, headY + 4, 2, 2, '#ffffff');
    c.px(14, headY + 4, '#111827');
    c.px(11, headY + 6, '#991b1b');
  } else if (pose === 'working') {
    c.px(10, headY + 4, '#0f172a');
    c.px(14, headY + 4, '#0f172a');
    c.px(9, headY + 4, '#38bdf8', 110);
    c.px(13, headY + 4, '#38bdf8', 110);
  } else {
    c.px(10, headY + 4, '#0f172a');
    c.px(14, headY + 4, '#0f172a');
  }

  if (
    spec.accessory === 'glasses_blueprint' ||
    spec.accessory === 'glasses_lens' ||
    spec.accessory === 'visitor_glasses'
  ) {
    const rim =
      spec.accessory === 'glasses_lens'
        ? '#c084fc'
        : spec.accessory === 'visitor_glasses'
          ? '#34d399'
          : '#1e293b';
    c.rect(9, headY + 3, 3, 3, rim, 180);
    c.rect(13, headY + 3, 3, 3, rim, 180);
    c.px(10, headY + 4, '#e0f2fe');
    c.px(14, headY + 4, '#e0f2fe');
    c.px(12, headY + 4, rim);
  }

  if (spec.hairStyle === 'cap') {
    c.rect(7, headY - 1, 10, 3, '#1e293b');
    c.rect(8, headY - 2, 8, 2, spec.top);
    c.rect(13, headY + 1, 5, 1, spec.accent);
  } else {
    c.rect(8, headY - 1, 8, 3, spec.hair);
    c.rect(9, headY - 1, 4, 1, hairHi);
    if (spec.hairStyle === 'long') {
      c.rect(7, headY + 1, 2, 7, spec.hair);
      c.rect(15, headY + 1, 2, 7, spec.hair);
    } else if (spec.hairStyle === 'spiky') {
      c.px(8, headY - 2, spec.hair);
      c.px(11, headY - 2, hairHi);
      c.px(14, headY - 2, spec.hair);
      c.rect(7, headY, 1, 3, spec.hair);
    } else if (spec.hairStyle === 'swept') {
      c.rect(7, headY, 2, 2, spec.hair);
      c.px(14, headY, '#94a3b8');
    } else {
      c.rect(7, headY, 1, 3, spec.hair);
      c.rect(16, headY, 1, 3, spec.hair);
    }
  }

  if (spec.accessory === 'headphones') {
    c.line(8, headY - 2, 15, headY - 2, '#f472b6');
    c.rect(6, headY + 2, 2, 4, '#f472b6');
    c.rect(16, headY + 2, 2, 4, '#f472b6');
    c.px(6, headY + 3, '#fdf2f8');
  } else if (spec.accessory === 'visitor_beret') {
    c.rect(7, headY - 2, 9, 2, '#fb7185');
    c.rect(8, headY - 3, 6, 1, '#fda4af');
    c.px(11, headY - 4, '#ffe4e6');
  }

  c.addOutline('#141824', 180);

  if (pose === 'alert') {
    c.px(7, headY - 2, '#ef4444', 180);
    c.px(16, headY - 2, '#ef4444', 180);
  }

  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// FX SPRITES (Shared Across Themes)
// ============================================================================
function createShadowFx() {
  const c = new PixelCanvas(20, 10);
  c.ellipse(10, 5, 8.5, 4, '#05070b', 95);
  c.ellipse(10, 5, 6, 2.6, '#05070b', 110);
  return c.upscale(2).toPngBuffer();
}

function createHandoffPackageFx() {
  const c = new PixelCanvas(12, 12);
  c.rect(2, 3, 8, 6, '#fde047');
  c.rect(2, 3, 8, 2, '#fef08a');
  c.line(2, 4, 5, 6, '#b45309');
  c.line(9, 4, 6, 6, '#b45309');
  c.rect(5, 5, 2, 2, '#06b6d4');
  c.addOutline('#18181b', 160);
  return c.upscale(2).toPngBuffer();
}

function createBubbleWorkingFx() {
  const c = new PixelCanvas(16, 12);
  c.rect(2, 2, 12, 7, '#0f172a');
  c.rect(3, 1, 10, 1, '#38bdf8');
  c.rect(3, 9, 10, 1, '#38bdf8');
  c.rect(1, 2, 1, 7, '#38bdf8');
  c.rect(14, 2, 1, 7, '#38bdf8');
  c.rect(7, 10, 2, 1, '#38bdf8');
  c.px(7, 11, '#38bdf8');
  c.rect(4, 4, 2, 2, '#7dd3fc');
  c.rect(7, 4, 2, 2, '#38bdf8');
  c.rect(10, 4, 2, 2, '#34d399');
  return c.upscale(2).toPngBuffer();
}

function createBubbleAlertFx() {
  const c = new PixelCanvas(14, 14);
  c.ellipse(7, 6, 5.2, 5.2, '#ef4444');
  c.ellipse(7, 6, 4.2, 4.2, '#dc2626');
  c.px(7, 11, '#ef4444');
  c.px(7, 12, '#ef4444');
  c.rect(6, 3, 2, 4, '#ffffff');
  c.rect(6, 8, 2, 2, '#ffffff');
  c.addOutline('#18181b', 160);
  return c.upscale(2).toPngBuffer();
}

function createBubbleDoneFx() {
  const c = new PixelCanvas(14, 14);
  c.ellipse(7, 6, 5.2, 5.2, '#22c55e');
  c.ellipse(7, 6, 4.2, 4.2, '#16a34a');
  c.px(7, 11, '#22c55e');
  c.px(7, 12, '#22c55e');
  c.line(4, 6, 6, 8, '#ffffff');
  c.line(6, 8, 10, 4, '#ffffff');
  c.line(4, 7, 6, 9, '#ffffff');
  c.line(6, 9, 10, 5, '#ffffff');
  c.addOutline('#0f1f14', 160);
  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// THEME DEFINITIONS + MANIFEST & README BUILDERS
// ============================================================================
const SHARED_ANCHORS = {
  floor: { x: 0.5, y: 0.5 },
  wallLeft: { x: 0.5, y: 0.86 },
  wallRight: { x: 0.5, y: 0.86 },
  desk: { x: 0.5, y: 0.68 },
  prop: { x: 0.5, y: 0.8 },
  character: { x: 0.5, y: 0.85 },
};

const SHARED_THEME_ASSETS = {
  base: {
    floorTile: 'base/floor-tile.png',
    floorTileAlt: 'base/floor-tile-alt.png',
    floorCeo: 'base/floor-ceo.png',
    floorCorridor: 'base/floor-corridor.png',
    wallLeft: 'base/wall-left.png',
    wallRight: 'base/wall-right.png',
    wallSign: 'base/wall-sign.png',
  },
  partitions: {
    glassWallLeft: 'partitions/glass-wall-left.png',
    glassWallRight: 'partitions/glass-wall-right.png',
    partitionLowLeft: 'partitions/partition-low-left.png',
    partitionLowRight: 'partitions/partition-low-right.png',
  },
  doors: {
    glassDoorClosed: 'doors/glass-door-closed.png',
    glassDoorHalf: 'doors/glass-door-half.png',
    glassDoorOpen: 'doors/glass-door-open.png',
  },
  furniture: {
    deskIdle: 'furniture/desk-idle.png',
    deskWorking: 'furniture/desk-working.png',
    deskAlert: 'furniture/desk-alert.png',
    deskCeoIdle: 'furniture/desk-ceo-idle.png',
    deskCeoWorking: 'furniture/desk-ceo-working.png',
    deskCeoAlert: 'furniture/desk-ceo-alert.png',
  },
  props: {
    serverRack: 'props/server-rack.png',
    plant: 'props/plant.png',
    coffeeStation: 'props/coffee-station.png',
    whiteboardKanban: 'props/whiteboard-kanban.png',
    whiteboardWireframe: 'props/whiteboard-wireframe.png',
    blueprintBoard: 'props/blueprint-board.png',
    waterCooler: 'props/water-cooler.png',
    trophyShelf: 'props/trophy-shelf.png',
    mailbox: 'props/mailbox.png',
  },
};

const SHARED_DECOR_PLACEMENTS = [
  { prop: 'plant', edge: 'top-left', offsetX: 0, offsetY: 0 },
  { prop: 'coffeeStation', edge: 'back-left', offsetX: 0, offsetY: 2 },
  { prop: 'plant', edge: 'back-left', offsetX: 0, offsetY: 6 },
  { prop: 'serverRack', edge: 'back-right', offsetX: 5, offsetY: 0 },
  { prop: 'serverRack', edge: 'back-right', offsetX: 6, offsetY: 0 },
  { prop: 'serverRack', edge: 'back-right', offsetX: 7, offsetY: 0 },
  { prop: 'plant', edge: 'top-right', offsetX: 8, offsetY: 0 },
];

const THEME_GENERATORS = [
  {
    id: 'software-house',
    name: 'Software House Studio',
    palette: {
      background: '#09090b',
      slabLeft: '#0f131c',
      slabRight: '#171d2b',
      rimBorder: '#3b4760',
      screenWorkingGlow: '#38bdf8',
      screenAlertGlow: '#ef4444',
      handoffLine: '#22d3ee',
    },
    render: {
      floor: () => createSoftwareHouseFloor(false),
      floorAlt: () => createSoftwareHouseFloor(true),
      wallLeft: () => createSoftwareHouseWall('left'),
      wallRight: () => createSoftwareHouseWall('right'),
      deskIdle: () => createSoftwareHouseDesk('idle'),
      deskWorking: () => createSoftwareHouseDesk('working'),
      deskAlert: () => createSoftwareHouseDesk('alert'),
      serverRack: () => createSoftwareHouseServerRack(),
      plant: () => createSoftwareHousePlant(),
      coffeeStation: () => createSoftwareHouseCoffeeStation(),
    },
  },
  {
    id: 'cyberpunk-lab',
    name: 'Cyberpunk Neon Lab',
    palette: {
      background: '#080510',
      slabLeft: '#0e081a',
      slabRight: '#1a0f2e',
      rimBorder: '#22d3ee',
      screenWorkingGlow: '#22d3ee',
      screenAlertGlow: '#ff3b5c',
      handoffLine: '#e879f9',
    },
    render: {
      floor: () => createCyberpunkFloor(false),
      floorAlt: () => createCyberpunkFloor(true),
      wallLeft: () => createCyberpunkWall('left'),
      wallRight: () => createCyberpunkWall('right'),
      deskIdle: () => createCyberpunkDesk('idle'),
      deskWorking: () => createCyberpunkDesk('working'),
      deskAlert: () => createCyberpunkDesk('alert'),
      serverRack: () => createCyberpunkNeonCore(),
      plant: () => createCyberpunkBonsai(),
      coffeeStation: () => createCyberpunkSynthDispenser(),
    },
  },
  {
    id: 'cozy-loft',
    name: 'Cozy Warm Loft',
    palette: {
      background: '#0c0907',
      slabLeft: '#16100c',
      slabRight: '#241a13',
      rimBorder: '#8c623d',
      screenWorkingGlow: '#fbbf24',
      screenAlertGlow: '#f97316',
      handoffLine: '#fbbf24',
    },
    render: {
      floor: () => createCozyLoftFloor(false),
      floorAlt: () => createCozyLoftFloor(true),
      wallLeft: () => createCozyLoftWall('left'),
      wallRight: () => createCozyLoftWall('right'),
      deskIdle: () => createCozyLoftDesk('idle'),
      deskWorking: () => createCozyLoftDesk('working'),
      deskAlert: () => createCozyLoftDesk('alert'),
      serverRack: () => createCozyLoftBookshelf(),
      plant: () => createCozyLoftMonstera(),
      coffeeStation: () => createCozyLoftEspressoBar(),
    },
  },
];

function buildThemeManifest(themeDef) {
  return {
    id: themeDef.id,
    name: themeDef.name,
    version: '2.0.0',
    tileWidth: 104,
    tileHeight: 52,
    anchors: SHARED_ANCHORS,
    palette: themeDef.palette,
    assets: SHARED_THEME_ASSETS,
    decorPlacements: SHARED_DECOR_PLACEMENTS,
  };
}

function buildReadmeMarkdown() {
  return `# Poh-company Isometric Pixel Art Assets (Zoned Office · 3 Themes)

โฟลเดอร์นี้เก็บไฟล์ภาพ **16-bit/32-bit Isometric Pixel Art** แบบแยกเลเยอร์สำหรับฉาก **Zoned Isometric Office (12×10 Tiles, 9 แผนก + ห้องกระจก CEO + ประตูเปิด-ปิดอัตโนมัติ 3 เฟรม)** ใน \`apps/web/src/features/office-canvas/\` รองรับ **Multi-Theme Live Swapping** และวางไฟล์ภาพทับเองได้ทันทีโดยไม่ต้องแก้โค้ด

---

## ธีมฐานที่ติดตั้งไว้ (Installed Base Themes)

| Theme ID | ชื่อธีม | สไตล์ | เอกลักษณ์ห้องกระจก & พร็อพ |
| --- | --- | --- | --- |
| \`software-house\` | **Software House Studio** | Dark Tech Studio (ค่าเริ่มต้น) | ห้องกระจกกรอบอะลูมิเนียม + พื้นไม้ CEO, ป้ายไฟ Cyan, เซิร์ฟเวอร์, ตู้น้ำ, บอร์ด Kanban/Wireframe/Blueprint |
| \`cyberpunk-lab\` | **Cyberpunk Neon Lab** | Dark Neon Cyan / Magenta Grid | กระจกโฮโลแกรมกรอบนีออน, พื้นหกเหลี่ยม CEO, ทางเดิน LED, Neon Core, Cyber Bonsai, Synth Dispenser |
| \`cozy-loft\` | **Cozy Warm Loft** | พื้นไม้ปาร์เกต์วอลนัต + ไฟวอร์มอำพัน | กระจกกรอบเหล็ก Industrial Loft, พรมแดงห้อง CEO, โคมไฟตั้งโต๊ะสีทอง, ชั้นหนังสือ, มอนสเตอร่า, บาร์เอสเปรสโซ |

---

## โครงสร้างโฟลเดอร์

\`\`\`text
apps/web/public/assets/office/
├── README.md
├── themes/
│   ├── software-house/
│   ├── cyberpunk-lab/
│   └── cozy-loft/
│       ├── theme.manifest.json
│       ├── base/          # floor-tile, floor-tile-alt, floor-ceo, floor-corridor, wall-left, wall-right, wall-sign
│       ├── partitions/    # glass-wall-left, glass-wall-right, partition-low-left, partition-low-right
│       ├── doors/         # glass-door-closed, glass-door-half, glass-door-open
│       ├── furniture/     # desk-{idle,working,alert}, desk-ceo-{idle,working,alert}
│       └── props/         # server-rack, plant, coffee-station, whiteboard-kanban, whiteboard-wireframe, blueprint-board, water-cooler, trophy-shelf, mailbox
├── characters/            # 9 ตำแหน่ง + default (แต่ละโฟลเดอร์มี idle.png, working.png, alert.png, walk.png)
├── visitors/              # 4 สกินผู้เข้าชมแบบสุ่ม (guest-cyan, guest-amber, guest-rose, guest-mint — idle.png, walk.png)
└── fx/                    # shadow, handoff-package, bubble-working, bubble-alert, bubble-done
\`\`\`

---

## ขนาดพิกเซลและจุด Anchor มาตรฐาน (เหมือนกันทุกธีม)

| หมวด | ไฟล์ | ขนาด (Width × Height) | Anchor (x, y) |
| --- | --- | :---: | :---: |
| **Base (พื้น)** | \`floor-tile\`, \`floor-tile-alt\`, \`floor-ceo\`, \`floor-corridor\` | \`104 × 52\` px | \`(0.5, 0.5)\` |
| **Base (ผนัง)** | \`wall-left\`, \`wall-right\` | \`56 × 96\` px | \`(0.5, 0.844)\` |
| **Base (ป้ายผนัง)** | \`wall-sign.png\` ("POH SOFTWARE HOUSE") | \`208 × 124\` px | \`(0.5, 0.5)\` |
| **Partitions** | \`glass-wall-left\`, \`glass-wall-right\` | \`56 × 96\` px | \`(0.5, 0.844)\` |
| **Partitions** | \`partition-low-left\`, \`partition-low-right\` | \`56 × 64\` px | \`(0.5, 0.766)\` |
| **Doors (3 เฟรม)** | \`glass-door-closed\`, \`glass-door-half\`, \`glass-door-open\` | \`56 × 96\` px | \`(0.5, 0.844)\` |
| **Furniture** | \`desk-{idle,working,alert}\` | \`96 × 80\` px | \`(0.5, 0.68)\` |
| **Furniture (CEO)** | \`desk-ceo-{idle,working,alert}\` | \`108 × 88\` px | \`(0.5, 0.68)\` |
| **Props** | \`server-rack\`, \`trophy-shelf\` (\`64×88\`), \`whiteboard-*\`, \`blueprint-board\` (\`64×84\`), \`coffee-station\` (\`64×76\`), \`water-cooler\` (\`48×72\`), \`plant\`, \`mailbox\` (\`48×64\`) | ตามรายการ | \`(0.5, 0.80)\` |
| **Characters** | \`idle.png\`, \`working.png\`, \`alert.png\`, \`walk.png\` | \`48 × 64\` px | \`(0.5, 0.85)\` |
| **Visitors** | \`guest-{cyan,amber,rose,mint}/{idle,walk}.png\` | \`48 × 64\` px | \`(0.5, 0.85)\` |
| **FX** | \`shadow\` (\`40×20\`), \`handoff-package\` (\`24×24\`), \`bubble-working\` (\`32×24\`), \`bubble-alert/done\` (\`28×28\`) | ตามรายการ | \`(0.5, 0.5 / 1.0)\` |

> ทุก Texture โหลดด้วย \`scaleMode = 'nearest'\` ใน PixiJS และสามารถรีเจนชุดภาพมาตรฐานทั้งหมดได้ผ่าน \`pnpm --filter @poh-company/web assets:pixel\`

---

## วิธีเปลี่ยนภาพเอง & เพิ่มธีมฐานใหม่
1. **เปลี่ยนภาพเอง:** นำไฟล์ \`.png\` พื้นหลังโปร่งใสมาวางทับชื่อไฟล์เดิมในโฟลเดอร์ธีมหรือ \`characters/<role_key>/\` แล้วรีเฟรชหน้าเว็บได้ทันที
2. **เพิ่มธีมฐานใหม่ (ธีมที่ 4, 5, ...):** คัดลอกโฟลเดอร์ \`themes/software-house/\` เป็น \`themes/<new-theme-id>/\`, แก้ภาพ + \`theme.manifest.json\`, แล้วเพิ่มรายการใน \`OFFICE_THEMES\` ภายใน \`apps/web/src/features/office-canvas/office-theme-registry.ts\` ปุ่มเลือกธีม \`Base: ...\` จะแสดงธีมใหม่ให้อัตโนมัติทันที
`;
}

// ============================================================================
// MAIN EXECUTION
// ============================================================================
function main() {
  let fileCount = 0;

  // 1. All 3 Themes (28 PNGs each = 84 theme PNGs)
  for (const themeDef of THEME_GENERATORS) {
    const themeBase = `themes/${themeDef.id}`;
    // Base (7)
    writeAssetFile(`${themeBase}/base/floor-tile.png`, themeDef.render.floor());
    writeAssetFile(`${themeBase}/base/floor-tile-alt.png`, themeDef.render.floorAlt());
    writeAssetFile(`${themeBase}/base/floor-ceo.png`, createCeoFloorTile(PixelCanvas, themeDef.id));
    writeAssetFile(
      `${themeBase}/base/floor-corridor.png`,
      createCorridorFloorTile(PixelCanvas, themeDef.id),
    );
    writeAssetFile(`${themeBase}/base/wall-left.png`, themeDef.render.wallLeft());
    writeAssetFile(`${themeBase}/base/wall-right.png`, themeDef.render.wallRight());
    writeAssetFile(`${themeBase}/base/wall-sign.png`, createWallSign(PixelCanvas, themeDef.id));

    // Partitions (4)
    writeAssetFile(
      `${themeBase}/partitions/glass-wall-left.png`,
      createGlassWall(PixelCanvas, themeDef.id, 'left'),
    );
    writeAssetFile(
      `${themeBase}/partitions/glass-wall-right.png`,
      createGlassWall(PixelCanvas, themeDef.id, 'right'),
    );
    writeAssetFile(
      `${themeBase}/partitions/partition-low-left.png`,
      createLowPartition(PixelCanvas, themeDef.id, 'left'),
    );
    writeAssetFile(
      `${themeBase}/partitions/partition-low-right.png`,
      createLowPartition(PixelCanvas, themeDef.id, 'right'),
    );

    // Doors (3 frames)
    writeAssetFile(
      `${themeBase}/doors/glass-door-closed.png`,
      createGlassDoorFrame(PixelCanvas, themeDef.id, 'closed'),
    );
    writeAssetFile(
      `${themeBase}/doors/glass-door-half.png`,
      createGlassDoorFrame(PixelCanvas, themeDef.id, 'half'),
    );
    writeAssetFile(
      `${themeBase}/doors/glass-door-open.png`,
      createGlassDoorFrame(PixelCanvas, themeDef.id, 'open'),
    );

    // Furniture (6)
    writeAssetFile(`${themeBase}/furniture/desk-idle.png`, themeDef.render.deskIdle());
    writeAssetFile(`${themeBase}/furniture/desk-working.png`, themeDef.render.deskWorking());
    writeAssetFile(`${themeBase}/furniture/desk-alert.png`, themeDef.render.deskAlert());
    writeAssetFile(
      `${themeBase}/furniture/desk-ceo-idle.png`,
      createCeoExecutiveDesk(PixelCanvas, themeDef.id, 'idle'),
    );
    writeAssetFile(
      `${themeBase}/furniture/desk-ceo-working.png`,
      createCeoExecutiveDesk(PixelCanvas, themeDef.id, 'working'),
    );
    writeAssetFile(
      `${themeBase}/furniture/desk-ceo-alert.png`,
      createCeoExecutiveDesk(PixelCanvas, themeDef.id, 'alert'),
    );

    // Props (8)
    writeAssetFile(`${themeBase}/props/server-rack.png`, themeDef.render.serverRack());
    writeAssetFile(`${themeBase}/props/plant.png`, themeDef.render.plant());
    writeAssetFile(`${themeBase}/props/coffee-station.png`, themeDef.render.coffeeStation());
    writeAssetFile(
      `${themeBase}/props/whiteboard-kanban.png`,
      createWhiteboardKanban(PixelCanvas, themeDef.id),
    );
    writeAssetFile(
      `${themeBase}/props/whiteboard-wireframe.png`,
      createWhiteboardWireframe(PixelCanvas, themeDef.id),
    );
    writeAssetFile(
      `${themeBase}/props/blueprint-board.png`,
      createBlueprintBoard(PixelCanvas, themeDef.id),
    );
    writeAssetFile(
      `${themeBase}/props/water-cooler.png`,
      createWaterCooler(PixelCanvas, themeDef.id),
    );
    writeAssetFile(
      `${themeBase}/props/trophy-shelf.png`,
      createTrophyShelf(PixelCanvas, themeDef.id),
    );
    writeAssetFile(`${themeBase}/props/mailbox.png`, createMailboxProp(themeDef.id));

    writeAssetFile(
      `${themeBase}/theme.manifest.json`,
      Buffer.from(`${JSON.stringify(buildThemeManifest(themeDef), null, 2)}\n`, 'utf8'),
    );
    fileCount += 29;
  }

  // 2. Characters (9 roles + default, 4 poses each)
  const poses = ['idle', 'working', 'alert', 'walk'];
  for (const spec of CHARACTER_SPECS) {
    for (const pose of poses) {
      writeAssetFile(`characters/${spec.key}/${pose}.png`, createCharacterSprite(spec, pose));
      fileCount += 1;
    }
  }

  // 2b. Visitor Skins (4 randomized guest avatars x 2 poses)
  const visitorPoses = ['idle', 'walk'];
  for (const spec of VISITOR_SPECS) {
    for (const pose of visitorPoses) {
      writeAssetFile(`visitors/${spec.key}/${pose}.png`, createCharacterSprite(spec, pose));
      fileCount += 1;
    }
  }

  // 3. FX
  writeAssetFile('fx/shadow.png', createShadowFx());
  writeAssetFile('fx/handoff-package.png', createHandoffPackageFx());
  writeAssetFile('fx/bubble-working.png', createBubbleWorkingFx());
  writeAssetFile('fx/bubble-alert.png', createBubbleAlertFx());
  writeAssetFile('fx/bubble-done.png', createBubbleDoneFx());
  fileCount += 5;

  // 4. README
  writeAssetFile('README.md', Buffer.from(buildReadmeMarkdown(), 'utf8'));

  console.log(
    `[assets:pixel] Generated ${fileCount} PNG pixel art assets across ${THEME_GENERATORS.length} themes + manifests + README.md in ${OUTPUT_ROOT}`,
  );
}

main();
