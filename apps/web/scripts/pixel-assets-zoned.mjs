/**
 * Zoned Office Pixel Art Renderers (Floors, Wall Sign, Glass Walls, Low Partitions,
 * 3-Frame Glass Doors, CEO Executive Desk, and 5 Department Props) for all 3 themes.
 */

const THEME_ZONED_PALETTES = {
  'software-house': {
    ceoFloorBase: '#4a3324',
    ceoFloorAlt: '#593e2c',
    ceoFloorBevel: '#6e4e38',
    ceoFloorDark: '#261a12',
    corridorBase: '#2a3345',
    corridorStripe: '#38bdf8',
    corridorAccent: '#f59e0b',
    glassTint: '#7dd3fc',
    glassHighlight: '#e0f2fe',
    glassFrame: '#586780',
    glassFrameDark: '#242c3b',
    lowPanel: '#354054',
    lowPanelHi: '#4a5873',
    lowCap: '#7d8da8',
    lowAccent: '#38bdf8',
    signPlate: '#141a26',
    signBorder: '#38bdf8',
    signText: '#bae6fd',
    signGlow: '#38bdf8',
    ceoDeskTop: '#7a4e32',
    ceoDeskLeft: '#5c3923',
    ceoDeskRight: '#452a19',
    ceoDeskHi: '#9c6846',
    ceoTrim: '#f59e0b',
    boardFrame: '#475569',
    boardAccent: '#38bdf8',
    shelfWood: '#6e472b',
    shelfDark: '#472c1a',
  },
  'cyberpunk-lab': {
    ceoFloorBase: '#221338',
    ceoFloorAlt: '#2e184d',
    ceoFloorBevel: '#e879f9',
    ceoFloorDark: '#0f081a',
    corridorBase: '#150e24',
    corridorStripe: '#22d3ee',
    corridorAccent: '#e879f9',
    glassTint: '#22d3ee',
    glassHighlight: '#f5d0fe',
    glassFrame: '#3a275c',
    glassFrameDark: '#160d26',
    lowPanel: '#22163b',
    lowPanelHi: '#342259',
    lowCap: '#22d3ee',
    lowAccent: '#e879f9',
    signPlate: '#10091f',
    signBorder: '#e879f9',
    signText: '#67e8f9',
    signGlow: '#e879f9',
    ceoDeskTop: '#332252',
    ceoDeskLeft: '#221638',
    ceoDeskRight: '#170f29',
    ceoDeskHi: '#5a3d8f',
    ceoTrim: '#22d3ee',
    boardFrame: '#3b2761',
    boardAccent: '#e879f9',
    shelfWood: '#2b1c47',
    shelfDark: '#1a112e',
  },
  'cozy-loft': {
    ceoFloorBase: '#4f3624',
    ceoFloorAlt: '#6b2727',
    ceoFloorBevel: '#d97706',
    ceoFloorDark: '#24170f',
    corridorBase: '#31231b',
    corridorStripe: '#f59e0b',
    corridorAccent: '#d97706',
    glassTint: '#fde68a',
    glassHighlight: '#fef9c3',
    glassFrame: '#29221d',
    glassFrameDark: '#14100d',
    lowPanel: '#4f3829',
    lowPanelHi: '#6b4c37',
    lowCap: '#a8784e',
    lowAccent: '#f59e0b',
    signPlate: '#211610',
    signBorder: '#f59e0b',
    signText: '#fef3c7',
    signGlow: '#f59e0b',
    ceoDeskTop: '#8f5d38',
    ceoDeskLeft: '#6e4527',
    ceoDeskRight: '#54331c',
    ceoDeskHi: '#b57b4e',
    ceoTrim: '#fbbf24',
    boardFrame: '#6b4930',
    boardAccent: '#f59e0b',
    shelfWood: '#7a5030',
    shelfDark: '#4f321d',
  },
};

