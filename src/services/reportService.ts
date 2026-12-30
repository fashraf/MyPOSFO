import { api } from './apiClient';
import { DATA_SOURCE } from '@/config/env';
import { downloadBytesInApp, isNativeApp } from '@/lib/nativeApp';

/**
 * Reports (POSMAIN → Reports). Everything runs on the server: the generic catalog, the custom builder's approved
 * data sources, exports, schedules, history and the audit. The server checks every permission and branch itself;
 * what the screens hide is only convenience. In browser-only mock mode there is no server, so the module says so.
 */

export const REPORTS_ON_SERVER = DATA_SOURCE !== 'mock';

export type FieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'bool';
export type ReportKind = 'generic' | 'custom';
export type ReportFormat = 'pdf' | 'xlsx' | 'csv';
/** How a field adds up (NREP-01): measures sum, ratios and per-record figures (price, margin, balance) average or recompute, identifiers count. */
export type FieldRole = 'measure' | 'strict' | 'identifier' | 'dimension' | 'nonadditive' | 'ratio';

export interface ReportColumnSpec { field: string; label?: string | null; agg?: string | null }
export interface ReportCondition {
  field?: string | null;
  op?: string | null;
  value?: unknown;
  logic?: 'and' | 'or' | null;
  items?: ReportCondition[] | null;
}
export interface ReportSort { field: string; dir: 'asc' | 'desc' }
export interface ReportSpec {
  source: string;
  columns: ReportColumnSpec[];
  filter?: ReportCondition | null;
  groupBy?: string[] | null;
  sort?: ReportSort[] | null;
  subtotalBy?: string | null;
  limit?: number | null;
}
export interface ReportParams { from?: string | null; to?: string | null; branchId?: number | null; period?: string | null }

export interface CatalogReport {
  key: string; category: string; name: string; about: string; shows: string; source: string; allowed: boolean; dated: boolean;
  quickFilters: { key: string; label: string }[];
}
export interface ReportCatalog {
  categories: { key: string; name: string }[];
  reports: CatalogReport[];
  orderTypes: boolean;
  periods: string[];
  timeZones: string[];
  can: string[];
  email?: EmailQuota;
}
export interface EmailQuota { limit: number; sentToday: number; left: number; from: string }
export interface SourceField { key: string; label: string; type: FieldType; role?: FieldRole }
export interface ReportSource { key: string; name: string; dated: boolean; fields: SourceField[] }

export interface ResultColumn { key: string; label: string; type: FieldType; agg?: string | null }
export interface ResultRow { kind: 'data' | 'subtotal'; group?: string | null; cells: unknown[] }
export interface ReportResult {
  title: string; business: string; branch?: string | null; period: string; generatedAt: string;
  columns: ResultColumn[]; rows: ResultRow[]; totals?: unknown[] | null; rowCount: number; truncated: boolean; durationMs: number;
  /** NREP-08: the filters behind these numbers, the time zone of every date, and the run number printed on files. */
  filters?: string | null; zone?: string | null; runId?: number | null;
  /** The headline figures, the same tiles the report email shows. */
  summary?: { label: string; value: string; sub?: string | null }[];
}

export interface CustomReport {
  id: number; name: string; description?: string | null; source: string; spec: ReportSpec; enabled: boolean;
  createdBy?: string; createdAt?: string; updatedBy?: string; updatedAt?: string;
}

export interface ScheduleInput {
  reportKind: ReportKind; reportKey: string; name?: string; frequency: 'hours' | 'daily' | 'weekly' | 'monthly';
  everyHours?: number | null; runTime?: string | null; daysOfWeek?: number[] | null; dayOfMonth?: number | null; timeZone?: string;
  startsOn?: string | null; endsOn?: string | null; period?: string; branchId?: number | null; quick?: Record<string, string> | null;
  recipients: string[]; format: ReportFormat; lang?: string;
}
export interface Schedule extends ScheduleInput {
  id: number; status: 'active' | 'paused' | 'disabled'; nextRunUtc?: string | null; lastRunUtc?: string | null; lastStatus?: string | null;
  owner?: string; describe: string; createdBy?: string; updatedBy?: string; updatedAt?: string;
}

export interface ReportRun {
  id: number; reportKind: ReportKind; reportKey: string; reportName: string; scheduleId?: number | null;
  trigger: 'manual' | 'scheduled' | 'export' | 'print' | 'email'; executedBy?: string; branchId?: number | null;
  periodFromUtc?: string | null; periodToUtc?: string | null; startedAtUtc: string; durationMs: number; rowCount: number;
  status: 'success' | 'failed'; error?: string | null; format?: ReportFormat | null; fileName?: string | null; hasFile?: boolean;
  emailStatus?: 'sent' | 'partial' | 'failed' | 'limited' | null; emailDetail?: string | null;
}
export interface AuditItem {
  audit_id: number; occurred_at_utc: string; username?: string; action: string; entity_type?: string; entity_id?: string;
  branch_id?: string; details?: string; result: string; status_code?: number; old_value?: string; new_value?: string;
}

