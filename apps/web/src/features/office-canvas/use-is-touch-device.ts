import { useEffect, useState } from 'react';

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }

  const coarsePrimary = window.matchMedia('(pointer: coarse)').matches;
  const maxTouchPoints =
    typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? navigator.maxTouchPoints
      : 0;
  const hasTouchApi = maxTouchPoints > 0 || 'ontouchstart' in window;

  // Require primary pointer to be coarse so Desktop PCs / touchscreen laptops using a mouse
  // never display mobile-only touch controls.
  return coarsePrimary && hasTouchApi;
}

/**
 * Accurately detects touch-first mobile/tablet environments using `(pointer: coarse)`
 * + `navigator.maxTouchPoints > 0`, updating live when media query changes
 * (including Chrome DevTools Mobile Emulation toggle).
 */
export function useIsTouchDevice(): boolean {
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(() => detectTouchDevice());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const coarseQuery = window.matchMedia('(pointer: coarse)');
    const handleChange = (): void => {
      setIsTouchDevice(detectTouchDevice());
    };

    handleChange();
    coarseQuery.addEventListener('change', handleChange);
    return () => {
      coarseQuery.removeEventListener('change', handleChange);
    };
  }, []);

  return isTouchDevice;
}
