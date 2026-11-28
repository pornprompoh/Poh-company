import { useEffect, useRef } from 'react';
import { bgmPlayer } from '@/features/sound-fx/bgm-player';
import {
  getSoundPreferences,
  useSoundPreferences,
} from '@/features/sound-fx/sound-preferences';

function isMuteButtonTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-sound-toggle="true"]') !== null;
}

/**
 * App-level hook that keeps background music seamlessly looping across all routes.
 * Syncs with Master Sound (`enabled`), `bgmEnabled`, `bgmVolume`, and `bgmTrackId`,
 * and unlocks Web Audio cleanly on the first user gesture when Autoplay is initially blocked.
 */
export function useBackgroundMusic(): void {
  const { enabled, bgmEnabled, bgmVolume, bgmTrackId } = useSoundPreferences();
  const unlockCleanupRef = useRef<(() => void) | null>(null);

  // Sync volume smoothly without restarting the active loop
  useEffect(() => {
    bgmPlayer.setVolume(enabled && bgmEnabled ? bgmVolume : 0);
  }, [enabled, bgmEnabled, bgmVolume]);

  // Sync active playback / track selection / Autoplay unlock
  useEffect(() => {
    const detachUnlockListeners = (): void => {
      unlockCleanupRef.current?.();
      unlockCleanupRef.current = null;
    };

    if (!enabled || !bgmEnabled) {
      detachUnlockListeners();
      bgmPlayer.stop();
      return;
    }

    let cancelled = false;

    const attachUnlockListeners = (): void => {
      if (cancelled || unlockCleanupRef.current !== null) {
        return;
      }

      const handleFirstGesture = (event: Event): void => {
        if (isMuteButtonTarget(event.target)) {
          detachUnlockListeners();
          return;
        }

        const latest = getSoundPreferences();
        if (!latest.enabled || !latest.bgmEnabled) {
          detachUnlockListeners();
          return;
        }

        void bgmPlayer.unlock().then((unlocked) => {
          if (!unlocked || cancelled) {
            return;
          }
          detachUnlockListeners();
          const current = getSoundPreferences();
          if (current.enabled && current.bgmEnabled) {
            void bgmPlayer.play(current.bgmTrackId, current.bgmVolume);
          }
        });
      };

      window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
      window.addEventListener('keydown', handleFirstGesture, { passive: true });
      unlockCleanupRef.current = () => {
        window.removeEventListener('pointerdown', handleFirstGesture);
        window.removeEventListener('keydown', handleFirstGesture);
      };
    };

    void bgmPlayer.play(bgmTrackId, getSoundPreferences().bgmVolume).then((started) => {
      if (cancelled) {
        return;
      }
      if (started) {
        detachUnlockListeners();
      } else {
        attachUnlockListeners();
      }
    });

    return () => {
      cancelled = true;
      detachUnlockListeners();
    };
  }, [enabled, bgmEnabled, bgmTrackId]);

  // Stop gracefully only when the Root App unmounts
  useEffect(() => {
    return () => {
      unlockCleanupRef.current?.();
      unlockCleanupRef.current = null;
      bgmPlayer.stop();
    };
  }, []);
}
