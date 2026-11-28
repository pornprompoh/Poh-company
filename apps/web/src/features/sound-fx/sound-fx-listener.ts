import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';
import type { ClientEventBus } from '@/core/event-bus';
import {
  soundFxController,
  type SoundFxEngine,
} from '@/features/sound-fx/sound-fx-engine';
import { getSoundFxEnabled } from '@/features/sound-fx/sound-preferences';

export interface SoundFxAudioHook {
  readonly play: (event: ClientEventType, payload: AgentRealtimeBroadcastPayload) => void;
}

export interface SoundFxListenerOptions {
  readonly engine?: SoundFxEngine;
  readonly audioHook?: SoundFxAudioHook;
}

export function attachSoundFxListener(
  bus: ClientEventBus,
  options: SoundFxListenerOptions = {},
): () => void {
  const engine = options.engine ?? soundFxController;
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
