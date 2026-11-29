import type { Agent } from '@poh-company/shared';

export type OfficeThemeId = 'software-house' | 'cyberpunk-lab' | 'cozy-loft' | (string & {});

export const DEFAULT_OFFICE_THEME_ID: OfficeThemeId = 'software-house';
export const OFFICE_ASSETS_BASE_URL = '/assets/office';
export const OFFICE_THEME_STORAGE_PREFIX = 'poh-company:office-theme:';

export type CharacterPoseKey = 'idle' | 'working' | 'alert' | 'walk';
export type OfficePropKey =
  | 'serverRack'
  | 'plant'
  | 'coffeeStation'
  | 'whiteboardKanban'
  | 'whiteboardWireframe'
  | 'blueprintBoard'
  | 'waterCooler'
  | 'trophyShelf'
  | 'mailbox';
export type OfficeDecorEdge = 'top-left' | 'top-right' | 'back-left' | 'back-right';

export interface OfficeThemeCatalogItem {
  readonly id: OfficeThemeId;
  readonly name: string;
  readonly tagline: string;
  readonly previewSwatches: readonly [string, string, string, string];
}

export const OFFICE_THEMES: readonly OfficeThemeCatalogItem[] = [
  {
    id: 'software-house',
    name: 'Software House',
    tagline: 'Dark tech studio',
    previewSwatches: ['#2e374a', '#a9825c', '#38bdf8', '#22c55e'],
  },
  {
    id: 'cyberpunk-lab',
    name: 'Cyberpunk Lab',
    tagline: 'Neon cyber grid',
    previewSwatches: ['#191229', '#22d3ee', '#e879f9', '#3b1c5a'],
  },
  {
    id: 'cozy-loft',
    name: 'Cozy Loft',
    tagline: 'Warm wood loft',
    previewSwatches: ['#362820', '#b8895a', '#f59e0b', '#15803d'],
  },
] as const;

export interface OfficeAnchor {
  readonly x: number;
  readonly y: number;
}

