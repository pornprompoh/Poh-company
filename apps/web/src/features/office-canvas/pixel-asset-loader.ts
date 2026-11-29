import type { Agent } from '@poh-company/shared';
import { Assets, Texture } from 'pixi.js';
import {
  DEFAULT_SOFTWARE_HOUSE_MANIFEST,
  OFFICE_ASSETS_BASE_URL,
  getCharacterAssetPaths,
  getFxAssetPaths,
  getThemeAssetUrl,
  getThemeManifestUrl,
  parseThemeManifest,
  resolveCharacterCandidateKeys,
  type OfficeThemeId,
  type OfficeThemeManifest,
} from '@/features/office-canvas/office-theme-registry';

export const VISITOR_SKIN_KEYS = [
  'guest-cyan',
  'guest-amber',
  'guest-rose',
  'guest-mint',
] as const;

export type VisitorSkinKey = (typeof VISITOR_SKIN_KEYS)[number];

export const VISITOR_SKIN_ACCENTS: Readonly<Record<VisitorSkinKey, string>> = {
  'guest-cyan': '#38bdf8',
  'guest-amber': '#f59e0b',
  'guest-rose': '#f43f5e',
  'guest-mint': '#10b981',
};

export interface LoadedVisitorTextures {
  readonly skinKey: VisitorSkinKey;
  readonly idle: Texture | null;
  readonly walk: Texture | null;
}

export function pickRandomVisitorSkin(): VisitorSkinKey {
  const idx = Math.floor(Math.random() * VISITOR_SKIN_KEYS.length);
  return VISITOR_SKIN_KEYS[idx] ?? 'guest-cyan';
}

export function pickDeterministicVisitorSkin(seed: string): VisitorSkinKey {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % VISITOR_SKIN_KEYS.length;
  return VISITOR_SKIN_KEYS[idx] ?? 'guest-cyan';
}

export function isVisitorSkinKey(value: string | null | undefined): value is VisitorSkinKey {
  if (typeof value !== 'string') {
    return false;
  }
  return (VISITOR_SKIN_KEYS as readonly string[]).includes(value);
}

export function getVisitorAssetPaths(skinKey: VisitorSkinKey): {
  readonly idle: string;
  readonly walk: string;
} {
  const safeKey = encodeURIComponent(skinKey);
  return {
    idle: `${OFFICE_ASSETS_BASE_URL}/visitors/${safeKey}/idle.png`,
    walk: `${OFFICE_ASSETS_BASE_URL}/visitors/${safeKey}/walk.png`,
  };
}

const visitorTextureCache = new Map<VisitorSkinKey, LoadedVisitorTextures>();

export function getCachedVisitorTextures(
  skinKey: VisitorSkinKey,
): LoadedVisitorTextures | null {
  const cached = visitorTextureCache.get(skinKey);
  if (cached !== undefined && cached.idle !== null) {
    enforceNearestScaleMode(cached.idle);
    if (cached.walk !== null) {
      enforceNearestScaleMode(cached.walk);
    }
    return cached;
  }
  return null;
}

export async function loadVisitorSkinTextures(
  skinKey: VisitorSkinKey,
): Promise<LoadedVisitorTextures> {
  const cached = getCachedVisitorTextures(skinKey);
  if (cached !== null) {
    return cached;
  }

  const paths = getVisitorAssetPaths(skinKey);
  const [idle, walk] = await Promise.all([
    loadPixelTexture(paths.idle),
    loadPixelTexture(paths.walk),
  ]);
  const bundle: LoadedVisitorTextures = {
    skinKey,
    idle,
    walk: walk ?? idle,
  };
  if (bundle.idle !== null) {
    visitorTextureCache.set(skinKey, bundle);
  }
  return bundle;
}

export const loadVisitorTextures = loadVisitorSkinTextures;

export async function preloadAllVisitorSkins(): Promise<
  ReadonlyMap<VisitorSkinKey, LoadedVisitorTextures>
