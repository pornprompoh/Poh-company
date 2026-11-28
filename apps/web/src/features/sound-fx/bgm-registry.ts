export const BGM_ASSETS_BASE_URL = '/assets/audio/bgm';

export type BgmTrackId = 'studio-focus' | 'neon-nightshift' | 'warm-coffee-loft';

export const DEFAULT_BGM_TRACK_ID: BgmTrackId = 'studio-focus';

export interface BgmTrackMeta {
  readonly id: BgmTrackId;
  readonly title: string;
  readonly mood: string;
  readonly bpm: number;
  readonly bars: number;
  readonly durationSec: number;
  readonly file: string;
  readonly accentHex: string;
}

const BGM_TRACK_BY_ID: Readonly<Record<BgmTrackId, BgmTrackMeta>> = {
  'studio-focus': {
    id: 'studio-focus',
    title: 'Studio Focus',
    mood: 'Chill 16-bit Tech Lo-Fi',
    bpm: 96,
    bars: 8,
    durationSec: 20.0,
    file: 'studio-focus.wav',
    accentHex: '#34d399',
  },
  'neon-nightshift': {
    id: 'neon-nightshift',
    title: 'Neon Nightshift',
    mood: 'Smooth Synthwave Night',
    bpm: 100,
    bars: 8,
    durationSec: 19.2,
    file: 'neon-nightshift.wav',
    accentHex: '#22d3ee',
  },
  'warm-coffee-loft': {
    id: 'warm-coffee-loft',
    title: 'Warm Coffee Loft',
    mood: 'Cozy Warm Lo-Fi',
    bpm: 84,
    bars: 8,
    durationSec: 22.86,
    file: 'warm-coffee-loft.wav',
    accentHex: '#fbbf24',
  },
};

export const BGM_TRACK_CATALOG: readonly BgmTrackMeta[] = [
  BGM_TRACK_BY_ID['studio-focus'],
  BGM_TRACK_BY_ID['neon-nightshift'],
  BGM_TRACK_BY_ID['warm-coffee-loft'],
] as const;

const REGISTERED_BGM_TRACK_IDS = new Set<string>(BGM_TRACK_CATALOG.map((track) => track.id));

export function isRegisteredBgmTrackId(value: unknown): value is BgmTrackId {
  return typeof value === 'string' && REGISTERED_BGM_TRACK_IDS.has(value);
}

export function resolveBgmTrackId(trackId?: string | null): BgmTrackId {
  if (isRegisteredBgmTrackId(trackId)) {
    return trackId;
  }
  return DEFAULT_BGM_TRACK_ID;
}

export function getBgmTrackMeta(trackId: BgmTrackId): BgmTrackMeta {
  return BGM_TRACK_BY_ID[resolveBgmTrackId(trackId)];
}

export function getBgmAssetUrl(trackId: BgmTrackId): string {
  const meta = getBgmTrackMeta(resolveBgmTrackId(trackId));
  return `${BGM_ASSETS_BASE_URL}/${encodeURIComponent(meta.file)}`;
}

export function getBgmManifestUrl(): string {
  return `${BGM_ASSETS_BASE_URL}/bgm.manifest.json`;
}
