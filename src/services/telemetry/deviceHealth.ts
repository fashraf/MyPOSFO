import { api } from '@/services/apiClient';
import { deviceSource } from '@/lib/deviceInfo';
import { outboxItems, outboxStatus } from '@/services/hybrid/outbox';
import { takeApiStats } from './apiStats';

/**
 * Silent health reports to Ayn: nothing on screen, nothing for the cashier to do.
 * Every 5 minutes while signed in and online (every 15 s for two minutes after Ayn pings this device), the device
 * posts what it runs, its storage, orders waiting offline, how the API answered it since the last report, and its
 * recent errors. If Ayn asked for a fresh report, the answer says so and one is sent at once.
 */
const errors: { at: string; message: string; where?: string }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
const startedAt = Date.now();
let lastReportAt: string | null = null;

function rememberError(message: string, where?: string) {
  errors.push({ at: new Date().toISOString(), message: message.slice(0, 300), where });
  if (errors.length > 20) errors.shift();
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', (e) => rememberError(e.message, e.filename ? `${e.filename.split('/').pop()}:${e.lineno}` : undefined));
  window.addEventListener('unhandledrejection', (e) => rememberError(String((e.reason as Error)?.message ?? e.reason)));
}

function localStorageBytes(): number {
  try {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? '';
      n += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
    }
    return n;
  } catch {
    return -1;
  }
}

async function collect(reason: string) {
  const src = deviceSource();
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const nav = navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; rtt?: number }; deviceMemory?: number; getBattery?: () => Promise<{ level: number; charging: boolean }> };
  const battery = await nav.getBattery?.().catch(() => undefined);
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const waiting = outboxItems();
  return {
    ...src,
    reason,
    at: new Date().toISOString(),
    previousReportAt: lastReportAt,
    online: navigator.onLine,
    page: location.pathname,
    language: document.documentElement.lang,
    screen: `${screen.width}x${screen.height}@${window.devicePixelRatio}`,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    storage: { usageBytes: est?.usage ?? null, quotaBytes: est?.quota ?? null, localStorageBytes: localStorageBytes() },
    memory: memory ? { usedBytes: memory.usedJSHeapSize, limitBytes: memory.jsHeapSizeLimit } : null,
    deviceMemoryGb: nav.deviceMemory ?? null,
    connection: nav.connection ? { type: nav.connection.effectiveType ?? null, downlinkMbps: nav.connection.downlink ?? null, rttMs: nav.connection.rtt ?? null } : null,
    battery: battery ? { level: Math.round(battery.level * 100), charging: battery.charging } : null,
    outbox: { ...outboxStatus(), oldestAt: waiting[0]?.at ?? null },
    api: takeApiStats(),
    errors: errors.splice(0, errors.length),
  };
}

async function report(reason: string): Promise<void> {
  if (!running || !navigator.onLine) return schedule(300);
  try {
    const answer = await api.post<{ ping?: boolean; everySeconds?: number }>('/api/devices/health', await collect(reason));
    lastReportAt = new Date().toISOString();
    if (answer?.ping) return void report('ping');
    schedule(answer?.everySeconds ?? 300);
  } catch {
    schedule(300);
  }
}

function schedule(seconds: number) {
  if (!running) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void report('interval'), Math.max(10, seconds) * 1000);
}

export function startDeviceHealth(): void {
  if (running) return;
  running = true;
  /* A few seconds after sign-in, when the first screen has loaded. */
  timer = setTimeout(() => void report('start'), 5000);
}

export function stopDeviceHealth(): void {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
