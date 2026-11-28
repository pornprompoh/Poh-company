#!/usr/bin/env node
/**
 * Deterministic 16-bit/32-bit Isometric Pixel Art Asset Generator
 * Zero native dependencies (uses Node.js built-in zlib/fs/path only).
 * Outputs crisp RGBA PNG files into apps/web/public/assets/office/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_ROOT = path.resolve(__dirname, '../public/assets/office');
const THEME_ID = 'software-house';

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
    raw[rowStart] = 0; // filter: None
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

  /**
   * Draws an isometric rectangular prism (box) centered at (cx, topY)
   * where top diamond spans [-halfW..+halfW] horizontally and [0..+halfH*2] vertically.
   */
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

  /**
   * Adds a crisp 1px dark outline around non-transparent pixels.
   */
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
// 1. BASE TILES & WALLS (Theme: software-house, Dark Tech Studio palette)
// ============================================================================
function createFloorTile(isAlt) {
  // Logical 52x26 -> upscaled 2x = 104x52 exact TILE_WIDTH x TILE_HEIGHT
  const c = new PixelCanvas(52, 26);
  const base = isAlt ? '#272f40' : '#2e374a';
  const grain = isAlt ? '#232a39' : '#343f54';
  const bevelLight = isAlt ? '#384359' : '#414e68';
  const bevelDark = '#1a202c';

  const diamond = [
    [26, 0],
    [52, 13],
    [26, 26],
    [0, 13],
  ];
  c.fillPolygon(diamond, base);

  // Subtle pixel floor texture / micro-grid
  for (let y = 1; y < 25; y += 1) {
    for (let x = 2; x < 50; x += 1) {
      const [, , , a] = c.getPixel(x, y);
      if (a === 0) continue;
      if ((x + y * 2) % 7 === 0) {
        c.px(x, y, grain);
      }
    }
  }

  // Subtle floor seam highlights (top-left & top-right) and dark shadow seams (bottom)
  c.line(26, 0, 51, 12, bevelLight);
  c.line(26, 0, 1, 12, bevelLight);
  c.line(1, 13, 25, 25, bevelDark);
  c.line(51, 13, 26, 25, bevelDark);

  // Subtle corner floor stud
  c.px(26, 2, '#4c5b78');
  c.px(26, 23, '#151a24');

  return c.upscale(2).toPngBuffer();
}

