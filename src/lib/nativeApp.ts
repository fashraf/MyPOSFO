/**
 * The Nazad POS app (MyPOSAPP) adds window.PosAppBridge to the page. A WebView cannot run window.print() or download
 * files, so those go to the app instead; on a SUNMI till the app prints straight to the built-in printer. In a normal
 * browser there is no bridge and everything works as before.
 *
 * Protocol (MyPOSAPP lib/bridge/native_bridge.dart): post JSON { id, type, … }; the app answers by calling
 * window.PosAppBridgeResult(id, ok, error, data).
 */
import { qrSize } from './escpos';
import { logActivity } from './appActivity';
import { measureLayout, type PrintLayout } from './printLayout';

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

/**
 * Print through the app: the built-in printer on a SUNMI till, the system print dialog elsewhere.
 *
 * On a SUNMI till the receipt is measured here and sent as a layout the app draws directly (well under a second),
 * instead of HTML the app must convert to PDF and then to a picture (18–20 s on a SUNMI V2). If the layout cannot be
 * made or drawn, the HTML is sent as before. Every print goes to the activity log with how long it took.
 */
let lastLayout: { html: string; layout: PrintLayout } | null = null;
export async function printInApp(html: string, paperSize: '58mm' | '80mm' | 'A4', title: string): Promise<Record<string, number> | void> {
  const started = performance.now();
  const base = { paperSize, title, baseUrl: window.location.origin };
  const dev = paperSize === 'A4' ? null : await appDeviceInfo();
  if (dev?.sunmi && dev.printLayout) {
    try {
      /* The head's width in dots (app 2.3.1 says; a SUNMI V2 is 58 mm = 384) and the QR size wanted on it. */
      const dots = dev.paperDots ?? (paperSize === '80mm' ? 576 : 384);
      /* Loaded here, not at the top: printDefaults → apiClient → deviceInfo → this file was an import loop that broke
         the app's start ("Cannot access … before initialization", SUNMI V2 retest 2026-12-19). */
      const { receiptQrSize } = await import('@/services/printDefaults');
      const qrDots = qrSize(dots >= 576 ? 80 : 58, await receiptQrSize(null));
      const layout = lastLayout?.html === html ? lastLayout.layout : await measureLayout(html, { dots, qrDots });
      lastLayout = { html, layout };
      const measured = performance.now() - started;
      const steps = await askApp<{ check?: number; draw?: number; send?: number } | null>('print', { ...base, layout });
      logActivity('print', `Printed ${title} (fast)`, {
        ms: performance.now() - started,
        detail: [`measured ${Math.round(measured)} ms`, steps?.check != null && `printer check ${steps.check} ms`, steps?.draw != null && `drawn ${steps.draw} ms`,
          steps?.send != null && `printed ${steps.send} ms`, `${layout.texts.length} texts`].filter(Boolean).join(' · '),
      });
      return { measure: Math.round(measured), ...(steps ?? {}) } as Record<string, number>;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      /* Only a layout problem falls back; a printer problem (paper out, cover open) is the answer. */
      if (message !== 'layout_failed' && !message.startsWith('layout_')) {
        logActivity('print', `Print failed: ${title}`, { ok: false, detail: message, ms: performance.now() - started });
        throw error;
      }
      logActivity('print', 'Fast print not possible, printing the slower way', { ok: false, detail: message });
    }
  }
  try {
    const steps = await askApp<Record<string, number> | null>('print', { ...base, html });
    logActivity('print', `Printed ${title}`, { ms: performance.now() - started, detail: dev?.sunmi ? 'html' : 'system print' });
    return { ...(steps ?? {}), slowPath: 1 };
  } catch (error) {
    logActivity('print', `Print failed: ${title}`, { ok: false, detail: error instanceof Error ? error.message : String(error), ms: performance.now() - started });
    throw error;
  }
}

/** A vibration and sound from the phone: success (order placed) or error (refused). Nothing in a browser. */
export async function appFeedback(kind: 'success' | 'error'): Promise<void> {
  if (isNativeApp()) { await askApp('feedback', { kind }, 3000).catch(() => undefined); return; }
  try { navigator.vibrate?.(kind === 'success' ? 60 : [80, 60, 80]); } catch { /* not supported */ }
}

/** Save a file through the app (a WebView cannot download): the share sheet opens. */
export async function downloadInApp(filename: string, mimeType: string, content: string): Promise<void> {
  const base64 = btoa(unescape(encodeURIComponent(content)));
  await askApp('download', { filename, mimeType, base64 });
}

/** A binary file (a report PDF or Excel) through the app's save/share sheet. */
export async function downloadBytesInApp(filename: string, mimeType: string, bytes: Uint8Array): Promise<void> {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  await askApp('download', { filename, mimeType, base64: btoa(binary) });
}

/** The app's own screens (offline page, admin PIN) follow the till's language. */
export function tellAppLanguage(lang: string): void {
  if (isNativeApp()) void askApp('setLanguage', { lang }, 10_000).catch(() => undefined);
}

export interface AppDeviceInfo { manufacturer: string; model: string; appVersion: string; sunmi: boolean; printer: unknown; printLayout?: boolean; paperDots?: number; drawer?: boolean; usb?: boolean }

let info: Promise<AppDeviceInfo | null> | null = null;
/** The phone or till the app runs on (model, app version, SUNMI printer), asked once. */
export function appDeviceInfo(): Promise<AppDeviceInfo | null> {
  if (!isNativeApp()) return Promise.resolve(null);
  info ??= askApp<AppDeviceInfo>('deviceInfo', {}, 10_000).catch(() => null);
  return info;
}
