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

export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* Storage blocked: reload anyway, once per page load. */
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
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
