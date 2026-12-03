import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { invalidate } from '@/services/dataVersion';
import type {
  ZatcaBranch,
  ZatcaDocStatus,
  ZatcaDocument,
  ZatcaDocumentDetail,
  ZatcaEnvironment,
  ZatcaInvoiceTypes,
  ZatcaLog,
  ZatcaOverview,
  ZatcaPage,
  ZatcaProfile,
  ZatcaStatusSummary,
  ZatcaStepResult,
  ZatcaUnit,
  ZatcaUnitDetails,
} from '@/types/zatca';

/**
 * ZATCA phase 2 (e-invoicing) setup and monitoring.
 *
 * With a server (hybrid, api) everything lives there: each branch's device, its certificates, every signed invoice
 * and the log of every call to ZATCA. In mock mode (browser only) the same screens work against a small simulation:
 * OTP 000000 fails, any other 6-digit OTP connects, and documents follow the sales made on this device.
 */

export interface DocumentQuery {
  branchId?: string | null;
  status?: string;
  search?: string;
  page?: number;
}

export interface LogQuery {
  branchId?: string | null;
  docId?: string | null;
  outcome?: string;
  action?: string;
  search?: string;
  page?: number;
}

export interface ConnectResult {
  ok: boolean;
  steps: ZatcaStepResult[];
  unit: ZatcaUnit | null;
}

const qs = (params: Record<string, string | number | null | undefined>) => {
  const p = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? `?${p.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')}` : '';
};

const server = {
  status: () => api.get<ZatcaStatusSummary>('/api/zatca/status'),
  overview: () => api.get<ZatcaOverview>('/api/zatca/overview'),
  saveProfile: (profile: ZatcaProfile | null, optedOut?: boolean) => api.put<ZatcaOverview>('/api/zatca/profile', { profile, optedOut }),
  saveUnit: (branchId: string, environment: ZatcaEnvironment, invoiceTypes: ZatcaInvoiceTypes, details: ZatcaUnitDetails) =>
    api.put<ZatcaOverview>(`/api/zatca/units/${branchId}`, { environment, invoiceTypes, details }),
  connect: (branchId: string, otp: string | null) => api.post<ConnectResult>(`/api/zatca/units/${branchId}/connect`, { otp }),
  test: (branchId: string) => api.post<{ ok: boolean; steps: ZatcaStepResult[] }>(`/api/zatca/units/${branchId}/test`, {}),
  reset: (branchId: string) => api.post<ZatcaOverview>(`/api/zatca/units/${branchId}/reset`, {}),
  documents: (q: DocumentQuery) => api.get<ZatcaPage<ZatcaDocument>>(`/api/zatca/documents${qs({ branchId: q.branchId, status: q.status, search: q.search, page: q.page })}`),
  document: (docId: string) => api.get<ZatcaDocumentDetail>(`/api/zatca/documents/${docId}`),
  send: (docId: string) => api.post<ZatcaDocument>(`/api/zatca/documents/${docId}/send`, {}),
  sendAll: (branchId?: string | null) => api.post<{ sent: number; items: ZatcaDocument[] }>('/api/zatca/documents/send-all', { branchId: branchId ?? null }),
  logs: (q: LogQuery) => api.get<ZatcaPage<ZatcaLog>>(`/api/zatca/logs${qs({ branchId: q.branchId, docId: q.docId, outcome: q.outcome, action: q.action, search: q.search, page: q.page })}`),
  log: (logId: string) => api.get<{ entry: ZatcaLog; request: string | null; response: string | null }>(`/api/zatca/logs/${logId}`),
};

/* ------------------------------------------------------------------ mock (browser only) */

interface MockUnit { environment: ZatcaEnvironment; invoiceTypes: ZatcaInvoiceTypes; details: ZatcaUnitDetails; step: ZatcaUnit['step']; failedStep: string | null; error: [string, string] | null; icv: number; updatedAt: string }
interface MockState { profile: ZatcaProfile | null; optedOut: boolean; units: Record<string, MockUnit>; logs: ZatcaLog[]; sent: Record<string, ZatcaDocStatus> }

const KEY = 'nazad.mock.zatca.v1';
const load = (): MockState => {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as MockState;
  } catch { /* fall through */ }
  return { profile: null, optedOut: false, units: {}, logs: [], sent: {} };
};
const save = (s: MockState) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full or blocked */ } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mockLog(s: MockState, action: string, outcome: ZatcaLog['outcome'], en: string, ar: string, branchId: string | null = null, docRef: string | null = null): number {
  const id = s.logs.length + 1;
  s.logs.unshift({ logId: String(id), atUtc: new Date().toISOString(), branchId, docId: null, docRef, action, environment: 'sandbox', method: 'POST', url: `(simulation) /${action}`,
    httpStatus: outcome === 'error' ? 400 : 200, durationMs: 120, outcome, side: outcome === 'error' ? 'ours' : null, messageEn: en, messageAr: ar, actor: 'demo' });
  return id;
}

