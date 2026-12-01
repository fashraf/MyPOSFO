/**
 * The Nazad POS app (MyPOSAPP) adds window.PosAppBridge to the page. A WebView cannot run window.print() or download
 * files, so those go to the app instead; on a SUNMI till the app prints straight to the built-in printer. In a normal
 * browser there is no bridge and everything works as before.
 *
 * Protocol (MyPOSAPP lib/bridge/native_bridge.dart): post JSON { id, type, … }; the app answers by calling
 * window.PosAppBridgeResult(id, ok, error, data).
 */
interface Bridge { postMessage(message: string): void }
type Pending = { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

declare global {
  interface Window {
    PosAppBridge?: Bridge;
    PosAppBridgeResult?: (id: string, ok: boolean, error: string | null, data?: unknown) => void;
  }
}

const pending = new Map<string, Pending>();
let seq = 0;

export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && typeof window.PosAppBridge?.postMessage === 'function';
}

if (typeof window !== 'undefined') {
  window.PosAppBridgeResult = (id, ok, error, data) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (ok) p.resolve(data);
    else p.reject(new Error(error ?? 'failed'));
  };
}

/** Ask the app to do something; resolves with its answer. Printing can wait on the cashier (system dialog). */
export function askApp<T = unknown>(type: string, payload: Record<string, unknown> = {}, timeoutMs = 120_000): Promise<T> {
  if (!isNativeApp()) return Promise.reject(new Error('not_in_app'));
  const id = `${Date.now().toString(36)}-${++seq}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('app_timeout')); }, timeoutMs);
    pending.set(id, { resolve: resolve as (d: unknown) => void, reject, timer });
    window.PosAppBridge!.postMessage(JSON.stringify({ id, type, ...payload }));
  });
}

/** Print HTML through the app: the built-in printer on a SUNMI till, the system print dialog elsewhere. */
export async function printInApp(html: string, paperSize: '58mm' | '80mm' | 'A4', title: string): Promise<void> {
  await askApp('print', { html, paperSize, title, baseUrl: window.location.origin });
}

/** Save a file through the app (a WebView cannot download): the share sheet opens. */
export async function downloadInApp(filename: string, mimeType: string, content: string): Promise<void> {
  const base64 = btoa(unescape(encodeURIComponent(content)));
  await askApp('download', { filename, mimeType, base64 });
}

/** The app's own screens (offline page, admin PIN) follow the till's language. */
export function tellAppLanguage(lang: string): void {
  if (isNativeApp()) void askApp('setLanguage', { lang }, 10_000).catch(() => undefined);
}

export interface AppDeviceInfo { manufacturer: string; model: string; appVersion: string; sunmi: boolean; printer: unknown; printLayout?: boolean }

let info: Promise<AppDeviceInfo | null> | null = null;
/** The phone or till the app runs on (model, app version, SUNMI printer), asked once. */
export function appDeviceInfo(): Promise<AppDeviceInfo | null> {
  if (!isNativeApp()) return Promise.resolve(null);
  info ??= askApp<AppDeviceInfo>('deviceInfo', {}, 10_000).catch(() => null);
  return info;
}
