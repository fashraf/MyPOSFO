import type { QueryRun, RequestRun } from '@/services/api';

/**
 * Plain-language reading of one recorded request: why it was called, which pages use it, why it was slow, and why
 * each query ran. Everything is worked out from what the server recorded (path, method, timings, SQL text); no values
 * are stored, so none are shown.
 */

export type Area =
  | 'store' | 'storeCheck' | 'sales' | 'returns' | 'catalog' | 'kitchen' | 'restaurant' | 'auth' | 'business'
  | 'users' | 'notifications' | 'audit' | 'devices' | 'zatca' | 'telemetry' | 'settings' | 'other';

const AREAS: [RegExp, Area][] = [
  [/^\/api\/store\/revisions/, 'storeCheck'],
  [/^\/api\/store/, 'store'],
  [/^\/api\/(sales|orders|payments)/, 'sales'],
  [/^\/api\/(returns|credit-notes)/, 'returns'],
  [/^\/api\/(catalog|categories|items|products)/, 'catalog'],
  [/^\/api\/kitchen/, 'kitchen'],
  [/^\/api\/restaurant/, 'restaurant'],
  [/^\/api\/auth/, 'auth'],
  [/^\/api\/business/, 'business'],
  [/^\/api\/(users|roles|branches)/, 'users'],
  [/^\/api\/notifications/, 'notifications'],
  [/^\/api\/audit/, 'audit'],
  [/^\/api\/devices/, 'devices'],
  [/^\/api\/zatca/, 'zatca'],
  [/^\/api\/telemetry/, 'telemetry'],
  [/^\/api\/(settings|tax|printers)/, 'settings'],
];

export function areaOf(path: string): Area {
  const clean = path.split('?')[0] ?? path;
  return AREAS.find(([rule]) => rule.test(clean))?.[1] ?? 'other';
}

/** The module saved or loaded, for /api/store/slices/<name>. */
export function sliceOf(path: string): string | null {
  const m = /^\/api\/store\/slices\/([A-Za-z0-9]+)/.exec(path);
  return m?.[1] ?? null;
}

export type Verb = 'read' | 'create' | 'save' | 'remove';
export function verbOf(method: string): Verb {
  const m = method.toUpperCase();
  return m === 'GET' ? 'read' : m === 'POST' ? 'create' : m === 'DELETE' ? 'remove' : 'save';
}

export interface DelayReason {
  key: 'fast' | 'failed' | 'repeated' | 'database' | 'many' | 'server' | 'noQueries';
  params: Record<string, string | number>;
}

const SLOW_MS = 300;

/** Most important reasons first; at most three. */
export function delayReasons(r: RequestRun, queries: QueryRun[]): DelayReason[] {
  const out: DelayReason[] = [];
  if (!r.succeeded || r.statusCode >= 400) out.push({ key: 'failed', params: { code: r.statusCode, error: r.errorMessage ?? '—' } });
  if (r.totalMs < SLOW_MS) {
    out.push({ key: 'fast', params: { ms: r.totalMs } });
    return out;
  }
  const counts = new Map<string, number>();
  for (const q of queries) counts.set(q.commandText, (counts.get(q.commandText) ?? 0) + 1);
  const repeated = Math.max(0, ...counts.values());
  if (repeated >= 5) out.push({ key: 'repeated', params: { count: repeated } });

  const pct = r.totalMs > 0 ? Math.round((r.databaseMs / r.totalMs) * 100) : 0;
  const slowest = [...queries].sort((a, b) => b.durationMs - a.durationMs)[0];
  if (queries.length === 0) out.push({ key: 'noQueries', params: {} });
  else if (pct >= 60 && slowest) out.push({ key: 'database', params: { pct, seq: slowest.seq, ms: Math.round(slowest.durationMs) } });
  else out.push({ key: 'server', params: { pct } });
  if (r.queryCount >= 20 && repeated < 5) out.push({ key: 'many', params: { count: r.queryCount } });
  return out.slice(0, 3);
}

export interface QueryPurpose {
  key: 'read' | 'insert' | 'update' | 'delete' | 'other';
  table: string;
}

/** What one SQL statement did, from its text: the operation and the first table it touched. */
export function queryPurpose(sql: string): QueryPurpose {
  const text = sql.replace(/\s+/g, ' ').trim();
  const op = /^(?:WITH .*?\)\s*)?(SELECT|INSERT|UPDATE|DELETE)/i.exec(text)?.[1]?.toUpperCase();
  const table =
    (op === 'INSERT' && /INTO\s+"?([\w."]+)/i.exec(text)?.[1]) ||
    (op === 'UPDATE' && /^UPDATE\s+"?([\w."]+)/i.exec(text)?.[1]) ||
    /FROM\s+"?([\w."]+)/i.exec(text)?.[1] ||
    '';
  const name = table.replace(/"/g, '');
  const key = op === 'SELECT' ? 'read' : op === 'INSERT' ? 'insert' : op === 'UPDATE' ? 'update' : op === 'DELETE' ? 'delete' : 'other';
  return { key, table: name };
}