// Tiny crisp 3x5 bitmap pixel font for the isometric wall sign "POH SOFTWARE HOUSE"
const FONT_3X5 = {
  A: ['010', '101', '111', '101', '101'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  H: ['101', '101', '111', '101', '101'],
  O: ['111', '101', '101', '101', '111'],
  P: ['111', '101', '111', '100', '100'],
  R: ['110', '101', '110', '101', '101'],
  S: ['111', '100', '111', '001', '111'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  W: ['101', '101', '111', '111', '101'],
  ' ': ['00', '00', '00', '00', '00'],
};

export function createCeoFloorTile(PixelCanvas, themeId) {
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(52, 26);

  c.fillPolygon(
    [
      [26, 0],
      [52, 13],
      [26, 26],
      [0, 13],
    ],
    p.ceoFloorBase,
  );

  if (themeId === 'cyberpunk-lab') {
    // Glowing executive hex/diamond grid
    c.line(26, 4, 42, 13, p.ceoFloorBevel, 150);
    c.line(42, 13, 26, 22, p.ceoFloorBevel, 150);
    c.line(26, 22, 10, 13, p.ceoFloorBevel, 150);
    c.line(10, 13, 26, 4, p.ceoFloorBevel, 150);
    c.px(26, 13, '#22d3ee');
  } else if (themeId === 'cozy-loft') {
    // Oak border + crimson woven rug inlay with gold trim
    c.fillPolygon(
      [
        [26, 4],
        [44, 13],
        [26, 22],
        [8, 13],
      ],
      p.ceoFloorAlt,
    );
    c.line(26, 4, 44, 13, p.ceoFloorBevel, 190);
    c.line(44, 13, 26, 22, p.ceoFloorBevel, 190);
    c.line(26, 22, 8, 13, p.ceoFloorBevel, 190);
    c.line(8, 13, 26, 4, p.ceoFloorBevel, 190);
  } else {
    // Executive mahogany parquet bands
    for (let y = 1; y < 25; y += 1) {
      for (let x = 2; x < 50; x += 1) {
        const [, , , a] = c.getPixel(x, y);
        if (a === 0) continue;
        if (Math.floor((x + y * 2) / 6) % 2 === 0) {
          c.px(x, y, p.ceoFloorAlt);
        }
      }
    }
  }

  c.line(26, 0, 51, 12, p.ceoFloorBevel, 180);
  c.line(26, 0, 1, 12, p.ceoFloorBevel, 180);
  c.line(1, 13, 25, 25, p.ceoFloorDark);
  c.line(51, 13, 26, 25, p.ceoFloorDark);
  return c.upscale(2).toPngBuffer();
}

export function createCorridorFloorTile(PixelCanvas, themeId) {
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(52, 26);

  c.fillPolygon(
    [
      [26, 0],
      [52, 13],
      [26, 26],
      [0, 13],
    ],
    p.corridorBase,
  );

  // Crisp subtle corridor guide strips along both isometric axes
  c.line(13, 7, 39, 19, p.corridorStripe, 110);
  c.line(39, 7, 13, 19, p.corridorAccent, 95);
  c.px(26, 13, p.corridorStripe, 200);

  c.line(26, 0, 51, 12, p.corridorStripe, 85);
  c.line(26, 0, 1, 12, p.corridorStripe, 85);
  c.line(1, 13, 25, 25, '#121620');
  c.line(51, 13, 26, 25, '#121620');
  return c.upscale(2).toPngBuffer();
}

export function createWallSign(PixelCanvas, themeId) {
  // Logical 104x62 -> upscaled 2x = 208x124 (right-wall isometric slope dx=+2, dy=+1)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(104, 62);

  // Isometric backing sign plate tilted along back-right wall
  const x0 = 6;
  const x1 = 98;
  const y0 = 6;
  const y1 = 52;
  const plateH = 12;

  c.fillPolygon(
    [
      [x0 - 1, y0 - 1],
      [x1 + 1, y1 - 1],
      [x1 + 1, y1 + plateH + 1],
      [x0 - 1, y0 + plateH + 1],
    ],
    p.signBorder,
    200,
  );
  c.fillPolygon(
    [
      [x0, y0],
      [x1, y1],
      [x1, y1 + plateH],
      [x0, y0 + plateH],
    ],
    p.signPlate,
    240,
  );

  // Draw glowing isometric pixel text: "POH SOFTWARE HOUSE"
  const text = 'POH SOFTWARE HOUSE';
  let cursorX = 11;
  for (const ch of text) {
    const glyph = FONT_3X5[ch] ?? FONT_3X5[' '];
    const width = glyph[0].length;
    for (let gy = 0; gy < glyph.length; gy += 1) {
      for (let gx = 0; gx < width; gx += 1) {
        if (glyph[gy][gx] !== '1') continue;
        const px = cursorX + gx;
        const slopeY = Math.round(((px - x0) / (x1 - x0)) * (y1 - y0));
        const py = y0 + 3 + slopeY + gy;
        // Soft outer neon halo
        c.px(px, py - 1, p.signGlow, 85);
        c.px(px, py + 1, p.signGlow, 85);
        c.px(px, py, p.signText, 255);
      }
    }
    cursorX += width + 1;
  }

  return c.upscale(2).toPngBuffer();
}

export function createGlassWall(PixelCanvas, themeId, side) {
  // Logical 28x48 -> upscaled 2x = 56x96 (exact same anchor 0.5, 81/96 as outer walls)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(28, 48);

  const wallH = 31;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = side === 'left' ? 16 : 3;
  const yTopEnd = side === 'left' ? 3 : 16;

  // Translucent glass pane body
  c.fillPolygon(
    [
      [xStart + 1, yTopStart + 2],
      [xEnd - 1, yTopEnd + 2],
      [xEnd - 1, yTopEnd + wallH - 3],
      [xStart + 1, yTopStart + wallH - 3],
    ],
    p.glassTint,
    78,
  );

  // Diagonal glossy reflections on glass
  c.line(xStart + 5, yTopStart + 14, xStart + 11, yTopStart + 5, p.glassHighlight, 130);
  c.line(xStart + 14, yTopStart + 11, xStart + 20, yTopStart + 2, p.glassHighlight, 110);

  // Top frame header beam
  c.fillPolygon(
    [
      [xStart, yTopStart - 1],
      [xEnd, yTopEnd - 1],
      [xEnd, yTopEnd + 2],
      [xStart, yTopStart + 2],
    ],
    p.glassFrame,
  );

  // Bottom kickplate / sill
  c.fillPolygon(
    [
      [xStart, yTopStart + wallH - 3],
      [xEnd, yTopEnd + wallH - 3],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    p.glassFrameDark,
  );

  // Crisp left, center, and right mullions
  const midX = 14;
  const midTopY = Math.round((yTopStart + yTopEnd) / 2);
  c.line(xStart, yTopStart - 1, xStart, yTopStart + wallH, p.glassFrameDark);
  c.line(xEnd, yTopEnd - 1, xEnd, yTopEnd + wallH, p.glassFrameDark);
  c.line(midX, midTopY + 1, midX, midTopY + wallH - 2, p.glassFrame, 210);

  // Subtle top highlight & dark outline
  c.line(xStart, yTopStart - 1, xEnd, yTopEnd - 1, p.glassHighlight, 140);
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, '#0f131c');

  return c.upscale(2).toPngBuffer();
}

export function createLowPartition(PixelCanvas, themeId, side) {
  // Logical 28x32 -> upscaled 2x = 56x64 (base midpoint = 49px -> anchor 0.5, 49/64)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(28, 32);

  const wallH = 15;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = side === 'left' ? 16 : 3;
  const yTopEnd = side === 'left' ? 3 : 16;

  // Main acoustic panel
  c.fillPolygon(
    [
      [xStart, yTopStart],
      [xEnd, yTopEnd],
      [xEnd, yTopEnd + wallH],
      [xStart, yTopStart + wallH],
    ],
    side === 'left' ? p.lowPanelHi : p.lowPanel,
  );

  // Top cap rail
  c.fillPolygon(
    [
      [xStart, yTopStart - 2],
      [xEnd, yTopEnd - 2],
      [xEnd, yTopEnd + 1],
      [xStart, yTopStart + 1],
    ],
    p.lowCap,
  );

  // Subtle accent stripe along mid-panel
  c.line(xStart + 2, yTopStart + 4, xEnd - 2, yTopEnd + 4, p.lowAccent, 175);

  // Dark base kick & outline
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, '#10141e');
  c.line(xStart, yTopStart - 2, xEnd, yTopEnd - 2, '#10141e');
  c.line(xStart, yTopStart - 2, xStart, yTopStart + wallH, '#10141e');
  c.line(xEnd, yTopEnd - 2, xEnd, yTopEnd + wallH, '#10141e');

  return c.upscale(2).toPngBuffer();
}

export function createGlassDoorFrame(PixelCanvas, themeId, frame) {
  // Logical 28x48 -> upscaled 2x = 56x96 (matches glass-wall-left.png on CEO front-right edge)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(28, 48);

  const wallH = 31;
  const xStart = 1;
  const xEnd = 27;
  const yTopStart = 16;
  const yTopEnd = 3;

  // Doorway transom header + side jambs (always visible)
  c.fillPolygon(
    [
      [xStart, yTopStart - 1],
      [xEnd, yTopEnd - 1],
      [xEnd, yTopEnd + 4],
      [xStart, yTopStart + 4],
    ],
    p.glassFrame,
  );
  c.line(xStart, yTopStart - 1, xStart, yTopStart + wallH, p.glassFrameDark);
  c.line(xStart + 1, yTopStart, xStart + 1, yTopStart + wallH, p.glassFrame);
  c.line(xEnd, yTopEnd - 1, xEnd, yTopEnd + wallH, p.glassFrameDark);
  c.line(xEnd - 1, yTopEnd, xEnd - 1, yTopEnd + wallH, p.glassFrame);

  // Subtle threshold strip on floor
  c.line(xStart, yTopStart + wallH, xEnd, yTopEnd + wallH, p.glassFrameDark, 180);

  // Access LED on top-right header (cyan/amber when closed, emerald green when half/open!)
  const ledColor = frame === 'closed' ? p.lowAccent : '#22c55e';
  c.rect(13, 10, 3, 2, ledColor);

  // Sliding glass leaf retracted according to frame
  const leafRatio = frame === 'closed' ? 1.0 : frame === 'half' ? 0.45 : 0.16;
  const leafX0 = xStart + 2;
  const leafX1 = Math.max(leafX0 + 3, Math.round(leafX0 + (xEnd - 2 - leafX0) * leafRatio));

  const slopeY = (x) => yTopStart - Math.round(((x - xStart) / (xEnd - xStart)) * (yTopStart - yTopEnd));
  const ly0 = slopeY(leafX0) + 4;
  const ly1 = slopeY(leafX1) + 4;
  const leafH = wallH - 5;

  // Sliding glass leaf
  c.fillPolygon(
    [
      [leafX0, ly0],
      [leafX1, ly1],
      [leafX1, ly1 + leafH],
      [leafX0, ly0 + leafH],
    ],
    p.glassTint,
    frame === 'closed' ? 105 : 125,
  );

  // Glass leaf border & metallic handle
  c.line(leafX0, ly0, leafX1, ly1, p.glassHighlight, 180);
  c.line(leafX1, ly1, leafX1, ly1 + leafH, p.glassFrameDark);
  c.line(leafX0, ly0 + leafH, leafX1, ly1 + leafH, p.glassFrameDark);

  // Vertical pull handle near trailing edge of door leaf
  const hx = Math.max(leafX0 + 1, leafX1 - 2);
  const hy = slopeY(hx) + 15;
  c.rect(hx, hy, 1, 6, p.glassHighlight);

  // Glowing open-passage floor indicator when open
  if (frame === 'open') {
    c.line(leafX1 + 2, slopeY(leafX1 + 2) + wallH - 1, xEnd - 2, yTopEnd + wallH - 1, '#22c55e', 140);
  }

  return c.upscale(2).toPngBuffer();
}

export function createCeoExecutiveDesk(PixelCanvas, themeId, state) {
  // Logical 54x44 -> upscaled 2x = 108x88 (larger executive desk for CEO suite!)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(54, 44);

  c.ellipse(27, 34, 21, 9, '#080a0f', 120);

  // Executive leather armchair peeking behind desk
  c.rect(22, 6, 10, 8, '#1e222e');
  c.rect(23, 7, 8, 5, '#2d3345');
  c.line(23, 6, 30, 6, p.ceoTrim, 180);

  // Solid executive wooden desk body (full modesty panel + drawers)
  c.isoBox(27, 12, 20, 9, 10, {
    top: p.ceoDeskTop,
    left: p.ceoDeskLeft,
    right: p.ceoDeskRight,
    highlight: p.ceoDeskHi,
    outline: '#12151e',
  });

  // Gold/Neon executive desk nameplate & trim along front-left face
  c.line(10, 24, 25, 31, p.ceoTrim, 210);
  c.rect(16, 26, 4, 2, p.ceoTrim);

  // Executive dark leather desk blotter
  c.fillPolygon(
    [
      [27, 16],
      [38, 21],
      [27, 26],
      [16, 21],
    ],
    '#171a24',
  );

  // Sleek Executive Laptop / Wide Display
  const monX = 16;
  const monY = 4;
  const monW = 22;
  const monH = 11;
  c.rect(monX, monY, monW, monH, '#161a26');
  c.rect(monX + 1, monY + 1, monW - 2, monH - 2, '#0d111a');
  c.line(monX, monY, monX + monW - 1, monY, p.ceoTrim);

  if (state === 'idle') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#1e2536');
    c.line(monX + 4, monY + 5, monX + 16, monY + 5, p.ceoTrim, 160);
  } else if (state === 'working') {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#112238');
    c.line(monX + 4, monY + 3, monX + 12, monY + 3, p.ceoTrim);
    c.line(monX + 4, monY + 5, monX + 17, monY + 5, '#38bdf8');
    c.line(monX + 4, monY + 7, monX + 14, monY + 7, '#34d399');
    c.ellipse(27, 20, 10, 4, p.ceoTrim, 55);
  } else {
    c.rect(monX + 2, monY + 2, monW - 4, monH - 4, '#451018');
    c.rect(monX + 3, monY + 3, monW - 6, 1, '#ef4444');
    c.rect(monX + 10, monY + 4, 2, 4, '#fbbf24');
    c.ellipse(27, 20, 10, 4, '#ef4444', 65);
  }

  // Brass banker lamp on left corner
  c.rect(11, 18, 3, 2, p.ceoTrim);
  c.rect(11, 15, 4, 2, '#22c55e');

  return c.upscale(2).toPngBuffer();
}

