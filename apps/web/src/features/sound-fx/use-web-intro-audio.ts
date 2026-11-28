import { useEffect } from 'react';
import {
  DEFAULT_OFFICE_THEME_ID,
  getStoredCompanyThemeId,
} from '@/features/office-canvas/office-theme-registry';
import { soundFxController } from '@/features/sound-fx/sound-fx-engine';
import { getSoundPreferences } from '@/features/sound-fx/sound-preferences';

const INTRO_PLAYED_SESSION_KEY = 'poh-company:intro-played';

function hasPlayedIntroThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(INTRO_PLAYED_SESSION_KEY) === 'true';
  } catch {
    return false;
  }
}

function markIntroPlayedThisSession(): void {
  try {
    window.sessionStorage.setItem(INTRO_PLAYED_SESSION_KEY, 'true');
  } catch {
    // Ignore storage access errors in restricted browsing modes.
  }
}

function isMuteButtonTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-sound-toggle="true"]') !== null;
}

/**
 * Plays the theme-matched startup intro sound once per browser session.
 * Handles Browser Autoplay Policy cleanly without console errors:
 * if initially suspended, unlocks and plays on the first user gesture
 * (unless that first gesture is clicking the Topbar mute toggle).
 */
export function useWebIntroAudio(): void {
  useEffect(() => {
    const initialPrefs = getSoundPreferences();
    const preferredTheme =
      getStoredCompanyThemeId('software-house') ?? DEFAULT_OFFICE_THEME_ID;
    soundFxController.setActiveTheme(preferredTheme);

    if (!initialPrefs.enabled || !initialPrefs.introEnabled || hasPlayedIntroThisSession()) {
      return;
    }

    let settled = false;
    let cleanupListeners: (() => void) | null = null;

    const detachUnlockListeners = (): void => {
      cleanupListeners?.();
      cleanupListeners = null;
    };

    const tryPlayIntro = async (): Promise<boolean> => {
      if (settled || hasPlayedIntroThisSession()) {
        return true;
      }
      const latestPrefs = getSoundPreferences();
      if (!latestPrefs.enabled || !latestPrefs.introEnabled) {
        settled = true;
        detachUnlockListeners();
        return true;
      }

      const played = await soundFxController.play('intro', {
        themeOverride: preferredTheme,
        bypassCooldown: true,
      });

      if (played) {
        settled = true;
        markIntroPlayedThisSession();
        detachUnlockListeners();
      }
      return played;
    };

    const attachUnlockListeners = (): void => {
      if (settled || cleanupListeners !== null) {
        return;
      }

      const handleFirstGesture = (event: Event): void => {
        if (isMuteButtonTarget(event.target)) {
          settled = true;
          markIntroPlayedThisSession();
          detachUnlockListeners();
          return;
        }
        void soundFxController.unlockAudioContext().then((unlocked) => {
          if (unlocked) {
            void tryPlayIntro();
          }
        });
      };

      window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
      window.addEventListener('keydown', handleFirstGesture, { passive: true });
      cleanupListeners = () => {
        window.removeEventListener('pointerdown', handleFirstGesture);
        window.removeEventListener('keydown', handleFirstGesture);
      };
    };

    void tryPlayIntro().then((played) => {
      if (!played && !settled) {
        attachUnlockListeners();
      }
    });

    return () => {
      settled = true;
      detachUnlockListeners();
    };
  }, []);
}
