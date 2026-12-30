import { api } from '../apiClient';
import type { ApiPage } from './catalogApi';

/** Audit trail and API performance. */

export interface AuditRow {
  auditId: number;
  userId: string | null;
  username: string | null;
  action: string;
  module: string;
  entityType: string | null;
  entityId: string | null;
  apiPath: string | null;
  httpMethod: string | null;
  currentPage: string | null;
  previousPage: string | null;
  result: 'success' | 'failure' | 'denied';
  statusCode: number | null;
  errorMessage: string | null;
  ipAddress: string | null;
  correlationId: string | null;
  occurredAtUtc: string;
  hasOldValue: boolean;
  hasNewValue: boolean;
}

export interface EndpointPerformance {
  apiPath: string;
  httpMethod: string;
  calls: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  avgDatabaseMs: number;
  failures: number;
  failurePercent: number;
  /** NQA-25: spread and kind of failure (4xx = caller's mistake, expected; 5xx = ours). */
  p50Ms?: number;
  p95Ms?: number;
  p99Ms?: number;
  expectedFailures?: number;
  unexpectedFailures?: number;
  rating: 'Excellent' | 'Good' | 'Acceptable' | 'Slow' | 'Critical';
  lastCalledAtUtc?: string | null;
}

export const auditApi = {
  list(query: {
    userId?: string;
    action?: string;
    module?: string;
    entityId?: string;
    result?: string;
    search?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  } = {}) {
    return api.get<ApiPage<AuditRow>>('/api/audit', { query });
  },

  /** Full detail including the before and after payloads. */
  get(auditId: number) {
    return api.get<Record<string, unknown>>(`/api/audit/${auditId}`);
  },

  /** One entry, with every table, row and field it touched. */
  detail(auditId: number) {
    return api.get<{
      entry: Record<string, unknown>;
      changes: {
        changeId: number; schemaName: string; tableName: string; operation: string;
        primaryKey: string | null; foreignKey: string | null; foreignTable: string | null;
        columnName: string | null; oldValue: string | null; newValue: string | null;
        rowsAffected: number | null;
      }[];
      tables: { fullName: string; operation: string; changes: number; rowsAffected: number | null }[];
      timing: { totalMs: number; databaseMs: number; queryCount: number } | null;
      queries?: QueryRun[];
    }>(`/api/audit/${auditId}/detail`);
  },

  filters() {
    return api.get<{
      actions: string[];
      modules: string[];
      users: { userId: string; username: string }[];
    }>('/api/audit/filters');
  },

  performance(query: { from?: string; to?: string } = {}) {
    return api.get<{
      endpoints: EndpointPerformance[];
      summary: {
        totalCalls: number;
        avgMs: number;
        worstMs: number;
        failures: number;
        criticalCalls: number;
        slowCalls: number;
        p50Ms?: number;
        p95Ms?: number;
        p99Ms?: number;
        expectedFailures?: number;
        unexpectedFailures?: number;
      };
    }>('/api/audit/performance', { query });
  },

  slow(thresholdMs = 300, take = 50) {
    return api.get<{
      requests: Record<string, unknown>[];
      queries: Record<string, unknown>[];
    }>('/api/audit/performance/slow', { query: { thresholdMs, take } });
  },

  nPlusOne() {
    return api.get<Record<string, unknown>[]>('/api/audit/performance/nplusone');
  },

  /** The latest requests, newest first. */
  recent(take = 100) {
    return api.get<RequestRun[]>('/api/audit/performance/recent', { query: { take } });
  },

  /** One request and every SQL statement it ran. */
  request(correlationId: string) {
    return api.get<{ request: RequestRun; queries: QueryRun[] }>(`/api/audit/performance/request/${encodeURIComponent(correlationId)}`);
  },
};

export interface RequestRun {
  correlationId: string;
  username: string | null;
  apiPath: string;
  httpMethod: string;
  currentPage: string | null;
  previousPage?: string | null;
  totalMs: number;
  databaseMs: number;
  queryCount: number;
  statusCode: number;
  succeeded: boolean;
  errorMessage: string | null;
  occurredAtUtc: string;
}

export interface QueryRun {
  seq: number;
  commandText: string;
  parameterNames: string | null;
  durationMs: number;
  rowsAffected: number;
  occurredAtUtc: string;
}