function createWallSegment(side) {
  // Logical 28x48 -> upscaled 2x = 56x96
  // Slopes follow exact 2:1 isometric edge (dx = 26, dy = 13)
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

  // Main wall polygon
  c.fillPolygon(
    [
      [xStart, yTopStart],
      [xEnd, yTopEnd],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    wallFace,
  );

  // Top metallic wall cap (thickness 3px)
  c.fillPolygon(
    [
      [xStart, yTopStart - 2],
      [xEnd, yTopEnd - 2],
      [xEnd, yTopEnd + 1],
      [xStart, yTopStart + 1],
    ],
    wallTrim,
  );

  // Dark baseboard along floor seam
  c.fillPolygon(
    [
      [xStart, yTopStart + wallH - 4],
      [xEnd, yTopEnd + wallH - 4],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    baseboard,
  );

  // Subtle accent floor-guide LED line above baseboard (like the reference studio)
  const accentColor = side === 'left' ? '#38bdf8' : '#22d3ee';
  c.line(xStart + 1, yTopStart + wallH - 5, xEnd - 1, yTopEnd + wallH - 5, accentColor, 130);

  if (side === 'left') {
    // Architectural office glass window pane with dark mullions & sky/city glint
    const wx0 = 5;
    const wx1 = 23;
    const wyTop0 = yTopStart - Math.round(((wx0 - xStart) / 26) * 13) + 5;
    const wyTop1 = yTopStart - Math.round(((wx1 - xStart) / 26) * 13) + 5;
    const winH = 16;

    // Outer frame
    c.fillPolygon(
      [
        [wx0 - 1, wyTop0 - 1],
        [wx1 + 1, wyTop1 - 1],
        [wx1 + 1, wyTop1 + winH + 1],
        [wx0 - 1, wyTop0 + winH + 1],
      ],
      wallDark,
    );

    // Glass backdrop (dark twilight blue-slate)
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + winH],
        [wx0, wyTop0 + winH],
      ],
      '#243850',
    );

    // Upper twilight reflection band + subtle city skyline silhouettes
    c.fillPolygon(
      [
        [wx0, wyTop0],
        [wx1, wyTop1],
        [wx1, wyTop1 + 7],
        [wx0, wyTop0 + 7],
      ],
      '#395778',
    );

    // Subtle skyline building rectangles inside window
    for (let bx = wx0 + 2; bx < wx1 - 2; bx += 4) {
      const baseY = wyTop0 - Math.round(((bx - wx0) / (wx1 - wx0)) * (wyTop0 - wyTop1)) + winH;
      const bh = 4 + ((bx * 3) % 5);
      c.rect(bx, baseY - bh, 3, bh, '#1b283b');
      c.px(bx + 1, baseY - bh + 1, '#60a5fa', 160);
    }

    // Glass diagonal sheen
    c.line(wx0 + 2, wyTop0 + 6, wx0 + 7, wyTop0 + 1, '#93c5fd', 110);
    c.line(wx0 + 10, wyTop0 + 4, wx0 + 15, wyTop0 - 1, '#93c5fd', 90);

    // Center mullion
    const midX = Math.floor((wx0 + wx1) / 2);
    const midTopY = Math.floor((wyTop0 + wyTop1) / 2);
    c.line(midX, midTopY, midX, midTopY + winH, wallDark);
  } else {
    // Right wall: dark studio panel + wall-mounted tech status screen / neon light bar
    const px0 = 5;
    const px1 = 23;
    const pyTop0 = yTopStart + Math.round(((px0 - xStart) / 26) * 13) + 6;
    const pyTop1 = yTopStart + Math.round(((px1 - xStart) / 26) * 13) + 6;
    const panelH = 14;

    // Frame
    c.fillPolygon(
      [
        [px0 - 1, pyTop0 - 1],
        [px1 + 1, pyTop1 - 1],
        [px1 + 1, pyTop1 + panelH + 1],
        [px0 - 1, pyTop0 + panelH + 1],
      ],
      wallDark,
    );
    // Screen / dark architecture board
    c.fillPolygon(
      [
        [px0, pyTop0],
        [px1, pyTop1],
        [px1, pyTop1 + panelH],
        [px0, pyTop0 + panelH],
      ],
      '#151c28',
    );
    // Glowing cyan neon bar & diagram nodes on board
    c.line(px0 + 2, pyTop0 + 3, px1 - 2, pyTop1 + 3, '#38bdf8', 220);
    c.line(px0 + 3, pyTop0 + 7, px1 - 5, pyTop1 + 7, '#22c55e', 180);
    c.line(px0 + 2, pyTop0 + 10, px1 - 3, pyTop1 + 10, '#818cf8', 180);
    c.px(px0 + 4, pyTop0 + 6, '#f59e0b');
    c.px(px0 + 11, pyTop0 + 10, '#38bdf8');
  }

  // Outer crisp outlines
  c.line(xStart, yTopStart - 2, xEnd, yTopEnd - 2, outline);
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, outline);
  c.line(xStart, yTopStart - 2, xStart, yTopStart + wallH, outline, 180);
  c.line(xEnd, yTopEnd - 2, xEnd, yTopEnd + wallH, outline, 180);

  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// 2. FURNITURE — ISOMETRIC DESKS (3 STATES: idle, working, alert)