export function createWhiteboardKanban(PixelCanvas, themeId) {
  // Logical 32x42 -> upscaled 2x = 64x84
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(32, 42);
  c.ellipse(16, 36, 10, 4, '#080a0f', 100);

  // Stand legs
  c.rect(8, 25, 2, 11, '#334155');
  c.rect(22, 25, 2, 11, '#1e293b');
  c.line(7, 36, 11, 36, '#475569');
  c.line(21, 36, 25, 36, '#475569');

  // Whiteboard frame + white writing surface
  c.rect(4, 6, 24, 19, p.boardFrame);
  c.rect(5, 7, 22, 17, '#e2e8f0');
  c.rect(5, 7, 22, 2, p.boardAccent);

  // 3 Kanban column dividers
  c.line(12, 9, 12, 23, '#94a3b8');
  c.line(19, 9, 19, 23, '#94a3b8');

  // Colorful sticky notes
  c.rect(6, 11, 4, 3, '#fde047');
  c.rect(6, 16, 4, 3, '#f472b6');
  c.rect(13, 11, 4, 3, '#38bdf8');
  c.rect(13, 15, 4, 3, '#fb923c');
  c.rect(20, 11, 4, 3, '#4ade80');
  c.rect(20, 16, 4, 3, '#4ade80');

  c.addOutline('#121620', 170);
  return c.upscale(2).toPngBuffer();
}