> {
  const results = await Promise.all(
    VISITOR_SKIN_KEYS.map(async (skinKey) => ({
      skinKey,
      textures: await loadVisitorSkinTextures(skinKey),
    })),
  );
  const map = new Map<VisitorSkinKey, LoadedVisitorTextures>();
  for (const entry of results) {
    map.set(entry.skinKey, entry.textures);
  }
  return map;
}

export interface LoadedThemeAssets {
  readonly manifest: OfficeThemeManifest;
  readonly base: {
    readonly floorTile: Texture | null;
    readonly floorTileAlt: Texture | null;
    readonly floorCeo: Texture | null;
    readonly floorCorridor: Texture | null;
    readonly wallLeft: Texture | null;
    readonly wallRight: Texture | null;
    readonly wallSign: Texture | null;
  };
  readonly partitions: {
    readonly glassWallLeft: Texture | null;
    readonly glassWallRight: Texture | null;
    readonly partitionLowLeft: Texture | null;
    readonly partitionLowRight: Texture | null;
  };
  readonly doors: {
    readonly glassDoorClosed: Texture | null;
    readonly glassDoorHalf: Texture | null;
    readonly glassDoorOpen: Texture | null;
  };
  readonly furniture: {
    readonly deskIdle: Texture | null;
    readonly deskWorking: Texture | null;
    readonly deskAlert: Texture | null;
    readonly deskCeoIdle: Texture | null;
    readonly deskCeoWorking: Texture | null;
    readonly deskCeoAlert: Texture | null;
  };
  readonly props: {
    readonly serverRack: Texture | null;
    readonly plant: Texture | null;
    readonly coffeeStation: Texture | null;
    readonly whiteboardKanban: Texture | null;
    readonly whiteboardWireframe: Texture | null;
    readonly blueprintBoard: Texture | null;
    readonly waterCooler: Texture | null;
    readonly trophyShelf: Texture | null;
    readonly mailbox: Texture | null;
  };
}

export interface LoadedFxAssets {
  readonly shadow: Texture | null;
  readonly handoffPackage: Texture | null;
  readonly bubbleWorking: Texture | null;
  readonly bubbleAlert: Texture | null;
  readonly bubbleDone: Texture | null;
}

export interface LoadedCharacterTextures {
  readonly resolvedKey: string;
  readonly idle: Texture | null;
  readonly working: Texture | null;
  readonly alert: Texture | null;
  readonly walk: Texture | null;
}

export interface LoadedOfficeAssetBundle {
  readonly themeId: OfficeThemeId;
  readonly theme: LoadedThemeAssets;
  readonly fx: LoadedFxAssets;
  readonly charactersByAgentId: ReadonlyMap<string, LoadedCharacterTextures>;
}

const textureCache = new Map<string, Texture>();
const inflightLoads = new Map<string, Promise<Texture | null>>();
const manifestCache = new Map<OfficeThemeId, OfficeThemeManifest>();
const themeBundleCache = new Map<OfficeThemeId, LoadedThemeAssets>();

function enforceNearestScaleMode(texture: Texture): Texture {
  texture.source.scaleMode = 'nearest';
  return texture;
}

function loadImageElementTexture(url: string): Promise<Texture | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise<Texture | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const tex = Texture.from(img);
        if (tex.width > 0 && tex.height > 0) {
          enforceNearestScaleMode(tex);
          resolve(tex);
          return;
        }
      } catch {
        // Ignore image decode errors
      }
      resolve(null);
    };
    img.onerror = () => {
      resolve(null);
    };
    img.src = url;
  });
}

