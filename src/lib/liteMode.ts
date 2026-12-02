import { isNativeApp } from '@/lib/nativeApp';

/**
 * Light mode for small tills (SUNMI V2: Android 7, 1 GB, 32-bit). Blur behind dialogs, big shadows and long animations
 * cost memory and GPU time there; with the old WebView the whole app can be killed when a heavy dialog opens
 * (APP-MAJ-01: split payment). The look stays the same, only the expensive effects are switched off.
 */
export function applyLiteMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const android = /Android (\d+)/.exec(nav.userAgent)?.[1];
  const small =
    (nav.deviceMemory !== undefined && nav.deviceMemory <= 2) ||
    (android !== undefined && Number(android) <= 8) ||
    (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 4 && isNativeApp());
  const forced = (() => { try { return localStorage.getItem('app.lite'); } catch { return null; } })();
  const on = forced === '1' || (forced !== '0' && small);
  document.documentElement.classList.toggle('lite', on);
  return on;
}
