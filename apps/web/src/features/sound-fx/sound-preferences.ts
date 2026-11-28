import { useSyncExternalStore } from 'react';
import {
  DEFAULT_BGM_TRACK_ID,
  resolveBgmTrackId,
  type BgmTrackId,
} from '@/features/sound-fx/bgm-registry';

export const SOUND_PREFS_STORAGE_KEY = 'poh-company:sound-prefs';
export const SOUND_FX_STORAGE_KEY = 'poh-company:sound-fx-enabled';

export interface SoundPreferences {
  readonly enabled: boolean;
  readonly introEnabled: boolean;
  readonly volume: number;
  readonly bgmEnabled: boolean;
  readonly bgmVolume: number;
  readonly bgmTrackId: BgmTrackId;
}

const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  enabled: true,
  introEnabled: true,
  volume: 0.65,
  bgmEnabled: true,
  bgmVolume: 0.35,
  bgmTrackId: DEFAULT_BGM_TRACK_ID,
};

function clampVolume(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

function readStoredPreferences(): SoundPreferences {
  if (typeof window === 'undefined') {
    return DEFAULT_SOUND_PREFERENCES;
  }

  try {
    const raw = window.localStorage.getItem(SOUND_PREFS_STORAGE_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        const rec = parsed as Record<string, unknown>;
        return {
          enabled:
            typeof rec.enabled === 'boolean' ? rec.enabled : DEFAULT_SOUND_PREFERENCES.enabled,
          introEnabled:
            typeof rec.introEnabled === 'boolean'
              ? rec.introEnabled
              : DEFAULT_SOUND_PREFERENCES.introEnabled,
          volume:
            typeof rec.volume === 'number'
              ? clampVolume(rec.volume, DEFAULT_SOUND_PREFERENCES.volume)
              : DEFAULT_SOUND_PREFERENCES.volume,
          bgmEnabled:
            typeof rec.bgmEnabled === 'boolean'
              ? rec.bgmEnabled
              : DEFAULT_SOUND_PREFERENCES.bgmEnabled,
          bgmVolume:
            typeof rec.bgmVolume === 'number'
              ? clampVolume(rec.bgmVolume, DEFAULT_SOUND_PREFERENCES.bgmVolume)
              : DEFAULT_SOUND_PREFERENCES.bgmVolume,
          bgmTrackId:
            typeof rec.bgmTrackId === 'string'
              ? resolveBgmTrackId(rec.bgmTrackId)
              : DEFAULT_SOUND_PREFERENCES.bgmTrackId,
        };
      }
    }
  } catch {
    // Fall back safely on corrupt JSON or restricted storage.
  }

  return DEFAULT_SOUND_PREFERENCES;
}

let currentPreferences: SoundPreferences = readStoredPreferences();
const listeners = new Set<() => void>();

function persistPreferences(prefs: SoundPreferences): void {
  try {
    window.localStorage.setItem(SOUND_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    window.localStorage.setItem(SOUND_FX_STORAGE_KEY, prefs.enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getSoundPreferences(): SoundPreferences {
  return currentPreferences;
}

export function updateSoundPreferences(patch: Partial<SoundPreferences>): SoundPreferences {
  const next: SoundPreferences = {
    enabled: patch.enabled ?? currentPreferences.enabled,
    introEnabled: patch.introEnabled ?? currentPreferences.introEnabled,
    volume:
      patch.volume !== undefined
        ? clampVolume(patch.volume, currentPreferences.volume)
        : currentPreferences.volume,
    bgmEnabled: patch.bgmEnabled ?? currentPreferences.bgmEnabled,
    bgmVolume:
      patch.bgmVolume !== undefined
        ? clampVolume(patch.bgmVolume, currentPreferences.bgmVolume)
        : currentPreferences.bgmVolume,
    bgmTrackId:
      patch.bgmTrackId !== undefined
        ? resolveBgmTrackId(patch.bgmTrackId)
        : currentPreferences.bgmTrackId,
  };

  if (
    next.enabled === currentPreferences.enabled &&
    next.introEnabled === currentPreferences.introEnabled &&
    next.volume === currentPreferences.volume &&
    next.bgmEnabled === currentPreferences.bgmEnabled &&
    next.bgmVolume === currentPreferences.bgmVolume &&
    next.bgmTrackId === currentPreferences.bgmTrackId
  ) {
    return currentPreferences;
  }

  currentPreferences = next;
  persistPreferences(next);
  emitChange();
  return next;
}

export function toggleSoundEnabled(): boolean {
  const next = updateSoundPreferences({ enabled: !currentPreferences.enabled });
  return next.enabled;
}

export function subscribeSoundPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSoundPreferences(): SoundPreferences {
  return useSyncExternalStore(
    subscribeSoundPreferences,
    getSoundPreferences,
    () => DEFAULT_SOUND_PREFERENCES,
  );
}

// Backwards-compatible helpers for existing imports
export function getSoundFxEnabled(): boolean {
  return currentPreferences.enabled;
}

export function setSoundFxEnabled(enabled: boolean): void {
  updateSoundPreferences({ enabled });
}