export function createWhiteboardWireframe(PixelCanvas, themeId) {
  // Logical 32x42 -> upscaled 2x = 64x84
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(32, 42);
  c.ellipse(16, 36, 10, 4, '#080a0f', 100);

  c.rect(8, 25, 2, 11, '#334155');
  c.rect(22, 25, 2, 11, '#1e293b');

  c.rect(4, 6, 24, 19, p.boardFrame);
  c.rect(5, 7, 22, 17, '#f8fafc');

  // Desktop wireframe box on left + Mobile 390px wireframe on right
  c.rect(7, 9, 11, 10, '#cbd5e1');
  c.rect(8, 10, 9, 2, '#ec4899');
  c.rect(8, 13, 4, 5, '#38bdf8');
  c.rect(13, 13, 4, 2, '#94a3b8');
  c.rect(13, 16, 4, 2, '#a855f7');

  c.rect(20, 10, 5, 9, '#cbd5e1');
  c.rect(21, 11, 3, 2, '#ec4899');
  c.rect(21, 14, 3, 4, '#22c55e');

  // Color swatch dots along bottom tray
  c.rect(7, 21, 2, 2, '#ec4899');
  c.rect(10, 21, 2, 2, '#38bdf8');
  c.rect(13, 21, 2, 2, '#a855f7');
  c.rect(16, 21, 2, 2, '#f59e0b');

  c.addOutline('#121620', 170);
  return c.upscale(2).toPngBuffer();
}

