/**
 * How the API answers this device, since the last health report: count, failures, timings, the slowest calls.
 * Fed by apiClient on every request; read and reset by the health reporter. No imports (apiClient uses it).
 */
export interface ApiCall { method: string; path: string; status: number; ms: number; at: number }

let calls: ApiCall[] = [];
const MAX = 400;

/** Ids and numbers in paths are folded so /api/sales/123 and /api/sales/456 count as one endpoint. */
function route(path: string): string {
  return path.split('?')[0].replace(/\/(\d+|[0-9a-f]{8,}|P-\d+)(?=\/|$)/gi, '/{id}');
}

export function recordApiCall(method: string, path: string, status: number, ms: number): void {
  if (path.startsWith('/api/devices/health')) return;
  calls.push({ method, path: route(path), status, ms: Math.round(ms), at: Date.now() });
  if (calls.length > MAX) calls = calls.slice(-MAX);
}

export function takeApiStats() {
  const list = calls;
  calls = [];
  const times = list.map((c) => c.ms).sort((a, b) => a - b);
  const pct = (p: number) => (times.length ? times[Math.min(times.length - 1, Math.ceil(p * times.length) - 1)] : 0);
  const byEndpoint = new Map<string, { calls: number; errors: number; totalMs: number; maxMs: number }>();
  for (const c of list) {
    const k = `${c.method} ${c.path}`;
    const e = byEndpoint.get(k) ?? { calls: 0, errors: 0, totalMs: 0, maxMs: 0 };
    e.calls++; e.totalMs += c.ms; e.maxMs = Math.max(e.maxMs, c.ms); if (c.status === 0 || c.status >= 500) e.errors++;
    byEndpoint.set(k, e);
  }
  return {
    calls: list.length,
    failures: list.filter((c) => c.status === 0 || c.status >= 500).length,
    unreachable: list.filter((c) => c.status === 0).length,
    avgMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0,
    p95Ms: pct(0.95),
    slowest: [...list].sort((a, b) => b.ms - a.ms).slice(0, 5),
    endpoints: [...byEndpoint.entries()].map(([k, v]) => ({ endpoint: k, calls: v.calls, errors: v.errors, avgMs: Math.round(v.totalMs / v.calls), maxMs: v.maxMs }))
      .sort((a, b) => b.calls - a.calls).slice(0, 15),
  };
}