export interface OfficeDecorPlacement {
  readonly prop: OfficePropKey;
  readonly edge: OfficeDecorEdge;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface OfficeThemePalette {
  readonly background: string;
  readonly slabLeft: string;
  readonly slabRight: string;
  readonly rimBorder: string;
  readonly screenWorkingGlow: string;
  readonly screenAlertGlow: string;
  readonly handoffLine: string;
}

export interface OfficeThemeAssetMap {
  readonly base: {
    readonly floorTile: string;
    readonly floorTileAlt: string;
    readonly floorCeo: string;
    readonly floorCorridor: string;
    readonly wallLeft: string;
    readonly wallRight: string;
    readonly wallSign: string;
  };
  readonly partitions: {
    readonly glassWallLeft: string;
    readonly glassWallRight: string;
    readonly partitionLowLeft: string;
    readonly partitionLowRight: string;
  };
  readonly doors: {
    readonly glassDoorClosed: string;
    readonly glassDoorHalf: string;
    readonly glassDoorOpen: string;
  };
  readonly furniture: {
    readonly deskIdle: string;
    readonly deskWorking: string;
    readonly deskAlert: string;
    readonly deskCeoIdle: string;
    readonly deskCeoWorking: string;
    readonly deskCeoAlert: string;
  };
  readonly props: {
    readonly serverRack: string;
    readonly plant: string;
    readonly coffeeStation: string;
    readonly whiteboardKanban: string;
    readonly whiteboardWireframe: string;
    readonly blueprintBoard: string;
    readonly waterCooler: string;
    readonly trophyShelf: string;
    readonly mailbox: string;
  };
}

export interface OfficeThemeManifest {
  readonly id: OfficeThemeId;
  readonly name: string;
  readonly version: string;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly anchors: {
    readonly floor: OfficeAnchor;
    readonly wallLeft: OfficeAnchor;
    readonly wallRight: OfficeAnchor;
    readonly desk: OfficeAnchor;
    readonly prop: OfficeAnchor;
    readonly character: OfficeAnchor;
  };
  readonly palette: OfficeThemePalette;
  readonly assets: OfficeThemeAssetMap;
  readonly decorPlacements: readonly OfficeDecorPlacement[];
}

export interface FxAssetPaths {
  readonly shadow: string;
  readonly handoffPackage: string;
  readonly bubbleWorking: string;
  readonly bubbleAlert: string;
  readonly bubbleDone: string;
}

export interface CompanyThemeHint {
  readonly domain_type?: string | null;
  readonly slug?: string | null;
  readonly theme_id?: OfficeThemeId | null;
}

const REGISTERED_THEME_IDS: ReadonlySet<string> = new Set<string>(
  OFFICE_THEMES.map((item) => item.id),
);

const REGISTERED_THEME_ALIASES: Readonly<Record<string, OfficeThemeId>> = {
  software_house: 'software-house',
  'software-house': 'software-house',
  cyberpunk_lab: 'cyberpunk-lab',
  'cyberpunk-lab': 'cyberpunk-lab',
  cozy_loft: 'cozy-loft',
  'cozy-loft': 'cozy-loft',
};

export const DEFAULT_SOFTWARE_HOUSE_MANIFEST: OfficeThemeManifest = {
  id: 'software-house',
  name: 'Software House Studio',
  version: '2.0.0',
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
  },
  decorPlacements: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string, fallback: string): string {
  const val = obj[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

function readNumber(obj: Record<string, unknown>, key: string, fallback: number): number {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function readAnchor(raw: unknown, fallback: OfficeAnchor): OfficeAnchor {
  if (!isRecord(raw)) {
    return fallback;
  }
  return {
    x: readNumber(raw, 'x', fallback.x),
    y: readNumber(raw, 'y', fallback.y),
  };
}

function parseDecorPlacements(
  raw: unknown,
  fallback: readonly OfficeDecorPlacement[],
): readonly OfficeDecorPlacement[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const validProps: ReadonlySet<string> = new Set([
    'serverRack',
    'plant',
    'coffeeStation',
    'whiteboardKanban',
    'whiteboardWireframe',
    'blueprintBoard',
    'waterCooler',
    'trophyShelf',
    'mailbox',
  ]);
  const validEdges: ReadonlySet<string> = new Set([
    'top-left',
    'top-right',
    'back-left',
    'back-right',
  ]);
  const parsed: OfficeDecorPlacement[] = [];

  for (const item of raw) {
    if (!isRecord(item)) continue;
    const prop = item.prop;
    const edge = item.edge;
    if (
      typeof prop === 'string' &&
      validProps.has(prop) &&
      typeof edge === 'string' &&
      validEdges.has(edge)
    ) {
      parsed.push({
        prop: prop as OfficePropKey,
        edge: edge as OfficeDecorEdge,
        offsetX: readNumber(item, 'offsetX', 0),
        offsetY: readNumber(item, 'offsetY', 0),
      });
    }
  }

  return parsed.length > 0 ? parsed : fallback;
}

export function isRegisteredOfficeThemeId(themeId: string): themeId is OfficeThemeId {
  return REGISTERED_THEME_IDS.has(themeId);
}

export function getOfficeThemeCatalogItem(themeId: OfficeThemeId): OfficeThemeCatalogItem {
  return (
    OFFICE_THEMES.find((item) => item.id === themeId) ??
    OFFICE_THEMES[0] ?? {
      id: DEFAULT_OFFICE_THEME_ID,
      name: 'Software House',
      tagline: 'Dark tech studio',
      previewSwatches: ['#2e374a', '#a9825c', '#38bdf8', '#22c55e'],
    }
  );
}

export function getStoredCompanyThemeId(companyKey: string | null | undefined): OfficeThemeId | null {
  if (typeof companyKey !== 'string' || companyKey.trim().length === 0) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(`${OFFICE_THEME_STORAGE_PREFIX}${companyKey.trim()}`);
    if (raw !== null && isRegisteredOfficeThemeId(raw)) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function setStoredCompanyThemeId(
  companyKey: string | null | undefined,
  themeId: OfficeThemeId,
): void {
  if (typeof companyKey !== 'string' || companyKey.trim().length === 0) {
    return;
  }
  try {
    window.localStorage.setItem(`${OFFICE_THEME_STORAGE_PREFIX}${companyKey.trim()}`, themeId);
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function resolveCompanyThemeId(company?: CompanyThemeHint | null): OfficeThemeId {
  if (company === undefined || company === null) {
    return DEFAULT_OFFICE_THEME_ID;
  }

  const candidates = [company.theme_id, company.domain_type, company.slug];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const normalized = raw.trim().toLowerCase();
    if (normalized.length === 0) continue;

    const aliased = REGISTERED_THEME_ALIASES[normalized];
    if (aliased !== undefined) {
      return aliased;
    }
    if (REGISTERED_THEME_IDS.has(normalized)) {
      return normalized;
    }
  }

  return DEFAULT_OFFICE_THEME_ID;
}

export function parseThemeManifest(
  raw: unknown,
  fallbackThemeId: OfficeThemeId = DEFAULT_OFFICE_THEME_ID,
): OfficeThemeManifest {
  const base = DEFAULT_SOFTWARE_HOUSE_MANIFEST;
  if (!isRecord(raw)) {
    return { ...base, id: fallbackThemeId };
  }

  const rawAnchors = isRecord(raw.anchors) ? raw.anchors : {};
  const rawPalette = isRecord(raw.palette) ? raw.palette : {};
  const rawAssets = isRecord(raw.assets) ? raw.assets : {};
  const rawBaseAssets = isRecord(rawAssets.base) ? rawAssets.base : {};
  const rawPartitionAssets = isRecord(rawAssets.partitions) ? rawAssets.partitions : {};
  const rawDoorAssets = isRecord(rawAssets.doors) ? rawAssets.doors : {};
  const rawFurnitureAssets = isRecord(rawAssets.furniture) ? rawAssets.furniture : {};
  const rawPropAssets = isRecord(rawAssets.props) ? rawAssets.props : {};

  return {
    id: readString(raw, 'id', fallbackThemeId),
    name: readString(raw, 'name', base.name),
    version: readString(raw, 'version', base.version),
    tileWidth: readNumber(raw, 'tileWidth', base.tileWidth),
    tileHeight: readNumber(raw, 'tileHeight', base.tileHeight),
    anchors: {
      floor: readAnchor(rawAnchors.floor, base.anchors.floor),
      wallLeft: readAnchor(rawAnchors.wallLeft, base.anchors.wallLeft),
      wallRight: readAnchor(rawAnchors.wallRight, base.anchors.wallRight),
      desk: readAnchor(rawAnchors.desk, base.anchors.desk),
      prop: readAnchor(rawAnchors.prop, base.anchors.prop),
      character: readAnchor(rawAnchors.character, base.anchors.character),
    },
    palette: {
      background: readString(rawPalette, 'background', base.palette.background),
      slabLeft: readString(rawPalette, 'slabLeft', base.palette.slabLeft),
      slabRight: readString(rawPalette, 'slabRight', base.palette.slabRight),
      rimBorder: readString(rawPalette, 'rimBorder', base.palette.rimBorder),
      screenWorkingGlow: readString(rawPalette, 'screenWorkingGlow', base.palette.screenWorkingGlow),
      screenAlertGlow: readString(rawPalette, 'screenAlertGlow', base.palette.screenAlertGlow),
      handoffLine: readString(rawPalette, 'handoffLine', base.palette.handoffLine),
    },
    assets: {
      base: {
        floorTile: readString(rawBaseAssets, 'floorTile', base.assets.base.floorTile),
        floorTileAlt: readString(rawBaseAssets, 'floorTileAlt', base.assets.base.floorTileAlt),
        floorCeo: readString(rawBaseAssets, 'floorCeo', base.assets.base.floorCeo),
        floorCorridor: readString(rawBaseAssets, 'floorCorridor', base.assets.base.floorCorridor),
        wallLeft: readString(rawBaseAssets, 'wallLeft', base.assets.base.wallLeft),
        wallRight: readString(rawBaseAssets, 'wallRight', base.assets.base.wallRight),
        wallSign: readString(rawBaseAssets, 'wallSign', base.assets.base.wallSign),
      },
      partitions: {
        glassWallLeft: readString(
          rawPartitionAssets,
          'glassWallLeft',
          base.assets.partitions.glassWallLeft,
        ),
        glassWallRight: readString(
          rawPartitionAssets,
          'glassWallRight',
          base.assets.partitions.glassWallRight,
        ),
        partitionLowLeft: readString(
          rawPartitionAssets,
          'partitionLowLeft',
          base.assets.partitions.partitionLowLeft,
        ),
        partitionLowRight: readString(
          rawPartitionAssets,
          'partitionLowRight',
          base.assets.partitions.partitionLowRight,
        ),
      },
      doors: {
        glassDoorClosed: readString(
          rawDoorAssets,
          'glassDoorClosed',
          base.assets.doors.glassDoorClosed,
        ),
        glassDoorHalf: readString(rawDoorAssets, 'glassDoorHalf', base.assets.doors.glassDoorHalf),
        glassDoorOpen: readString(rawDoorAssets, 'glassDoorOpen', base.assets.doors.glassDoorOpen),
      },
      furniture: {
        deskIdle: readString(rawFurnitureAssets, 'deskIdle', base.assets.furniture.deskIdle),
        deskWorking: readString(
          rawFurnitureAssets,
          'deskWorking',
          base.assets.furniture.deskWorking,
        ),
        deskAlert: readString(rawFurnitureAssets, 'deskAlert', base.assets.furniture.deskAlert),
        deskCeoIdle: readString(
          rawFurnitureAssets,
          'deskCeoIdle',
          base.assets.furniture.deskCeoIdle,
        ),
        deskCeoWorking: readString(
          rawFurnitureAssets,
          'deskCeoWorking',
          base.assets.furniture.deskCeoWorking,
        ),
        deskCeoAlert: readString(
          rawFurnitureAssets,
          'deskCeoAlert',
          base.assets.furniture.deskCeoAlert,
        ),
      },
      props: {
        serverRack: readString(rawPropAssets, 'serverRack', base.assets.props.serverRack),
        plant: readString(rawPropAssets, 'plant', base.assets.props.plant),
        coffeeStation: readString(rawPropAssets, 'coffeeStation', base.assets.props.coffeeStation),
        whiteboardKanban: readString(
          rawPropAssets,
          'whiteboardKanban',
          base.assets.props.whiteboardKanban,
        ),
        whiteboardWireframe: readString(
          rawPropAssets,
          'whiteboardWireframe',
          base.assets.props.whiteboardWireframe,
        ),
        blueprintBoard: readString(
          rawPropAssets,
          'blueprintBoard',
          base.assets.props.blueprintBoard,
        ),
        waterCooler: readString(rawPropAssets, 'waterCooler', base.assets.props.waterCooler),
        trophyShelf: readString(rawPropAssets, 'trophyShelf', base.assets.props.trophyShelf),
        mailbox: readString(rawPropAssets, 'mailbox', base.assets.props.mailbox),
      },
    },
    decorPlacements: parseDecorPlacements(raw.decorPlacements, base.decorPlacements),
  };
}

export function getThemeManifestUrl(themeId: OfficeThemeId): string {
  return `${OFFICE_ASSETS_BASE_URL}/themes/${encodeURIComponent(themeId)}/theme.manifest.json`;
}

export function getThemeAssetUrl(themeId: OfficeThemeId, relativeAssetPath: string): string {
  const clean = relativeAssetPath.replace(/^\/+/, '');
  return `${OFFICE_ASSETS_BASE_URL}/themes/${encodeURIComponent(themeId)}/${clean}`;
}

export function getFxAssetPaths(): FxAssetPaths {
  return {
    shadow: `${OFFICE_ASSETS_BASE_URL}/fx/shadow.png`,
    handoffPackage: `${OFFICE_ASSETS_BASE_URL}/fx/handoff-package.png`,
    bubbleWorking: `${OFFICE_ASSETS_BASE_URL}/fx/bubble-working.png`,
    bubbleAlert: `${OFFICE_ASSETS_BASE_URL}/fx/bubble-alert.png`,
    bubbleDone: `${OFFICE_ASSETS_BASE_URL}/fx/bubble-done.png`,
  };
}

function sanitizeCharacterFolder(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveCharacterCandidateKeys(
  agent: Pick<Agent, 'role_key' | 'sprite_config'>,
): readonly string[] {
  const ordered: string[] = [];
  const pushUnique = (value: string | null): void => {
    if (value !== null && !ordered.includes(value)) {
      ordered.push(value);
    }
  };

  const sheetKey = agent.sprite_config.spriteSheetKey;
  if (typeof sheetKey === 'string' && sheetKey.trim().length > 0) {
    const sanitized = sanitizeCharacterFolder(sheetKey);
    if (sanitized !== null) {
      if (sanitized.startsWith('agent_') && sanitized.length > 6) {
        pushUnique(sanitized.slice(6));
      }
      pushUnique(sanitized);
    }
  }

  pushUnique(sanitizeCharacterFolder(agent.role_key));
  pushUnique('default');
  return ordered;
}

export function getCharacterAssetPaths(
  characterKey: string,
): Readonly<Record<CharacterPoseKey, string>> {
  const safeKey = encodeURIComponent(characterKey);
  return {
    idle: `${OFFICE_ASSETS_BASE_URL}/characters/${safeKey}/idle.png`,
    working: `${OFFICE_ASSETS_BASE_URL}/characters/${safeKey}/working.png`,
    alert: `${OFFICE_ASSETS_BASE_URL}/characters/${safeKey}/alert.png`,
    walk: `${OFFICE_ASSETS_BASE_URL}/characters/${safeKey}/walk.png`,
  };
}

export function parseCssHexToNumber(hex: string, fallback: number): number {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return Number.parseInt(cleaned, 16);
  }
  return fallback;
}
