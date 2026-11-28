import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';
import type { ClientEventBus } from '@/core/event-bus';
import {
  defaultSoundFxEngine,
  type SoundFxEngine,
} from '@/features/sound-fx/sound-fx-engine';

export const SOUND_FX_STORAGE_KEY = 'poh-company:sound-fx-enabled';

export interface SoundFxAudioHook {
  readonly play: (event: ClientEventType, payload: AgentRealtimeBroadcastPayload) => void;
}

export interface SoundFxListenerOptions {
  readonly engine?: SoundFxEngine;
  readonly audioHook?: SoundFxAudioHook;
}

export function getSoundFxEnabled(): boolean {
  try {
    return window.localStorage.getItem(SOUND_FX_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSoundFxEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_FX_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function attachSoundFxListener(
  bus: ClientEventBus,
  options: SoundFxListenerOptions = {},
): () => void {
  const engine = options.engine ?? defaultSoundFxEngine;
  const customHook = options.audioHook;

  return bus.onAny((event, payload) => {
    if (!getSoundFxEnabled()) {
      return;
    }

    try {
      if (customHook !== undefined) {
        customHook.play(event, payload);
      } else {
        engine.playEvent(event, payload);
      }
    } catch {
      // Audio playback errors must never interrupt UI or Realtime flows.
    }
  });
}