function mockUnitView(u: MockUnit): ZatcaUnit {
  return {
    environment: u.environment, invoiceTypes: u.invoiceTypes, details: u.details, step: u.step, failedStep: u.failedStep,
    lastErrorEn: u.error?.[0] ?? null, lastErrorAr: u.error?.[1] ?? null, certExpiresAtUtc: u.step === 'live' ? new Date(Date.now() + 365 * 864e5).toISOString() : null,
    liveSinceUtc: u.step === 'live' ? u.updatedAt : null, icv: u.icv, checks: null, updatedAtUtc: u.updatedAt, updatedBy: 'demo',
    hasCompliance: u.step !== 'details', hasProduction: u.step === 'live',
    steps: { details: true, certificate: u.step !== 'details', checks: u.step === 'checks' || u.step === 'live', live: u.step === 'live' },
  };
}

async function mockDocuments(): Promise<ZatcaDocument[]> {
  const { salesService } = await import('@/services/salesService');
  const s = load();
  const sales = await salesService.list({ page: 1, pageSize: 500 }).then((r) => r.items).catch(() => [] as import('@/types/sales').Sale[]);
  return sales
    .filter((sale) => sale.zatca && sale.branchId && s.units[sale.branchId]?.step === 'live')
    .map((sale, i) => {
      const old = Date.now() - new Date(sale.soldAt).getTime() > 60_000;
      const status: ZatcaDocStatus = s.sent[sale.id] ?? (old ? 'reported' : 'queued');
      return {
        docId: sale.id, docType: 'invoice', docNo: sale.invoiceNumber, saleId: sale.id, branchId: sale.branchId!, environment: s.units[sale.branchId!].environment,
        invoiceKind: sale.buyer?.vatNumber ? 'standard' : 'simplified', uuid: sale.zatca!.uuid, icv: sale.zatca!.icv || i + 1, hash: sale.zatca!.invoiceHash,
        status, stage: status === 'queued' ? 2 : 4, stuckAt: null, attempts: status === 'queued' ? 0 : 1, nextAttemptAtUtc: null, issuedAtUtc: sale.soldAt,
        signedAtUtc: sale.soldAt, sentAtUtc: status === 'queued' ? null : sale.soldAt, answeredAtUtc: status === 'queued' ? null : sale.soldAt,
        zatcaStatus: status === 'reported' ? 'REPORTED' : null, side: null, messageEn: status === 'reported' ? 'Reported to ZATCA.' : 'Signed. Waiting to be sent to ZATCA.',
        messageAr: status === 'reported' ? 'تم الإبلاغ لهيئة الزكاة.' : 'تم التوقيع. بانتظار الإرسال لهيئة الزكاة.', warnings: null, errors: null, overdue: false,
      } satisfies ZatcaDocument;
    });
}

async function mockOverview(): Promise<ZatcaOverview> {
  const { branchService } = await import('@/services/userService');
  const { companyService } = await import('@/services/companyService');
  const s = load();
  const branches = await branchService.list().catch(() => [] as import('@/types/permissions').Branch[]);
  const company = await companyService.get().catch(() => null);
  const docs = await mockDocuments();
  const profile = s.profile ?? { sellerNameAr: company?.nameAr ?? '', sellerNameEn: company?.nameEn ?? '', vatNumber: company?.vatNumber ?? '', crNumber: company?.crNumber ?? '', industry: 'Restaurant', zeroReasonCode: '', zeroReason: '' };
  const list: ZatcaBranch[] = branches.map((b) => ({
    branchId: b.id, code: b.code ?? null, nameEn: b.nameEn ?? null, nameAr: b.nameAr ?? null, isActive: b.status !== 'inactive',
    unit: s.units[b.id] ? mockUnitView(s.units[b.id]) : null,
    suggested: s.units[b.id] ? null : { branchName: b.nameEn ?? '', street: '', buildingNumber: '', additionalNumber: '', district: '', city: company?.address?.city ?? '', postalCode: '', deviceName: `${b.nameEn ?? ''} counter` },
    counts: docs.filter((d) => d.branchId === b.id).reduce<Record<string, number>>((m, d) => ({ ...m, [d.status]: (m[d.status] ?? 0) + 1 }), {}),
    lastAnsweredAtUtc: null,
  }));
  return { profile, profileSaved: Boolean(s.profile), optedOut: s.optedOut, profileErrors: {}, environments: ['sandbox', 'simulation', 'production'], invoiceTypeOptions: ['0100', '1100', '1000'], summary: summaryOf(s, list, docs), branches: list };
}