export interface RunRequest {
  kind: ReportKind | 'adhoc'; key: string; spec?: ReportSpec; params?: ReportParams; quick?: Record<string, string>; lang?: string; format?: ReportFormat;
}

/** Save a binary file: a download in a browser, the app's share sheet inside the Nazad POS app. */
export async function saveBlob(blob: Blob, name: string): Promise<void> {
  if (isNativeApp()) return downloadBytesInApp(name, blob.type || 'application/octet-stream', new Uint8Array(await blob.arrayBuffer()));
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const reportService = {
  available: REPORTS_ON_SERVER,
  catalog: (lang: string) => api.get<ReportCatalog>('/api/reports/catalog', { query: { lang } }),
  sources: (lang: string) => api.get<ReportSource[]>('/api/reports/sources', { query: { lang } }),
  run: (req: RunRequest) => api.post<ReportResult>('/api/reports/run', req),
  /** The values a quick filter can take, from this report's own data and the caller's scope (NREP-08). */
  options: (req: { kind: ReportKind; key: string; field: string; params?: ReportParams; lang?: string }) => api.post<string[]>('/api/reports/options', req),
  /** Logged as a print in history and the audit; the result is printed on this device. */
  print: (req: RunRequest) => api.post<ReportResult>('/api/reports/print', req),
  async export(req: RunRequest & { format: ReportFormat }) {
    const { blob, name } = await api.postBlob('/api/reports/export', req);
    await saveBlob(blob, name);
    return name;
  },

  emailQuota: () => api.get<EmailQuota>('/api/reports/email-quota'),
  /** Email the report as it is on screen, now (Nazad's no-reply address; 10 report emails a day per business). */
  emailNow: (req: RunRequest & { format: ReportFormat; recipients: string[] }) =>
    api.post<{ runId: number; status: string; sent: number; total: number; left: number; limit: number; detail: string }>('/api/reports/email', req),

  customList: () => api.get<CustomReport[]>('/api/reports/custom'),
  customGet: (id: number | string) => api.get<CustomReport>(`/api/reports/custom/${id}`),
  customCreate: (body: { name: string; description?: string; spec: ReportSpec }) => api.post<CustomReport>('/api/reports/custom', body),
  customUpdate: (id: number, body: { name: string; description?: string; spec: ReportSpec }) => api.put<CustomReport>(`/api/reports/custom/${id}`, body),
  customDuplicate: (id: number) => api.post<CustomReport>(`/api/reports/custom/${id}/duplicate`, {}),
  customEnabled: (id: number, enabled: boolean) => api.post<CustomReport>(`/api/reports/custom/${id}/enabled`, { enabled }),
  customDelete: (id: number) => api.delete<void>(`/api/reports/custom/${id}`),

  schedules: (lang: string) => api.get<Schedule[]>('/api/reports/schedules', { query: { lang } }),
  scheduleCreate: (body: ScheduleInput) => api.post<Schedule>('/api/reports/schedules', body),
  scheduleUpdate: (id: number, body: ScheduleInput) => api.put<Schedule>(`/api/reports/schedules/${id}`, body),
  scheduleStatus: (id: number, status: Schedule['status']) => api.post<Schedule>(`/api/reports/schedules/${id}/status`, { status }),
  scheduleRunNow: (id: number) => api.post<{ runId: number; status: string; rows: number; emailStatus?: string; error?: string }>(`/api/reports/schedules/${id}/run`, {}),
  scheduleDelete: (id: number) => api.delete<void>(`/api/reports/schedules/${id}`),

  history: (q: { kind?: string; key?: string; status?: string; trigger?: string; scheduleId?: number; from?: string; to?: string; page?: number; lang?: string }) =>
    api.get<{ total: number; page: number; size: number; items: ReportRun[] }>('/api/reports/history', { query: q }),
  historyOne: (id: number) => api.get<{ run: ReportRun; params?: unknown }>(`/api/reports/history/${id}`),
  async historyFile(run: ReportRun) {
    const blob = await api.blob(`/api/reports/history/${run.id}/file`);
    await saveBlob(blob, run.fileName ?? `report-${run.id}.${run.format ?? 'pdf'}`);
  },
  audit: (q: { action?: string; result?: string; page?: number }) => api.get<{ page: number; items: AuditItem[] }>('/api/reports/audit', { query: q }),
};

/** Money comes in halalas. */
export function formatCell(value: unknown, type: FieldType, lang: string): string {
  if (value === null || value === undefined || value === '') return '';
  const locale = lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US';
  switch (type) {
    case 'money':
      return (Number(value) / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case 'number': {
      const n = Number(value);
      return Number.isInteger(n) ? n.toLocaleString(locale) : n.toLocaleString(locale, { maximumFractionDigits: 2 });
    }
    case 'bool':
      return value === true ? '✓' : '—';
    default:
      return String(value);
  }
}
