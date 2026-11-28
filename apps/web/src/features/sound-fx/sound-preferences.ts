import { useSyncExternalStore } from 'react';

export const SOUND_PREFS_STORAGE_KEY = 'poh-company:sound-prefs';
export const SOUND_FX_STORAGE_KEY = 'poh-company:sound-fx-enabled';

export interface SoundPreferences {
  readonly enabled: boolean;
  readonly introEnabled: boolean;
  readonly volume: number;
}

const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  enabled: true,
  introEnabled: true,
  volume: 0.65,
};

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SOUND_PREFERENCES.volume;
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
              ? clampVolume(rec.volume)
              : DEFAULT_SOUND_PREFERENCES.volume,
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
    volume: patch.volume !== undefined ? clampVolume(patch.volume) : currentPreferences.volume,
  };

  if (
    next.enabled === currentPreferences.enabled &&
    next.introEnabled === currentPreferences.introEnabled &&
    next.volume === currentPreferences.volume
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