function summaryOf(s: MockState, branches: ZatcaBranch[], docs: ZatcaDocument[]): ZatcaStatusSummary {
  const live = branches.filter((b) => b.unit?.step === 'live').length;
  const n = (st: ZatcaDocStatus[]) => docs.filter((d) => st.includes(d.status)).length;
  const failedSteps = Object.values(s.units).filter((u) => u.failedStep).length;
  const attention = n(['rejected', 'blocked', 'unsigned']) > 0 || failedSteps > 0;
  const state = s.optedOut ? 'opted_out' : attention ? 'attention' : live > 0 && live >= branches.length ? 'live' : Object.keys(s.units).length > 0 || s.profile ? 'in_progress' : 'not_started';
  return { state, optedOut: s.optedOut, branchesTotal: branches.length, branchesLive: live, environments: [], pending: n(['queued', 'retrying', 'sending']), unsigned: n(['unsigned']),
    rejected: n(['rejected']), blocked: n(['blocked']), warnings: n(['warning']), reported: n(['reported', 'cleared', 'warning']), failedSteps, expiringCertificates: 0, oldestPendingHours: null };
}

const mock = {
  async status() { await wait(80); return (await mockOverview()).summary; },
  async overview() { await wait(150); return mockOverview(); },
  async saveProfile(profile: ZatcaProfile | null, optedOut?: boolean) {
    await wait(200);
    const s = load();
    if (profile) s.profile = profile;
    if (optedOut !== undefined) s.optedOut = optedOut;
    save(s);
    return mockOverview();
  },
  async saveUnit(branchId: string, environment: ZatcaEnvironment, invoiceTypes: ZatcaInvoiceTypes, details: ZatcaUnitDetails) {
    await wait(200);
    const s = load();
    const old = s.units[branchId];
    s.units[branchId] = { environment, invoiceTypes, details, step: old?.step ?? 'details', failedStep: null, error: null, icv: old?.icv ?? 0, updatedAt: new Date().toISOString() };
    save(s);
    return mockOverview();
  },
  async connect(branchId: string, otp: string | null): Promise<ConnectResult> {
    await wait(900);
    const s = load();
    const u = s.units[branchId];
    if (!u) throw new Error('Save this branch first.');
    const steps: ZatcaStepResult[] = [];
    if (otp === '000000') {
      const en = 'The OTP is wrong or has expired (it lasts one hour). Create a new OTP on the Fatoora portal and try again.';
      const ar = 'رمز التحقق خاطئ أو منتهي (صالح لساعة واحدة). أنشئ رمزًا جديدًا من بوابة فاتورة وأعد المحاولة.';
      u.failedStep = 'compliance'; u.error = [en, ar];
      steps.push({ step: 'compliance', ok: false, messageEn: en, messageAr: ar, logId: mockLog(s, 'csid', 'error', en, ar, branchId) });
    } else {
      steps.push({ step: 'compliance', ok: true, messageEn: 'Compliance certificate received from ZATCA.', messageAr: 'تم استلام شهادة الامتثال من هيئة الزكاة.', logId: mockLog(s, 'csid', 'ok', 'Compliance certificate received.', 'تم استلام شهادة الامتثال.', branchId) });
      for (const [en, ar] of [['Simplified invoice', 'فاتورة مبسطة'], ['Simplified credit note', 'إشعار دائن مبسط'], ['Simplified debit note', 'إشعار مدين مبسط']])
        steps.push({ step: `check:${en}`, ok: true, messageEn: `${en}: Passed.`, messageAr: `${ar}: نجح.`, logId: mockLog(s, 'check', 'ok', 'Passed.', 'نجح.', branchId, en) });
      steps.push({ step: 'production', ok: true, messageEn: 'Production certificate received. This branch now signs and reports every invoice.', messageAr: 'تم استلام شهادة الإنتاج. يوقّع هذا الفرع الآن كل فاتورة ويبلغ عنها.', logId: mockLog(s, 'production', 'ok', 'Production certificate received.', 'تم استلام شهادة الإنتاج.', branchId) });
      u.step = 'live'; u.failedStep = null; u.error = null; u.updatedAt = new Date().toISOString();
    }
    save(s);
    return { ok: steps.every((x) => x.ok), steps, unit: mockUnitView(u) };
  },
  async test(branchId: string) {
    await wait(600);
    const s = load();
    if (s.units[branchId]?.step !== 'live') throw new Error('Connect this branch first (step 3).');
    const steps: ZatcaStepResult[] = [
      { step: 'local', ok: true, messageEn: 'Invoice hash matches the signed content.', messageAr: 'بصمة الفاتورة تطابق المحتوى الموقّع.' },
      { step: 'local', ok: true, messageEn: 'Signature verifies with the branch certificate.', messageAr: 'التوقيع صحيح بشهادة الفرع.' },
      { step: 'zatca', ok: true, messageEn: 'ZATCA checked the test invoice: Passed. (simulation)', messageAr: 'فحصت هيئة الزكاة فاتورة الاختبار: نجح. (محاكاة)', logId: mockLog(s, 'test', 'ok', 'Test invoice passed.', 'نجحت فاتورة الاختبار.', branchId, 'Test invoice') },
    ];
    save(s);
    return { ok: true, steps };
  },
  async reset(branchId: string) {
    await wait(150);
    const s = load();
    if (s.units[branchId]) { s.units[branchId].step = 'details'; s.units[branchId].failedStep = null; s.units[branchId].error = null; }
    save(s);
    return mockOverview();
  },
  async documents(q: DocumentQuery): Promise<ZatcaPage<ZatcaDocument>> {
    await wait(150);
    const groups: Record<string, ZatcaDocStatus[]> = { attention: ['rejected', 'blocked', 'unsigned'], waiting: ['queued', 'retrying', 'sending'], done: ['reported', 'cleared', 'warning'] };
    const items = (await mockDocuments())
      .filter((d) => !q.branchId || d.branchId === q.branchId)
      .filter((d) => !q.status || (groups[q.status] ?? [q.status]).includes(d.status))
      .filter((d) => !q.search || d.docNo.includes(q.search));
    const page = q.page ?? 1;
    return { total: items.length, page, pageSize: 50, items: items.slice((page - 1) * 50, page * 50) };
  },
  async document(docId: string): Promise<ZatcaDocumentDetail> {
    const doc = (await mockDocuments()).find((d) => d.docId === docId);
    if (!doc) throw new Error('That document was not found.');
    return { document: doc, xml: null, clearedXml: null, qr: null, qrFields: null, logs: [] };
  },
  async send(docId: string) {
    await wait(400);
    const s = load();
    s.sent[docId] = 'reported';
    mockLog(s, 'report', 'ok', 'Reported to ZATCA.', 'تم الإبلاغ لهيئة الزكاة.', null, `Invoice ${docId}`);
    save(s);
    return (await mockDocuments()).find((d) => d.docId === docId)!;
  },
  async sendAll(branchId?: string | null) {
    const waiting = (await mockDocuments()).filter((d) => (!branchId || d.branchId === branchId) && ['queued', 'retrying', 'blocked', 'unsigned'].includes(d.status));
    const items = [];
    for (const d of waiting) items.push(await mock.send(d.docId));
    return { sent: items.length, items };
  },
  async logs(q: LogQuery): Promise<ZatcaPage<ZatcaLog>> {
    await wait(120);
    const items = load().logs.filter((l) => (!q.outcome || l.outcome === q.outcome) && (!q.action || l.action === q.action) && (!q.branchId || l.branchId === q.branchId));
    const page = q.page ?? 1;
    return { total: items.length, page, pageSize: 50, items: items.slice((page - 1) * 50, page * 50) };
  },
  async log(logId: string) {
    const entry = load().logs.find((l) => l.logId === logId);
    if (!entry) throw new Error('That log entry was not found.');
    return { entry, request: '(simulation: nothing is sent in demo mode)', response: JSON.stringify({ status: entry.outcome }, null, 2) };
  },
};