export function createBlueprintBoard(PixelCanvas, themeId) {
  // Logical 32x42 -> upscaled 2x = 64x84
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(32, 42);
  c.ellipse(16, 36, 10, 4, '#080a0f', 100);

  c.rect(14, 25, 4, 10, '#1e293b');
  c.rect(10, 34, 12, 2, '#334155');

  // Dark blueprint architecture display
  c.rect(3, 5, 26, 20, p.boardFrame);
  c.rect(4, 6, 24, 18, '#0f1b2e');

  // Architecture nodes & connector arrows
  c.rect(6, 9, 5, 4, '#38bdf8');
  c.line(11, 11, 14, 11, '#94a3b8');
  c.rect(14, 8, 5, 4, '#818cf8');
  c.rect(14, 15, 5, 4, '#22c55e');
  c.line(19, 10, 22, 13, '#94a3b8');
  c.line(19, 17, 22, 14, '#94a3b8');
  c.rect(22, 11, 4, 5, p.ceoTrim);

  c.addOutline('#0c1018', 170);
  return c.upscale(2).toPngBuffer();
}

export function createWaterCooler(PixelCanvas, themeId) {
  // Logical 24x36 -> upscaled 2x = 48x72
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(24, 36);
  c.ellipse(12, 31, 7, 3, '#080a0f', 110);

  // Dispenser body
  c.isoBox(12, 14, 6, 3, 13, {
    top: '#e2e8f0',
    left: '#cbd5e1',
    right: '#94a3b8',
    highlight: '#f8fafc',
    outline: '#161b26',
  });

  // Taps recess
  c.rect(8, 21, 5, 4, '#334155');
  c.px(9, 22, '#ef4444');
  c.px(11, 22, '#38bdf8');

  // Translucent blue water jug on top
  const jugColor = themeId === 'cyberpunk-lab' ? '#22d3ee' : '#38bdf8';
  c.rect(8, 4, 8, 11, jugColor);
  c.rect(9, 5, 2, 9, '#bae6fd');
  c.rect(14, 5, 1, 9, '#0284c7');
  c.rect(9, 3, 6, 1, p.boardAccent);
  c.addOutline('#121620', 170);
  return c.upscale(2).toPngBuffer();
}

