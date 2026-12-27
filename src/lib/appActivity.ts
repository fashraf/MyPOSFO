/**
 * The device's activity log: what happened on this till, step by step, kept on the device (the last 800 entries)
 * so a cashier or support can see why something went wrong without a computer. Shown at /activity.
 *
 * Kept: sign-in and sign-out, every order placed or refused (with the reason), every print (how it was printed and
 * how long it took), server errors, going offline and back, and page errors. Never kept: passwords, codes, tokens,
 * card numbers.
 */
export type ActivityKind = 'auth' | 'order' | 'print' | 'drawer' | 'api' | 'network' | 'error' | 'app';
export interface ActivityEntry {
  id: number;
  at: string;
  kind: ActivityKind;
  ok: boolean;
  title: string;
  detail?: string;
  ms?: number;
}

const KEY = 'app.activity';
const MAX = 800;
let cache: ActivityEntry[] | null = null;
const listeners = new Set<() => void>();

function load(): ActivityEntry[] {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? '[]') as ActivityEntry[]; } catch { cache = []; }
  if (!Array.isArray(cache)) cache = [];
  return cache;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { localStorage.setItem(KEY, JSON.stringify(load())); } catch { /* storage full or blocked: the log lives in memory */ }
  }, 300);
}

/** Strips anything that looks like a secret before it is stored. */
function clean(text?: string): string | undefined {
  if (!text) return text;
  return text
    .replace(/(password|otp|code|token|secret|pin)(["'\s:=]+)[^\s,"'}]+/gi, '$1$2•••')
    .replace(/\b\d{12,19}\b/g, '•••')
    .slice(0, 600);
}

export function logActivity(kind: ActivityKind, title: string, opts: { ok?: boolean; detail?: string; ms?: number } = {}): void {
  const list = load();
  const entry: ActivityEntry = {
    id: (list[0]?.id ?? 0) + 1, at: new Date().toISOString(), kind, ok: opts.ok ?? true,
    title: clean(title) ?? '', detail: clean(opts.detail), ms: opts.ms == null ? undefined : Math.round(opts.ms),
  };
  list.unshift(entry);
  if (list.length > MAX) list.length = MAX;
  save();
  listeners.forEach((l) => l());
}

export const activityLog = {
  all: (): ActivityEntry[] => load(),
  clear() { cache = []; save(); listeners.forEach((l) => l()); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  /** Plain text, for sharing with support. */
  text: () => load().map((e) => `${e.at}\t${e.kind}\t${e.ok ? 'ok' : 'FAILED'}\t${e.title}${e.ms != null ? `\t${e.ms} ms` : ''}${e.detail ? `\t${e.detail}` : ''}`).join('\n'),
};

/* Page-wide: errors, offline/online. Installed once. */
let installed = false;
export function installActivityWatchers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => logActivity('error', 'Page error', { ok: false, detail: `${e.message} ${e.filename ?? ''}:${e.lineno ?? ''}` }));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { message?: string } | string | undefined;
    logActivity('error', 'Unhandled error', { ok: false, detail: typeof r === 'string' ? r : r?.message ?? String(r) });
  });
  window.addEventListener('offline', () => logActivity('network', 'Offline', { ok: false }));
  window.addEventListener('online', () => logActivity('network', 'Back online'));
  logActivity('app', 'App opened', { detail: navigator.userAgent.match(/NazadPOSApp\/[\d.]+/)?.[0] ?? 'browser' });
}

/* ------------------------------------------------------------------ order placed: tick or cross */
export interface OrderSignal { ok: boolean; title: string; detail?: string }
const orderListeners = new Set<(s: OrderSignal) => void>();
export const orderSignal = {
  emit(s: OrderSignal) { orderListeners.forEach((l) => l(s)); },
  subscribe(l: (s: OrderSignal) => void) { orderListeners.add(l); return () => { orderListeners.delete(l); }; },
};
