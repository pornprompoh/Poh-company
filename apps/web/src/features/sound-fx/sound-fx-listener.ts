import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';
import type { ClientEventBus } from '@/core/event-bus';

export const SOUND_FX_STORAGE_KEY = 'poh-company:sound-fx-enabled';

export interface SoundFxAudioHook {
  readonly play: (event: ClientEventType, payload: AgentRealtimeBroadcastPayload) => void;
}

export interface SoundFxListenerOptions {
  readonly audioHook?: SoundFxAudioHook;
}

const NOOP_AUDIO_HOOK: SoundFxAudioHook = {
  play(): void {
    // Future audio sprite / Web Audio API engine plugs in here without touching callers.
  },
};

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
  const hook = options.audioHook ?? NOOP_AUDIO_HOOK;

  return bus.onAny((event, payload) => {
    if (!getSoundFxEnabled()) {
      return;
    }

    try {
      hook.play(event, payload);
    } catch {
      // Audio playback errors must never interrupt UI or Realtime flows.
    }
  });
}