export function createTrophyShelf(PixelCanvas, themeId) {
  // Logical 32x44 -> upscaled 2x = 64x88 (Executive bookcase with golden trophies!)
  const p = THEME_ZONED_PALETTES[themeId];
  const c = new PixelCanvas(32, 44);
  c.ellipse(16, 37, 11, 5, '#080a0f', 115);

  c.isoBox(16, 5, 10, 5, 23, {
    top: p.shelfWood,
    left: p.shelfWood,
    right: p.shelfDark,
    highlight: p.ceoDeskHi,
    outline: '#12151e',
  });

  // Golden Trophy Cup + Star Award on top!
  c.rect(12, 4, 4, 4, '#fbbf24');
  c.px(13, 3, '#fef08a');
  c.rect(13, 8, 2, 2, '#d97706');
  c.rect(18, 6, 3, 3, '#f59e0b');

  // Shelf tiers with neat books
  for (let row = 0; row < 4; row += 1) {
    const by = 14 + row * 4;
    c.line(8, by + 1, 15, by + 4, '#1a110b');
    c.rect(8, by, 2, 2, row % 2 === 0 ? '#f59e0b' : '#38bdf8');
    c.rect(11, by + 1, 2, 2, '#e2e8f0');
    c.rect(13, by + 2, 2, 2, row % 2 === 0 ? '#ef4444' : '#22c55e');
  }

  return c.upscale(2).toPngBuffer();
}