const impl = DATA_SOURCE === 'mock' ? mock : server;

/** Every change here also changes the dashboard prompt and quick-link badge. */
const changed = <T>(p: Promise<T>): Promise<T> => p.then((r) => { invalidate('zatca'); window.dispatchEvent(new Event('nazad:zatca-changed')); return r; });

export const zatcaSetupService = {
  status: () => impl.status(),
  overview: () => impl.overview(),
  saveProfile: (profile: ZatcaProfile | null, optedOut?: boolean) => changed(impl.saveProfile(profile, optedOut)),
  saveUnit: (branchId: string, environment: ZatcaEnvironment, invoiceTypes: ZatcaInvoiceTypes, details: ZatcaUnitDetails) => changed(impl.saveUnit(branchId, environment, invoiceTypes, details)),
  connect: (branchId: string, otp: string | null) => changed(impl.connect(branchId, otp)),
  test: (branchId: string) => impl.test(branchId),
  reset: (branchId: string) => changed(impl.reset(branchId)),
  documents: (q: DocumentQuery) => impl.documents(q),
  document: (docId: string) => impl.document(docId),
  send: (docId: string) => changed(impl.send(docId)),
  sendAll: (branchId?: string | null) => changed(impl.sendAll(branchId)),
  logs: (q: LogQuery) => impl.logs(q),
  log: (logId: string) => impl.log(logId),
};
