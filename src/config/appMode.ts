import { isNativeApp } from '@/lib/nativeApp';

/**
 * The Android app (a frame around POSMAIN) is for the counter only: point of sale end to end with its orders,
 * invoices and printing, stock, and settings with the package. Everything else is done on the web; inside the app
 * those menu entries are hidden and their pages say so. Same sign-in and data either way.
 */
export const IN_APP = isNativeApp() || (typeof navigator !== 'undefined' && /NazadPOSApp\//.test(navigator.userAgent));

/** Menu entries shown in the app. */
export const APP_MENU = new Set(['pos', 'kitchen', 'collection', 'sales', 'restaurant', 'shift', 'inventory', 'catalog', 'settings', 'subscription']);

/** Pages the app opens (longest prefix not needed: any of these). */
const APP_PATHS = ['/pos', '/kitchen', '/collection', '/sales', '/restaurant', '/finance/cash', '/inventory', '/catalog', '/settings', '/subscription', '/profile'];

export function appAllows(path: string): boolean {
  if (path === '/' || path === '') return true;   // the home redirect decides where to go
  return APP_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}
