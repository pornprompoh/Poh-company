import type { OfficeThemeId } from '@/features/office-canvas/office-theme-registry';
import {
  SOUND_CUE_CATALOG,
  getAudioAssetUrl,
  resolveAudioThemeId,
  type SoundCueKey,
} from '@/features/sound-fx/audio-theme-registry';

const bufferCache = new Map<string, AudioBuffer | null>();
const inflightDecodes = new Map<string, Promise<AudioBuffer | null>>();

/**
 * Fetches and decodes a single WAV file into a Web Audio AudioBuffer.
 * Cached by full URL (theme-isolated) and returns null safely if missing or corrupt.
 */
export async function loadAudioBuffer(
  audioCtx: AudioContext,
  themeId: OfficeThemeId,
  cueKey: SoundCueKey,
): Promise<AudioBuffer | null> {
  const url = getAudioAssetUrl(themeId, cueKey);
  if (bufferCache.has(url)) {
    return bufferCache.get(url) ?? null;
  }

  const inflight = inflightDecodes.get(url);
  if (inflight !== undefined) {
    return inflight;
  }

  const task = (async (): Promise<AudioBuffer | null> => {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        bufferCache.set(url, null);
        return null;
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('text/html')) {
        bufferCache.set(url, null);
        return null;
      }
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength < 44) {
        bufferCache.set(url, null);
        return null;
      }
      const decoded = await audioCtx.decodeAudioData(arrayBuffer);
      bufferCache.set(url, decoded);
      return decoded;
    } catch {
      bufferCache.set(url, null);
      return null;
    } finally {
      inflightDecodes.delete(url);
    }
  })();

  inflightDecodes.set(url, task);
  return task;
}

export async function preloadThemeAudio(
  audioCtx: AudioContext,
  themeId: OfficeThemeId,
): Promise<void> {
  const resolved = resolveAudioThemeId(themeId);
  await Promise.allSettled(
    SOUND_CUE_CATALOG.map((cue) => loadAudioBuffer(audioCtx, resolved, cue.key)),
  );
}
