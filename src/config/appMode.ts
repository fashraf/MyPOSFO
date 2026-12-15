import { isNativeApp } from '@/lib/nativeApp';

/**
 * The Nazad POS app (MyPOSAPP, a frame around POSMAIN) is for the counter only:
 *   1. point of sale, the whole of it: selling, open orders and tables, the business day and the shift;
 *   2. invoices (sales: view, reprint, return);
 *   3. stock;
 *   4. settings, with the plan & payment;
 *   5. printing (from the pages above);
 *   6. sign-in;
 * plus the device's activity log. Everything else is on the web; inside the app it is not shown at all and its
 * addresses open the point of sale. Same sign-in and data either way.
 */
export const IN_APP = isNativeApp() || (typeof navigator !== 'undefined' && /NazadPOSApp\//.test(navigator.userAgent));

/** Menu entries shown in the app, in this order on the bottom bar (the rest under "More"). */
export const APP_MENU = new Set(['pos', 'sales', 'inventory', 'settings', 'restaurant', 'shift', 'subscription', 'activity']);
export const APP_PRIORITY = ['pos', 'sales', 'inventory', 'settings', 'restaurant', 'shift', 'subscription', 'activity'];

/** Pages the app opens. */
const APP_PATHS = ['/pos', '/sales', '/restaurant', '/finance/cash', '/inventory', '/settings', '/subscription', '/profile', '/activity'];

export function appAllows(path: string): boolean {
  if (path === '/' || path === '') return true;   // the home redirect decides where to go
  return APP_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

/** In the app the menu says what the counter calls things. */
export const APP_LABELS: Record<string, 'nav.appInvoices' | 'nav.appStock'> = { sales: 'nav.appInvoices', inventory: 'nav.appStock' };
