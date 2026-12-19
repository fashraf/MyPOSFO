import { APP_VERSION } from '@/lib/version';
import { appDeviceInfo } from '@/lib/nativeApp';

/* Inside the app, the exact maker and model come from the app (browsers now hide the model in the user agent). */
let fromApp: { model: string; appVersion: string; sunmi: boolean } | null = null;
/* Asked after every module has loaded, never while this file is being imported: doing it at import time read the
   bridge's cache before nativeApp.ts had created it and stopped the app at start (SUNMI V2 retest 2026-12-19). */
setTimeout(() => {
  void appDeviceInfo().then((i) => { if (i) fromApp = { model: `${i.manufacturer} ${i.model}`.trim(), appVersion: i.appVersion, sunmi: i.sunmi }; });
}, 0);

/**
 * Who this device is: a stable id kept on the device, whether it is the Nazad POS app or a browser, the model,
 * and the versions. Sent with every request (X-Device-Id), stamped on every order ("where was it taken") and in
 * the silent health reports Ayn reads.
 */
const ID_KEY = 'nazad.deviceId';

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function deviceId(): string {
  try {
    const known = localStorage.getItem(ID_KEY);
    if (known) return known;
    const id = newId();
    localStorage.setItem(ID_KEY, id);
    return id;
  } catch {
    return 'no-storage';
  }
}

export interface DeviceSource {
  channel: 'app' | 'web';
  deviceId: string;
  deviceName: string;
  model: string | null;
  os: string | null;
  browser: string | null;
  appVersion: string | null;
  webVersion: string;
}

export function deviceSource(): DeviceSource {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const app = /NazadPOSApp\/([\d.]+)/.exec(ua)?.[1] ?? null;
  const android = /Android ([\d.]+)/.exec(ua)?.[1];
  const ios = /(?:iPhone|iPad).*OS (\d+[_\d]*)/.exec(ua)?.[1]?.replace(/_/g, '.');
  const model = /Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?\)/.exec(ua)?.[1]?.trim()
    ?? (/iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : null);
  const os = android ? `Android ${android}` : ios ? `iOS ${ios}` : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null;
  const browser = /Edg\/(\d+)/.exec(ua) ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}` : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}` : /Safari\//.test(ua) ? 'Safari' : null;
  const channel = app ? 'app' : 'web';
  const exactModel = fromApp?.model || model;
  const deviceName = channel === 'app' ? `${exactModel ?? 'Phone'}${fromApp?.sunmi ? ' (SUNMI)' : ''} · app ${app}` : `${browser ?? 'Browser'} on ${os ?? 'a computer'}`;
  return { channel, deviceId: deviceId(), deviceName, model: exactModel, os, browser, appVersion: app, webVersion: (import.meta.env.VITE_APP_VERSION as string | undefined) || APP_VERSION };
}