// ============================================================================
function createDesk(state) {
  // Logical 48x40 -> upscaled 2x = 96x80
  const c = new PixelCanvas(48, 40);

  // Contact shadow
  c.ellipse(24, 31, 18, 8, '#090b10', 110);

  // Dark steel desk legs (4 legs)
  const legColor = '#252b38';
  const legDark = '#151922';
  c.rect(10, 22, 2, 10, legColor);
  c.rect(23, 28, 2, 9, legDark);
  c.rect(36, 22, 2, 10, legDark);

  // Under-desk PC tower on right leg side
  c.isoBox(33, 20, 4, 2, 8, {
    top: '#323a4c',
    left: '#232938',
    right: '#1a1f2b',
    outline: '#11151d',
  });
  c.px(31, 25, state === 'alert' ? '#ef4444' : state === 'working' ? '#22c55e' : '#38bdf8');
  c.px(31, 27, '#475569');

  // Warm wooden tabletop (inspired by reference image's warm oak desks!)
  c.isoBox(24, 10, 17, 8, 3, {
    top: '#a9825c',
    left: '#85603e',
    right: '#694a2f',
    highlight: '#c59e78',
    outline: '#161922',
  });

  // Subtle wood grain pixels on tabletop
  c.line(15, 17, 25, 12, '#997350', 140);
  c.line(19, 21, 31, 15, '#997350', 140);

  // Desk mat (dark charcoal pad)
  c.fillPolygon(
    [
      [23, 15],
      [33, 20],
      [24, 24],
      [14, 19],
    ],
    '#202634',
  );

  // Keyboard & mouse on desk mat
  c.line(18, 19, 25, 22, '#64748b');
  c.line(19, 18, 26, 21, '#94a3b8');
  c.rect(28, 20, 2, 2, '#94a3b8');

  // Coffee mug on left corner of desk
  c.rect(11, 15, 3, 3, '#e2e8f0');
  c.px(12, 15, '#78350f');
  c.px(11, 18, '#64748b');

  // Monitor stand (back-center of desk)
  c.rect(22, 12, 4, 3, '#1e2430');
  c.rect(20, 14, 7, 2, '#334155');

  // Wide Monitor Bezel (angled slightly isometric-front)
  const monX = 14;
  const monY = 2;
  const monW = 20;
  const monH = 11;
  c.rect(monX, monY, monW, monH, '#1b202c');
  c.rect(monX + 1, monY + 1, monW - 2, monH - 2, '#0f141e');
  // Bezel top highlight
  c.line(monX, monY, monX + monW - 1, monY, '#475569');

  // Monitor screen contents by state
  if (state === 'idle') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#1e293b');
    // Subtle standby code bars
    c.line(monX + 4, monY + 4, monX + 10, monY + 4, '#475569');
    c.line(monX + 4, monY + 6, monX + 13, monY + 6, '#334155');
    c.px(monX + monW - 3, monY + monH - 2, '#38bdf8');
  } else if (state === 'working') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#0c2338');
    // Bright syntax-highlighted code lines
    c.line(monX + 3, monY + 3, monX + 9, monY + 3, '#38bdf8');
    c.line(monX + 11, monY + 3, monX + 15, monY + 3, '#34d399');
    c.line(monX + 4, monY + 5, monX + 14, monY + 5, '#7dd3fc');
    c.line(monX + 3, monY + 7, monX + 11, monY + 7, '#a78bfa');
    c.line(monX + 13, monY + 7, monX + 16, monY + 7, '#fbbf24');
    // Screen glow cast onto desk mat & top
    c.ellipse(24, 17, 9, 4, '#38bdf8', 48);
    c.px(monX + monW - 3, monY + monH - 2, '#22c55e');
  } else {
    // alert state
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#3b1118');
    // Red/Amber hazard frame + exclamation mark
    c.rect(monX + 3, monY + 3, monW - 6, 1, '#ef4444');
    c.rect(monX + 3, monY + monH - 4, monW - 6, 1, '#ef4444');
    c.rect(monX + 9, monY + 3, 2, 4, '#fbbf24');
    c.rect(monX + 9, monY + 8, 2, 1, '#fbbf24');
    // Warm red glow cast onto desk
    c.ellipse(24, 17, 10, 4, '#ef4444', 58);
    c.px(monX + monW - 3, monY + monH - 2, '#ef4444');
  }

  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// 3. PROPS (server-rack, plant, coffee-station)
// ============================================================================
function createServerRack() {
  // Logical 32x44 -> upscaled 2x = 64x88
  const c = new PixelCanvas(32, 44);
  c.ellipse(16, 37, 11, 5, '#090b10', 110);

  // Tall dark server cabinet
  c.isoBox(16, 4, 10, 5, 24, {
    top: '#444e63',
    left: '#2b3242',
    right: '#1e2330',
    highlight: '#63718d',
    outline: '#12151e',
  });

  // Rack bays on front-left face + glowing status LEDs
  const ledColors = ['#22c55e', '#38bdf8', '#22c55e', '#f59e0b', '#22c55e', '#38bdf8'];
  for (let i = 0; i < 6; i += 1) {
    const by = 12 + i * 4;
    c.line(8, by, 14, by + 3, '#151923');
    c.line(8, by + 1, 14, by + 4, '#394256');
    c.px(9, by + 1, ledColors[i]);
    c.px(11, by + 2, i % 2 === 0 ? '#38bdf8' : '#22c55e');
  }

  // Side ventilation grille on front-right face
  for (let i = 0; i < 5; i += 1) {
    const by = 13 + i * 4;
    c.line(18, by + 3, 24, by, '#141821');
  }

  return c.upscale(2).toPngBuffer();
}

function createPlant() {
  // Logical 24x32 -> upscaled 2x = 48x64
  const c = new PixelCanvas(24, 32);
  c.ellipse(12, 27, 7, 3, '#090b10', 110);

  // Isometric ceramic pot
  c.isoBox(12, 16, 6, 3, 6, {
    top: '#523a29', // dark potting soil
    left: '#cbd5e1',
    right: '#94a3b8',
    highlight: '#e2e8f0',
    outline: '#151922',
  });
  // Pot rim
  c.line(6, 19, 12, 22, '#f1f5f9');
  c.line(12, 22, 18, 19, '#cbd5e1');

  // Layered lush pixel foliage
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

  // Composite leaves onto pot canvas
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 24; x += 1) {
      const p = leaves.getPixel(x, y);
      if (p[3] > 0) c.px(x, y, p);
    }
  }

  return c.upscale(2).toPngBuffer();
}