export async function loadPixelTexture(url: string): Promise<Texture | null> {
  const cached = textureCache.get(url);
  if (cached !== undefined) {
    enforceNearestScaleMode(cached);
    return cached;
  }

  const inflight = inflightLoads.get(url);
  if (inflight !== undefined) {
    return inflight;
  }

  const task = (async (): Promise<Texture | null> => {
    try {
      const loaded = await Assets.load<Texture>({
        src: url,
        data: { scaleMode: 'nearest' },
      });
      if (loaded instanceof Texture && loaded.width > 0 && loaded.height > 0) {
        enforceNearestScaleMode(loaded);
        textureCache.set(url, loaded);
        return loaded;
      }
    } catch {
      // Fall through to resilient HTMLImageElement loader below
    }

    const fallbackTex = await loadImageElementTexture(url);
    if (fallbackTex !== null) {
      textureCache.set(url, fallbackTex);
      return fallbackTex;
    }

    // Never poison textureCache with null so transient load glitches recover automatically
    return null;
  })().finally(() => {
    inflightLoads.delete(url);
  });

  inflightLoads.set(url, task);
  return task;
}

export async function loadThemeManifest(themeId: OfficeThemeId): Promise<OfficeThemeManifest> {
  const cached = manifestCache.get(themeId);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const response = await fetch(getThemeManifestUrl(themeId));
    if (!response.ok) {
      const fallback = { ...DEFAULT_SOFTWARE_HOUSE_MANIFEST, id: themeId };
      manifestCache.set(themeId, fallback);
      return fallback;
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('json')) {
      const fallback = { ...DEFAULT_SOFTWARE_HOUSE_MANIFEST, id: themeId };
      manifestCache.set(themeId, fallback);
      return fallback;
    }
    const json: unknown = await response.json();
    const parsed = parseThemeManifest(json, themeId);
    manifestCache.set(themeId, parsed);
    return parsed;
  } catch {
    const fallback = { ...DEFAULT_SOFTWARE_HOUSE_MANIFEST, id: themeId };
    manifestCache.set(themeId, fallback);
    return fallback;
  }
}

export async function loadThemeAssetsOnly(themeId: OfficeThemeId): Promise<LoadedThemeAssets> {
  const cached = themeBundleCache.get(themeId);
  if (cached !== undefined) {
    return cached;
  }

  const manifest = await loadThemeManifest(themeId);
  const a = manifest.assets;

  const [
    floorTile,
    floorTileAlt,
    floorCeo,
    floorCorridor,
    wallLeft,
    wallRight,
    wallSign,
    glassWallLeft,
    glassWallRight,
    partitionLowLeft,
    partitionLowRight,
    glassDoorClosed,
    glassDoorHalf,
    glassDoorOpen,
    deskIdle,
    deskWorking,
    deskAlert,
    deskCeoIdle,
    deskCeoWorking,
    deskCeoAlert,
    serverRack,
    plant,
    coffeeStation,
    whiteboardKanban,
    whiteboardWireframe,
    blueprintBoard,
    waterCooler,
    trophyShelf,
    mailbox,
  ] = await Promise.all([
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.floorTile)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.floorTileAlt)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.floorCeo)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.floorCorridor)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.wallLeft)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.wallRight)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.base.wallSign)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.partitions.glassWallLeft)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.partitions.glassWallRight)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.partitions.partitionLowLeft)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.partitions.partitionLowRight)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.doors.glassDoorClosed)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.doors.glassDoorHalf)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.doors.glassDoorOpen)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskIdle)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskWorking)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskAlert)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskCeoIdle)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskCeoWorking)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.furniture.deskCeoAlert)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.serverRack)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.plant)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.coffeeStation)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.whiteboardKanban)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.whiteboardWireframe)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.blueprintBoard)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.waterCooler)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.trophyShelf)),
    loadPixelTexture(getThemeAssetUrl(themeId, a.props.mailbox)),
  ]);

  const loaded: LoadedThemeAssets = {
    manifest,
    base: {
      floorTile,
      floorTileAlt,
      floorCeo,
      floorCorridor,
      wallLeft,
      wallRight,
      wallSign,
    },
    partitions: {
      glassWallLeft,
      glassWallRight,
      partitionLowLeft,
      partitionLowRight,
    },
    doors: {
      glassDoorClosed,
      glassDoorHalf,
      glassDoorOpen,
    },
    furniture: {
      deskIdle,
      deskWorking,
      deskAlert,
      deskCeoIdle,
      deskCeoWorking,
      deskCeoAlert,
    },
    props: {
      serverRack,
      plant,
      coffeeStation,
      whiteboardKanban,
      whiteboardWireframe,
      blueprintBoard,
      waterCooler,
      trophyShelf,
      mailbox,
    },
  };

  themeBundleCache.set(themeId, loaded);
  return loaded;
}

