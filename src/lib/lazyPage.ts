import { lazy, type ComponentType } from 'react';

/**
 * After a deploy the old page names files that no longer exist (Login-CcLaSaSv.js), so opening a screen fails with
 * "Failed to fetch dynamically imported module". Load the new version of the app once instead of showing an error.
 * A short guard stops a reload loop when the file is missing for another reason (offline, server down).
 */
const KEY = 'app.chunkReloadAt';

export function isChunkError(error: unknown): boolean {
  const text = String((error as Error)?.message ?? error);
  return /dynamically imported module|Importing a module script failed|Loading chunk|error loading dynamically imported module/i.test(text);
}

const DEEP_KEY = 'app.chunkCleanAt';

/**
 * A plain reload did not help (APP-MAJ-03: after a crash the saved app files were broken and every retry loaded them
 * again, until the app's data was cleared by hand). Empty the saved app files and the offline helper, then load fresh.
 * Business data (sessions, the local copy, waiting orders) is in local storage and is not touched.
 */
async function cleanAndReload(): Promise<void> {
  try {
    if ('caches' in window) await Promise.all((await caches.keys()).map((key) => caches.delete(key)));
    if ('serviceWorker' in navigator) await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister()));
  } catch { /* best effort */ }
  const url = new URL(window.location.href);
  url.searchParams.set('fresh', String(Date.now()));
  window.location.replace(url.toString());
}

export function reloadForNewVersion(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 30_000) {
      /* The quick reload already happened: once, clean the saved files and load fresh. */
      const cleaned = Number(sessionStorage.getItem(DEEP_KEY) ?? 0);
      if (Date.now() - cleaned < 120_000) return false;
      sessionStorage.setItem(DEEP_KEY, String(Date.now()));
      void cleanAndReload();
      return true;
    }
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* Storage blocked: reload anyway, once per page load. */
  }
  window.location.reload();
  return true;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (isChunkError(error) && reloadForNewVersion()) return new Promise<{ default: T }>(() => undefined);
      throw error;
    }),
  );
}