function createCoffeeStation() {
  // Logical 32x38 -> upscaled 2x = 64x76
  const c = new PixelCanvas(32, 38);
  c.ellipse(16, 32, 12, 5, '#090b10', 110);

  // Office counter cabinet
  c.isoBox(16, 15, 11, 5, 11, {
    top: '#cbd5e1',
    left: '#64748b',
    right: '#475569',
    highlight: '#f1f5f9',
    outline: '#141822',
  });

  // Water cooler jug on right side of counter (iconic nod to reference image!)
  c.rect(20, 6, 6, 9, '#38bdf8');
  c.rect(21, 7, 2, 7, '#7dd3fc');
  c.rect(24, 7, 1, 7, '#0284c7');
  c.rect(21, 5, 4, 1, '#e2e8f0');
  c.rect(20, 15, 6, 3, '#e2e8f0');
  c.px(22, 16, '#ef4444');
  c.px(24, 16, '#3b82f6');

  // Compact dark espresso maker on left side
  c.rect(9, 10, 7, 8, '#1e293b');
  c.rect(10, 11, 5, 2, '#475569');
  c.px(14, 11, '#22c55e');
  // Coffee mug underneath
  c.rect(11, 15, 3, 3, '#f8fafc');
  c.px(12, 15, '#92400e');

  // Steam pixels
  c.px(12, 8, '#e2e8f0', 160);
  c.px(13, 6, '#e2e8f0', 110);

  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// 4. CHARACTERS (9 ROLES + DEFAULT x 4 STATES = 40 PNGs)
// Logical 24x32 -> upscaled 2x = 48x64 (Anchor: x=0.5, y=0.85)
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

function createCharacterSprite(spec, pose) {
  // Logical 24x32 -> upscaled 2x = 48x64
  const c = new PixelCanvas(24, 32);
  const topHi = shadeHex(spec.top, 26);
  const topLo = shadeHex(spec.top, -28);
  const hairHi = shadeHex(spec.hair, 24);
  const skinLo = shadeHex(spec.skin, -22);
  const shoe = '#111827';

  // Vertical bob offset by pose
  const headY = pose === 'working' ? 6 : pose === 'alert' ? 4 : pose === 'walk' ? 5 : 5;
  const torsoY = headY + 8;

  // --- LEGS & SHOES ---
  if (pose === 'walk') {
    // Mid-stride isometric walking legs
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

  // --- TORSO / OUTFIT ---
  c.rect(8, torsoY, 8, 8, spec.top);
  c.rect(8, torsoY, 3, 7, topHi);
  c.rect(14, torsoY + 1, 2, 7, topLo);
  // Collar / Shirt V
  c.rect(11, torsoY, 2, 2, '#f8fafc');
  // Belt line
  c.rect(8, torsoY + 7, 8, 1, '#1e293b');

  // --- ARMS BY POSE ---
  if (pose === 'working') {
    // Both arms angled forward typing
    c.rect(6, torsoY + 1, 2, 4, topHi);
    c.rect(6, torsoY + 5, 3, 2, spec.skin);
    c.rect(16, torsoY + 1, 2, 4, topLo);
    c.rect(15, torsoY + 5, 3, 2, spec.skin);
  } else if (pose === 'alert') {
    // Arms raised up in alert!
    c.rect(6, torsoY - 3, 2, 5, topHi);
    c.rect(6, torsoY - 4, 2, 2, spec.skin);
    c.rect(16, torsoY - 3, 2, 5, topLo);
    c.rect(16, torsoY - 4, 2, 2, spec.skin);
  } else if (pose === 'walk') {
    // Swinging arms while walking
    c.rect(6, torsoY + 1, 2, 5, topHi);
    c.rect(6, torsoY + 6, 2, 2, spec.skin);
    c.rect(16, torsoY, 2, 5, topLo);
    c.rect(16, torsoY + 5, 2, 2, spec.skin);
  } else {
    // Calm idle arms
    c.rect(6, torsoY + 1, 2, 5, topHi);
    c.rect(6, torsoY + 6, 2, 2, spec.skin);
    c.rect(16, torsoY + 1, 2, 5, topLo);
    c.rect(16, torsoY + 6, 2, 2, spec.skin);
  }

  // --- ROLE ACCESSORIES ON TORSO / HANDS ---
  if (spec.accessory === 'tie_gold') {
    c.rect(11, torsoY + 1, 2, 5, spec.accent);
    c.px(9, torsoY + 2, '#fde047'); // gold lapel pin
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
    c.rect(9, torsoY + 4, 6, 2, topLo); // hoodie kangaroo pocket
  } else if (spec.accessory === 'badge_terminal') {
    c.rect(13, torsoY + 2, 2, 3, '#0f172a');
    c.px(13, torsoY + 3, '#2dd4bf');
  } else if (spec.accessory === 'magnifier') {
    c.rect(16, torsoY + 3, 3, 3, '#bae6fd');
    c.px(17, torsoY + 6, '#78350f');
  } else if (spec.accessory === 'cap_lanyard') {
    c.rect(11, torsoY + 2, 2, 4, '#22d3ee');
    c.px(11, torsoY + 5, '#f8fafc');
  }

  // --- HEAD ---
  c.rect(8, headY, 8, 8, spec.skin);
  c.rect(14, headY + 1, 2, 6, skinLo); // right cheek shade

  // Eyes & Expression
  if (pose === 'alert') {
    // Wide alert eyes + open mouth
    c.rect(9, headY + 4, 2, 2, '#ffffff');
    c.px(10, headY + 4, '#111827');
    c.rect(13, headY + 4, 2, 2, '#ffffff');
    c.px(14, headY + 4, '#111827');
    c.px(11, headY + 6, '#991b1b');
  } else if (pose === 'working') {
    // Focused eyes looking slightly forward-down
    c.px(10, headY + 4, '#0f172a');
    c.px(14, headY + 4, '#0f172a');
    c.px(9, headY + 4, '#38bdf8', 110); // monitor glint in eyes!
    c.px(13, headY + 4, '#38bdf8', 110);
  } else {
    c.px(10, headY + 4, '#0f172a');
    c.px(14, headY + 4, '#0f172a');
  }

  // Glasses for architect & visual_reviewer
  if (spec.accessory === 'glasses_blueprint' || spec.accessory === 'glasses_lens') {
    const rim = spec.accessory === 'glasses_lens' ? '#c084fc' : '#1e293b';
    c.rect(9, headY + 3, 3, 3, rim, 180);
    c.rect(13, headY + 3, 3, 3, rim, 180);
    c.px(10, headY + 4, '#e0f2fe');
    c.px(14, headY + 4, '#e0f2fe');
    c.px(12, headY + 4, rim);
  }

  // --- HAIR & HEADGEAR ---
  if (spec.hairStyle === 'cap') {
    c.rect(7, headY - 1, 10, 3, '#1e293b');
    c.rect(8, headY - 2, 8, 2, spec.top);
    c.rect(13, headY + 1, 5, 1, spec.accent); // cap visor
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
      c.px(14, headY, '#94a3b8'); // executive silver temple highlight
    } else {
      c.rect(7, headY, 1, 3, spec.hair);
      c.rect(16, headY, 1, 3, spec.hair);
    }
  }

  // Studio headphones for UI Designer
  if (spec.accessory === 'headphones') {
    c.line(8, headY - 2, 15, headY - 2, '#f472b6');
    c.rect(6, headY + 2, 2, 4, '#f472b6');
    c.rect(16, headY + 2, 2, 4, '#f472b6');
    c.px(6, headY + 3, '#fdf2f8');
  }

  // Crisp 1px pixel-art dark outline around whole silhouette
  c.addOutline('#141824', 180);

  // Subtle alert rim pulse tint
  if (pose === 'alert') {
    c.px(7, headY - 2, '#ef4444', 180);
    c.px(16, headY - 2, '#ef4444', 180);
  }

  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// 5. FX SPRITES (shadow, handoff-package, bubble-working, bubble-alert, bubble-done)
// ============================================================================
function createShadowFx() {
  // Logical 20x10 -> upscaled 2x = 40x20
  const c = new PixelCanvas(20, 10);
  c.ellipse(10, 5, 8.5, 4, '#05070b', 95);
  c.ellipse(10, 5, 6, 2.6, '#05070b', 110);
  return c.upscale(2).toPngBuffer();
}

function createHandoffPackageFx() {
  // Logical 12x12 -> upscaled 2x = 24x24
  const c = new PixelCanvas(12, 12);
  c.rect(2, 3, 8, 6, '#fde047');
  c.rect(2, 3, 8, 2, '#fef08a');
  c.line(2, 4, 5, 6, '#b45309');
  c.line(9, 4, 6, 6, '#b45309');
  c.rect(5, 5, 2, 2, '#06b6d4'); // glowing cyan data seal
  c.addOutline('#18181b', 160);
  return c.upscale(2).toPngBuffer();
}

function createBubbleWorkingFx() {
  // Logical 16x12 -> upscaled 2x = 32x24
  const c = new PixelCanvas(16, 12);
  c.rect(2, 2, 12, 7, '#0f172a');
  c.rect(3, 1, 10, 1, '#38bdf8');
  c.rect(3, 9, 10, 1, '#38bdf8');
  c.rect(1, 2, 1, 7, '#38bdf8');
  c.rect(14, 2, 1, 7, '#38bdf8');
  // Tail
  c.rect(7, 10, 2, 1, '#38bdf8');
  c.px(7, 11, '#38bdf8');
  // 3 glowing code dots
  c.rect(4, 4, 2, 2, '#7dd3fc');
  c.rect(7, 4, 2, 2, '#38bdf8');
  c.rect(10, 4, 2, 2, '#34d399');
  return c.upscale(2).toPngBuffer();
}

function createBubbleAlertFx() {
  // Logical 14x14 -> upscaled 2x = 28x28
  const c = new PixelCanvas(14, 14);
  c.ellipse(7, 6, 5.2, 5.2, '#ef4444');
  c.ellipse(7, 6, 4.2, 4.2, '#dc2626');
  c.px(7, 11, '#ef4444');
  c.px(7, 12, '#ef4444');
  // Crisp white exclamation mark
  c.rect(6, 3, 2, 4, '#ffffff');
  c.rect(6, 8, 2, 2, '#ffffff');
  c.addOutline('#18181b', 160);
  return c.upscale(2).toPngBuffer();
}

function createBubbleDoneFx() {
  // Logical 14x14 -> upscaled 2x = 28x28
  const c = new PixelCanvas(14, 14);
  c.ellipse(7, 6, 5.2, 5.2, '#22c55e');
  c.ellipse(7, 6, 4.2, 4.2, '#16a34a');
  c.px(7, 11, '#22c55e');
  c.px(7, 12, '#22c55e');
  // Crisp white checkmark
  c.line(4, 6, 6, 8, '#ffffff');
  c.line(6, 8, 10, 4, '#ffffff');
  c.line(4, 7, 6, 9, '#ffffff');
  c.line(6, 9, 10, 5, '#ffffff');
  c.addOutline('#0f1f14', 160);
  return c.upscale(2).toPngBuffer();
}

// ============================================================================
// 6. THEME MANIFEST & README WRITER
// ============================================================================
function buildThemeManifest() {
  return {
    id: THEME_ID,
    name: 'Software House Studio',
    version: '1.0.0',
    tileWidth: 104,
    tileHeight: 52,
    anchors: {
      floor: { x: 0.5, y: 0.5 },
      wallLeft: { x: 0.5, y: 0.86 },
      wallRight: { x: 0.5, y: 0.86 },
      desk: { x: 0.5, y: 0.68 },
      prop: { x: 0.5, y: 0.8 },
      character: { x: 0.5, y: 0.85 },
    },
    palette: {
      background: '#09090b',
      slabLeft: '#0f131c',
      slabRight: '#171d2b',
      rimBorder: '#3b4760',
      screenWorkingGlow: '#38bdf8',
      screenAlertGlow: '#ef4444',
      handoffLine: '#22d3ee',
    },
    assets: {
      base: {
        floorTile: 'base/floor-tile.png',
        floorTileAlt: 'base/floor-tile-alt.png',
        wallLeft: 'base/wall-left.png',
        wallRight: 'base/wall-right.png',
      },
      furniture: {
        deskIdle: 'furniture/desk-idle.png',
        deskWorking: 'furniture/desk-working.png',
        deskAlert: 'furniture/desk-alert.png',
      },
      props: {
        serverRack: 'props/server-rack.png',
        plant: 'props/plant.png',
        coffeeStation: 'props/coffee-station.png',
      },
    },
    decorPlacements: [
      { prop: 'plant', edge: 'top-left', offsetX: 0, offsetY: 0 },
      { prop: 'coffeeStation', edge: 'back-left', offsetX: 0, offsetY: 2 },
      { prop: 'plant', edge: 'back-left', offsetX: 0, offsetY: 6 },
      { prop: 'serverRack', edge: 'back-right', offsetX: 5, offsetY: 0 },
      { prop: 'serverRack', edge: 'back-right', offsetX: 6, offsetY: 0 },
      { prop: 'serverRack', edge: 'back-right', offsetX: 7, offsetY: 0 },
      { prop: 'plant', edge: 'top-right', offsetX: 8, offsetY: 0 },
    ],
  };
}

function buildReadmeMarkdown() {
  return `# Poh-company Isometric Pixel Art Assets

โฟลเดอร์นี้เก็บไฟล์ภาพ **16-bit/32-bit Isometric Pixel Art** แบบแยกเลเยอร์สำหรับฉากห้องทำงาน PixiJS (\`apps/web/src/features/office-canvas/\`) โดยออกแบบให้เปลี่ยนภาพทับได้ทันทีโดยไม่ต้องแก้โค้ด และรองรับการเพิ่มธีมฐานใหม่ในอนาคต (Multi-Theme)

---

## โครงสร้างโฟลเดอร์

\`\`\`text
apps/web/public/assets/office/
├── README.md
├── themes/
│   └── software-house/              # ธีมฐานหลัก (Poh Software House)
│       ├── theme.manifest.json      # เมทาดาตาธีม: tileSize, anchors, palette, decorPlacements
│       ├── base/
│       │   ├── floor-tile.png
│       │   ├── floor-tile-alt.png
│       │   ├── wall-left.png
│       │   └── wall-right.png
│       ├── furniture/
│       │   ├── desk-idle.png
│       │   ├── desk-working.png
│       │   └── desk-alert.png
│       └── props/
│           ├── server-rack.png
│           ├── plant.png
│           └── coffee-station.png
├── characters/                      # แยก 1 โฟลเดอร์ต่อ 1 ตำแหน่ง
│   ├── ceo_manager/                 # idle.png, working.png, alert.png, walk.png
│   ├── pm_ba/
│   ├── architect/
│   ├── ui_designer/
│   ├── frontend_dev/
│   ├── backend_dev/
│   ├── qa_engineer/
│   ├── visual_reviewer/
│   ├── devops_release/
│   └── default/                     # Fallback สำหรับ Custom Agent จาก Agent Pool
└── fx/
    ├── shadow.png
    ├── handoff-package.png
    ├── bubble-working.png
    ├── bubble-alert.png
    └── bubble-done.png
\`\`\`

---

## ขนาดพิกเซลและจุด Anchor มาตรฐาน

| หมวด | ไฟล์ | ขนาด (Width × Height) | Anchor (x, y) | หมายเหตุ |
| --- | --- | :---: | :---: | --- |
| **Base (พื้น)** | \`floor-tile.png\`, \`floor-tile-alt.png\` | \`104 × 52\` px | \`(0.5, 0.5)\` | อัตราส่วน Isometric 2:1 ตรงกับ \`TILE_WIDTH\`/\`TILE_HEIGHT\` |
| **Base (ผนัง)** | \`wall-left.png\`, \`wall-right.png\` | \`56 × 96\` px | \`(0.5, 0.86)\` | ผนังชิดขอบบนซ้าย-บนขวาของห้อง |
| **Furniture** | \`desk-idle.png\`, \`desk-working.png\`, \`desk-alert.png\` | \`96 × 80\` px | \`(0.5, 0.68)\` | โต๊ะทำงาน + จอคอมพิวเตอร์ 3 สถานะ |
| **Props** | \`server-rack.png\` | \`64 × 88\` px | \`(0.5, 0.80)\` | ตู้เซิร์ฟเวอร์มีไฟสถานะ |
| **Props** | \`plant.png\` | \`48 × 64\` px | \`(0.5, 0.82)\` | กระถางต้นไม้ประดับห้อง |
| **Props** | \`coffee-station.png\` | \`64 × 76\` px | \`(0.5, 0.80)\` | มุมกาแฟและตู้น้ำ |
| **Characters** | \`idle.png\`, \`working.png\`, \`alert.png\`, \`walk.png\` | \`48 × 64\` px | \`(0.5, 0.85)\` | พื้นหลังโปร่งใส (RGBA PNG) วางเท้าตรงกลางล่าง |
| **FX** | \`shadow.png\` | \`40 × 20\` px | \`(0.5, 0.5)\` | เงาใต้เท้า |
| **FX** | \`handoff-package.png\` | \`24 × 24\` px | \`(0.5, 0.5)\` | ซอง/แพ็กเกจตอนเดิน Handoff |
| **FX** | \`bubble-working.png\` | \`32 × 24\` px | \`(0.5, 1.0)\` | ไอคอนกำลังทำงานเหนือหัว |
| **FX** | \`bubble-alert.png\`, \`bubble-done.png\` | \`28 × 28\` px | \`(0.5, 1.0)\` | ไอคอนแจ้งเตือนและสำเร็จ |

> ทุก Texture ถูกบังคับโหลดด้วย \`scaleMode = 'nearest'\` ใน PixiJS เพื่อให้คมชัดระดับ Pixel-Perfect เมื่อซูมเข้า-ออก

---

## วิธีเปลี่ยนภาพเอง (Drop-in Replacement)

1. เตรียมภาพ Pixel Art แบบพื้นหลังโปร่งใส (\`.png\`) ให้มีขนาดและตำแหน่ง Anchor ใกล้เคียงตารางด้านบน
2. นำไปวางทับชื่อไฟล์เดิมได้เลย เช่น ต้องการเปลี่ยนตัวละคร Frontend Dev ให้วางทับใน:
   \`apps/web/public/assets/office/characters/frontend_dev/{idle,working,alert,walk}.png\`
3. รีเฟรชหน้าเว็บ ภาพใหม่จะถูกโหลดอัตโนมัติโดยไม่ต้องแก้โค้ด (หากไฟล์ใดหายไป ระบบจะ Fallback ไปใช้ตัวละคร \`default/\` หรือ Placeholder อย่างปลอดภัยไม่พัง)
4. หากต้องการรีเจนภาพมาตรฐานชุดเดิมทั้งหมดกลับมา สามารถรันคำสั่ง:
   \`\`\`bash
   pnpm --filter @poh-company/web assets:pixel
   \`\`\`

---

## วิธีเพิ่มธีมฐานใหม่ในอนาคต (Multi-Theme)

1. คัดลอกโฟลเดอร์ \`themes/software-house/\` เป็น \`themes/<new-theme-id>/\` (เช่น \`themes/content-agency/\`)
2. เปลี่ยนไฟล์ภาพใน \`base/\`, \`furniture/\`, \`props/\` และปรับ \`id\`, \`name\`, \`palette\`, \`decorPlacements\` ใน \`themes/<new-theme-id>/theme.manifest.json\`
3. เพิ่มการแมป \`domain_type\` หรือ \`slug\` → \`<new-theme-id>\` ใน \`apps/web/src/features/office-canvas/office-theme-registry.ts\` เพียงจุดเดียว
`;
}

// ============================================================================
// MAIN EXECUTION
// ============================================================================
function main() {
  let fileCount = 0;

  // 1. Theme base
  const themeBase = `themes/${THEME_ID}`;
  writeAssetFile(`${themeBase}/base/floor-tile.png`, createFloorTile(false));
  writeAssetFile(`${themeBase}/base/floor-tile-alt.png`, createFloorTile(true));
  writeAssetFile(`${themeBase}/base/wall-left.png`, createWallSegment('left'));
  writeAssetFile(`${themeBase}/base/wall-right.png`, createWallSegment('right'));
  fileCount += 4;

  // 2. Theme furniture
  writeAssetFile(`${themeBase}/furniture/desk-idle.png`, createDesk('idle'));
  writeAssetFile(`${themeBase}/furniture/desk-working.png`, createDesk('working'));
  writeAssetFile(`${themeBase}/furniture/desk-alert.png`, createDesk('alert'));
  fileCount += 3;

  // 3. Theme props
  writeAssetFile(`${themeBase}/props/server-rack.png`, createServerRack());
  writeAssetFile(`${themeBase}/props/plant.png`, createPlant());
  writeAssetFile(`${themeBase}/props/coffee-station.png`, createCoffeeStation());
  fileCount += 3;

  // 4. Characters (9 roles + default, 4 poses each)
  const poses = ['idle', 'working', 'alert', 'walk'];
  for (const spec of CHARACTER_SPECS) {
    for (const pose of poses) {
      writeAssetFile(`characters/${spec.key}/${pose}.png`, createCharacterSprite(spec, pose));
      fileCount += 1;
    }
  }

  // 5. FX
  writeAssetFile('fx/shadow.png', createShadowFx());
  writeAssetFile('fx/handoff-package.png', createHandoffPackageFx());
  writeAssetFile('fx/bubble-working.png', createBubbleWorkingFx());
  writeAssetFile('fx/bubble-alert.png', createBubbleAlertFx());
  writeAssetFile('fx/bubble-done.png', createBubbleDoneFx());
  fileCount += 5;

  // 6. Manifest + README
  writeAssetFile(
    `${themeBase}/theme.manifest.json`,
    Buffer.from(`${JSON.stringify(buildThemeManifest(), null, 2)}\n`, 'utf8'),
  );
  writeAssetFile('README.md', Buffer.from(buildReadmeMarkdown(), 'utf8'));

  console.log(
    `[assets:pixel] Generated ${fileCount} PNG pixel art assets + theme.manifest.json + README.md in ${OUTPUT_ROOT}`,
  );
}

main();