async function loadFxAssets(): Promise<LoadedFxAssets> {
  const paths = getFxAssetPaths();
  const [shadow, handoffPackage, bubbleWorking, bubbleAlert, bubbleDone] = await Promise.all([
    loadPixelTexture(paths.shadow),
    loadPixelTexture(paths.handoffPackage),
    loadPixelTexture(paths.bubbleWorking),
    loadPixelTexture(paths.bubbleAlert),
    loadPixelTexture(paths.bubbleDone),
  ]);

  return { shadow, handoffPackage, bubbleWorking, bubbleAlert, bubbleDone };
}

async function loadCharacterFolder(characterKey: string): Promise<LoadedCharacterTextures> {
  const paths = getCharacterAssetPaths(characterKey);
  const [idle, working, alert, walk] = await Promise.all([
    loadPixelTexture(paths.idle),
    loadPixelTexture(paths.working),
    loadPixelTexture(paths.alert),
    loadPixelTexture(paths.walk),
  ]);

  return { resolvedKey: characterKey, idle, working, alert, walk };
}

async function loadCharacterForAgent(
  agent: Pick<Agent, 'role_key' | 'sprite_config'>,
  defaultTexturesPromise: Promise<LoadedCharacterTextures>,
): Promise<LoadedCharacterTextures> {
  const candidates = resolveCharacterCandidateKeys(agent);

  for (const key of candidates) {
    if (key === 'default') {
      return defaultTexturesPromise;
    }

    const paths = getCharacterAssetPaths(key);
    const idle = await loadPixelTexture(paths.idle);
    if (idle === null) {
      continue;
    }

    const [working, alert, walk, fallbackSet] = await Promise.all([
      loadPixelTexture(paths.working),
      loadPixelTexture(paths.alert),
      loadPixelTexture(paths.walk),
      defaultTexturesPromise,
    ]);

    return {
      resolvedKey: key,
      idle,
      working: working ?? idle ?? fallbackSet.working,
      alert: alert ?? idle ?? fallbackSet.alert,
      walk: walk ?? idle ?? fallbackSet.walk,
    };
  }

  return defaultTexturesPromise;
}

export async function loadOfficeAssetBundle(
  themeId: OfficeThemeId,
  agents: readonly Agent[],
): Promise<LoadedOfficeAssetBundle> {
  const defaultTexturesPromise = loadCharacterFolder('default');

  const [theme, fx, characterResults] = await Promise.all([
    loadThemeAssetsOnly(themeId),
    loadFxAssets(),
    Promise.allSettled(
      agents.map(async (agent) => ({
        agentId: agent.id,
        textures: await loadCharacterForAgent(agent, defaultTexturesPromise),
      })),
    ),
  ]);

  const defaultSet = await defaultTexturesPromise;
  const charactersByAgentId = new Map<string, LoadedCharacterTextures>();

  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i];
    const settled = characterResults[i];
    if (agent === undefined) continue;
    if (settled !== undefined && settled.status === 'fulfilled') {
      charactersByAgentId.set(settled.value.agentId, settled.value.textures);
    } else {
      charactersByAgentId.set(agent.id, defaultSet);
    }
  }

  return {
    themeId,
    theme,
    fx,
    charactersByAgentId,
  };
}
