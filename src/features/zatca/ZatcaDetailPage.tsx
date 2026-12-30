import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { RefreshCw, Send, Settings2 } from 'lucide-react';
import { Alert, Badge, Button, Drawer, EmptyState, KpiCard, PageHeader, Pagination, SearchInput, Select, SkeletonTable, Tabs } from '@/components/ui';
import { ZatcaQr } from '@/components/ui/ZatcaQr';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

const formatDateTime = (v: string) => formatDate(v, { language: document.documentElement.lang === 'ar' ? 'ar' : 'en', withTime: true });
import { ROUTES } from '@/routes/paths';
import { zatcaSetupService } from '@/services/zatcaSetupService';
import type { ZatcaDocument, ZatcaDocumentDetail, ZatcaLog, ZatcaOverview, ZatcaPage } from '@/types/zatca';
import { CodeBlock, DocStatusBadge, Pipeline, SideBadge, pretty, useZatcaStatus } from './shared';
import { messageOf } from './ZatcaSetupPage';

const SENDABLE = new Set(['queued', 'retrying', 'unsigned', 'rejected', 'blocked']);

/**
 * ZATCA Detail: every signed invoice and credit note with where it stands (signed → waiting → sent → ZATCA's
 * answer), where it stopped and whose side the problem is on, a send button, and the full log of every call.
 */
export default function ZatcaDetailPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'log' ? 'log' : 'invoices';
  const status = useZatcaStatus();
  const [overview, setOverview] = useState<ZatcaOverview | null>(null);
  useEffect(() => { zatcaSetupService.overview().then(setOverview).catch(() => undefined); }, []);
  const branchName = useCallback((id: string | null) => {
    const b = overview?.branches.find((x) => x.branchId === id);
    return (b ? (b.nameEn || b.code || id) : id) ?? '—';
  }, [overview]);

  return (
    <div className="space-y-5" data-testid="zatca-detail">
      <PageHeader
        eyebrow={t('zatca2.eyebrow')}
        title={t('nav.zatcaLog')}
        description={t('zatca2.detail.description')}
        actions={<Button variant="outline" leadingIcon={<Settings2 className="h-4 w-4" />} onClick={() => navigate(ROUTES.zatca)}>{t('nav.zatca')}</Button>}
      />
      {status && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="zatca-kpis">
          <KpiCard label={t('zatca2.detail.kpiWaiting')} value={String(status.pending)} />
          <KpiCard label={t('zatca2.detail.kpiAttention')} value={String(status.rejected + status.blocked + status.unsigned)} />
          <KpiCard label={t('zatca2.detail.kpiDone')} value={String(status.reported)} />
          <KpiCard label={t('zatca2.detail.kpiOldest')} value={status.oldestPendingHours == null ? '—' : t('zatca2.detail.hours', { n: status.oldestPendingHours })} />
        </div>
      )}
      {status && status.oldestPendingHours != null && status.oldestPendingHours >= 20 && (
        <Alert tone="danger" title={t('zatca2.detail.overdueTitle')}>{t('zatca2.detail.overdueBody')}</Alert>
      )}
      <Tabs items={[{ value: 'invoices', label: t('zatca2.detail.tabInvoices') }, { value: 'log', label: t('zatca2.detail.tabLog') }]} value={tab}
        onChange={(v) => { const next = new URLSearchParams(params); next.set('tab', v); setParams(next, { replace: true }); }} />
      {tab === 'invoices'
        ? <InvoicesTab overview={overview} branchName={branchName} initialBranch={params.get('branch')} />
        : <LogTab overview={overview} branchName={branchName} />}
    </div>
  );
}

/* ------------------------------------------------------------------ invoices */

function InvoicesTab({ overview, branchName, initialBranch }: { overview: ZatcaOverview | null; branchName: (id: string | null) => string; initialBranch: string | null }) {
  const { t, language } = useTranslation();
  const toast = useToast();
  const { can } = useSession();
  const canManage = can('zatca.manage');
  const [branch, setBranch] = useState(initialBranch ?? '');
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search, 300);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ZatcaPage<ZatcaDocument> | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setData(await zatcaSetupService.documents({ branchId: branch || null, status: group || undefined, search: debounced || undefined, page })); }
    catch (e) { toast.error(t('zatca2.detail.loadFailed'), messageOf(e)); }
  }, [branch, group, debounced, page, toast, t]);
  useEffect(() => { void load(); }, [load]);
  /* Waiting documents change on their own (the server sends them): refresh while any is in flight. */
  useEffect(() => {
    if (!data?.items.some((d) => d.status === 'queued' || d.status === 'sending')) return;
    const timer = window.setTimeout(() => void load(), 4000);
    return () => window.clearTimeout(timer);
  }, [data, load]);

  async function send(d: ZatcaDocument) {
    setSending(d.docId);
    try {
      const r = await zatcaSetupService.send(d.docId);
      if (r.status === 'reported' || r.status === 'cleared') toast.success(t('zatca2.detail.sentOk', { no: d.docNo }));
      else if (r.status === 'warning') toast.warning(t('zatca2.detail.sentWarning', { no: d.docNo }), (language === 'ar' ? r.messageAr : r.messageEn) ?? undefined);
      else toast.error(t('zatca2.detail.sentNot', { no: d.docNo }), (language === 'ar' ? r.messageAr : r.messageEn) ?? undefined);
      await load();
    } catch (e) { toast.error(t('zatca2.detail.sentNot', { no: d.docNo }), messageOf(e)); }
    finally { setSending(null); }
  }

  async function sendAll() {
    setSending('all');
    try {
      const r = await zatcaSetupService.sendAll(branch || null);
      const ok = r.items.filter((d) => ['reported', 'cleared', 'warning'].includes(d.status)).length;
      toast.success(t('zatca2.detail.sentAll', { ok, total: r.sent }));
      await load();
    } catch (e) { toast.error(t('zatca2.detail.loadFailed'), messageOf(e)); }
    finally { setSending(null); }
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs variant="pill" value={group} onChange={(v) => { setGroup(v); setPage(1); }} items={[
          { value: '', label: t('zatca2.detail.all') }, { value: 'attention', label: t('zatca2.detail.attention') },
          { value: 'waiting', label: t('zatca2.detail.waiting') }, { value: 'done', label: t('zatca2.detail.done') },
        ]} />
        <div className="w-44">
          <Select value={branch} onChange={(v) => { setBranch(v); setPage(1); }} placeholder={t('zatca2.detail.allBranches')}
            options={[{ value: '', label: t('zatca2.detail.allBranches') }, ...(overview?.branches ?? []).map((b) => ({ value: b.branchId, label: b.nameEn || b.code || b.branchId }))]} />
        </div>
        <div className="w-48"><SearchInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} onClear={() => setSearch('')} placeholder={t('zatca2.detail.search')} /></div>
        <span className="ms-auto flex gap-2">
          <Button variant="ghost" size="sm" leadingIcon={<RefreshCw className="h-4 w-4" />} onClick={() => void load()}>{t('zatca2.detail.refresh')}</Button>
          {canManage && <Button size="sm" leadingIcon={<Send className="h-4 w-4" />} loading={sending === 'all'} onClick={sendAll} data-testid="zatca-send-all">{t('zatca2.detail.sendAll')}</Button>}
        </span>
      </div>

      {!data ? <SkeletonTable rows={6} /> : data.items.length === 0 ? (
        /* NQA-24: an empty filter says what it means ("nothing needs attention"); "connect a branch" only when nothing was ever sent. */
        group || debounced.trim() || branch
          ? <EmptyState title={t(group ? (`zatca2.detail.emptyGroup.${group}` as TranslationKey) : 'zatca2.detail.emptyFilter')} description={t('zatca2.detail.emptyFilterBody')} />
          : <EmptyState title={t('zatca2.detail.emptyTitle')} description={t('zatca2.detail.emptyBody')} />
      ) : (
        <div className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-200 bg-surface" data-testid="zatca-docs">
          <div className="hidden grid-cols-[minmax(0,1.1fr)_minmax(0,0.7fr)_6.5rem_10rem_minmax(0,2fr)_6rem] gap-3 bg-ink-50 px-4 py-2 text-2xs font-semibold uppercase tracking-wide text-ink-500 lg:grid">
            <span>{t('zatca2.detail.colDoc')}</span><span>{t('zatca2.detail.colBranch')}</span><span>{t('zatca2.detail.colWhere')}</span>
            <span>{t('zatca2.detail.colStatus')}</span><span>{t('zatca2.detail.colMessage')}</span><span />
          </div>
          {data.items.map((d) => (
            <div key={d.docId} role="button" tabIndex={0} onClick={() => setOpen(d.docId)} onKeyDown={(e) => e.key === 'Enter' && setOpen(d.docId)}
              className={cn('grid cursor-pointer gap-2 px-4 py-3 hover:bg-ink-50/60 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.7fr)_6.5rem_10rem_minmax(0,2fr)_6rem] lg:items-center lg:gap-3',
                d.overdue && 'bg-danger-50/40')} data-testid="zatca-doc-row" data-status={d.status} data-doc={d.docNo}>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink-900">
                  {t(d.docType === 'invoice' ? 'zatca2.detail.invoice' : 'zatca2.detail.creditNote')} <span className="numeric">#{d.docNo}</span>
                </p>
                <p className="text-2xs text-ink-500">{formatDateTime(d.issuedAtUtc)} · {t(`zatca2.kind.${d.invoiceKind ?? 'simplified'}` as TranslationKey)}{d.icv ? ` · ICV ${d.icv}` : ''}</p>
              </div>
              <p className="truncate text-xs text-ink-700">{branchName(d.branchId)}</p>
              <Pipeline doc={d} />
              <div><DocStatusBadge status={d.status} /></div>
              <div className="min-w-0 space-y-1">
                {d.side && <SideBadge side={d.side} />}
                <p className="line-clamp-2 text-xs text-ink-700" data-testid="zatca-doc-message">{language === 'ar' ? d.messageAr : d.messageEn}</p>
                {d.status === 'retrying' && d.nextAttemptAtUtc && <p className="text-2xs text-ink-500">{t('zatca2.detail.nextTry', { at: formatDateTime(d.nextAttemptAtUtc), n: d.attempts })}</p>}
                {d.overdue && <p className="text-2xs font-semibold text-danger-700">{t('zatca2.detail.overdueRow')}</p>}
              </div>
              <div onClick={(e) => e.stopPropagation()}>
                {canManage && SENDABLE.has(d.status) && (
                  <Button size="sm" variant={d.status === 'rejected' || d.status === 'blocked' ? 'outline' : 'primary'} loading={sending === d.docId}
                    leadingIcon={<Send className="h-3.5 w-3.5" />} onClick={() => send(d)} data-testid="zatca-send">{t('zatca2.detail.send')}</Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {data && data.total > data.pageSize && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
      <DocDrawer docId={open} onClose={() => setOpen(null)} branchName={branchName} onSend={async (d) => { await send(d); }} />
    </section>
  );
}

function DocDrawer({ docId, onClose, branchName, onSend }: { docId: string | null; onClose: () => void; branchName: (id: string | null) => string; onSend: (d: ZatcaDocument) => Promise<void> }) {
  const { t, language } = useTranslation();
  const { can } = useSession();
  const [detail, setDetail] = useState<ZatcaDocumentDetail | null>(null);
  const [log, setLog] = useState<string | null>(null);
  useEffect(() => {
    setDetail(null);
    if (docId) zatcaSetupService.document(docId).then(setDetail).catch(() => undefined);
  }, [docId]);
  const d = detail?.document;
  const times = d ? [d.signedAtUtc, d.signedAtUtc, d.sentAtUtc, d.answeredAtUtc] : [];
  return (
    <Drawer open={Boolean(docId)} onClose={onClose} size="lg" title={d ? `${t(d.docType === 'invoice' ? 'zatca2.detail.invoice' : 'zatca2.detail.creditNote')} #${d.docNo}` : t('zatca2.detail.loading')}
      description={d ? `${branchName(d.branchId)} · ${t(`zatca2.kind.${d.invoiceKind ?? 'simplified'}` as TranslationKey)} · ${d.environment ? t(`zatca2.env.${d.environment}` as TranslationKey) : ''}` : undefined}
      footer={d && can('zatca.manage') && SENDABLE.has(d.status) ? (
        <Button leadingIcon={<Send className="h-4 w-4" />} onClick={async () => { await onSend(d); setDetail(await zatcaSetupService.document(d.docId)); }} data-testid="zatca-drawer-send">{t('zatca2.detail.sendNow')}</Button>
      ) : undefined}>
      {!d ? <SkeletonTable rows={4} /> : (
        <div className="space-y-5 text-sm" data-testid="zatca-doc-drawer">
          <div className="space-y-2">
            <Pipeline doc={d} labels />
            <div className="grid grid-cols-4 text-center text-2xs text-ink-500 numeric">{times.map((x, i) => <span key={i}>{x ? new Date(x).toLocaleTimeString(language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'}</span>)}</div>
          </div>
          <div className={cn('space-y-2 rounded-xl border p-3', d.side ? 'border-danger-200 bg-danger-50/50' : 'border-ink-200 bg-ink-50/40')}>
            <div className="flex flex-wrap items-center gap-2"><DocStatusBadge status={d.status} />{d.side && <SideBadge side={d.side} withHint />}</div>
            <p className="text-ink-800">{language === 'ar' ? d.messageAr : d.messageEn}</p>
            {d.side && <p className="text-xs text-ink-600">{t(`zatca2.whatToDo.${d.side}` as TranslationKey)}</p>}
            {(d.errors ?? []).length > 0 && <ul className="list-disc space-y-0.5 ps-5 text-xs text-danger-800">{d.errors!.map((e, i) => <li key={i} dir="ltr">{e}</li>)}</ul>}
            {(d.warnings ?? []).length > 0 && <ul className="list-disc space-y-0.5 ps-5 text-xs text-warning-800">{d.warnings!.map((e, i) => <li key={i} dir="ltr">{e}</li>)}</ul>}
          </div>
          {detail.qr && (
            <div className="flex flex-wrap items-start gap-4 rounded-xl border border-ink-200 p-3">
              <ZatcaQr payload={detail.qr} size={120} />
              {detail.qrFields && (
                <dl className="grid flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                  <dt className="text-ink-500">{t('zatca2.qr.phase')}</dt><dd><Badge tone={detail.qrFields.phase === 2 ? 'success' : 'warning'}>{t(detail.qrFields.phase === 2 ? 'zatca2.qr.phase2' : 'zatca2.qr.phase1')}</Badge></dd>
                  <dt className="text-ink-500">{t('zatca2.qr.seller')}</dt><dd>{detail.qrFields.seller}</dd>
                  <dt className="text-ink-500">{t('zatca2.fields.vatNumber')}</dt><dd className="numeric">{detail.qrFields.vatNumber}</dd>
                  <dt className="text-ink-500">{t('zatca2.qr.time')}</dt><dd className="numeric" dir="ltr">{detail.qrFields.timestamp}</dd>
                  <dt className="text-ink-500">{t('zatca2.qr.total')}</dt><dd className="numeric">{detail.qrFields.total}</dd>
                  <dt className="text-ink-500">{t('zatca2.qr.vat')}</dt><dd className="numeric">{detail.qrFields.vat}</dd>
                  <dt className="text-ink-500">{t('zatca2.qr.signed')}</dt><dd>{detail.qrFields.hasSignature && detail.qrFields.hasPublicKey ? '✓' : '✗'}</dd>
                </dl>
              )}
            </div>
          )}
          {detail.logs.length > 0 && (
            <div className="space-y-2">
              <p className="font-semibold text-ink-900">{t('zatca2.detail.timeline')}</p>
              <ol className="space-y-1.5 border-s-2 border-ink-200 ps-3">
                {detail.logs.map((l) => (
                  <li key={l.logId}>
                    <button type="button" className="text-start text-xs hover:underline" onClick={() => setLog(l.logId)}>
                      <span className={cn('font-semibold', l.outcome === 'error' ? 'text-danger-700' : l.outcome === 'warning' ? 'text-warning-700' : 'text-success-700')}>
                        {t(`zatca2.action.${l.action}` as TranslationKey)}{l.httpStatus ? ` · HTTP ${l.httpStatus}` : ''}
                      </span>{' '}
                      <span className="text-ink-500">{formatDateTime(l.atUtc)}</span>
                      <span className="block text-ink-700">{language === 'ar' ? l.messageAr : l.messageEn}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {detail.xml && <CodeBlock text={detail.xml} name={`${d.docType}-${d.docNo}.xml`} />}
          {detail.clearedXml && <CodeBlock text={detail.clearedXml} name={`${d.docType}-${d.docNo}-cleared.xml`} />}
          {d.uuid && <p className="font-mono text-2xs text-ink-500" dir="ltr">UUID {d.uuid} · hash {d.hash}</p>}
        </div>
      )}
      <LogDrawer logId={log} onClose={() => setLog(null)} />
    </Drawer>
  );
}

/* ------------------------------------------------------------------ activity log */

function LogTab({ overview, branchName }: { overview: ZatcaOverview | null; branchName: (id: string | null) => string }) {
  const { t, language } = useTranslation();
  const [outcome, setOutcome] = useState('');
  const [action, setAction] = useState('');
  const [branch, setBranch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ZatcaPage<ZatcaLog> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    setData(await zatcaSetupService.logs({ outcome: outcome || undefined, action: action || undefined, branchId: branch || null, page }).catch(() => ({ total: 0, page: 1, pageSize: 50, items: [] })));
  }, [outcome, action, branch, page]);
  useEffect(() => { void load(); }, [load]);
  const actions = useMemo(() => ['csid', 'check', 'production', 'report', 'clear', 'test', 'sign', 'setup'], []);
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs variant="pill" value={outcome} onChange={(v) => { setOutcome(v); setPage(1); }} items={[
          { value: '', label: t('zatca2.detail.all') }, { value: 'error', label: t('zatca2.log.errors') }, { value: 'warning', label: t('zatca2.log.warnings') }, { value: 'ok', label: t('zatca2.log.ok') },
        ]} />
        <div className="w-48"><Select value={action} onChange={(v) => { setAction(v); setPage(1); }} placeholder={t('zatca2.log.allActions')}
          options={[{ value: '', label: t('zatca2.log.allActions') }, ...actions.map((a) => ({ value: a, label: t(`zatca2.action.${a}` as TranslationKey) }))]} /></div>
        <div className="w-44"><Select value={branch} onChange={(v) => { setBranch(v); setPage(1); }} placeholder={t('zatca2.detail.allBranches')}
          options={[{ value: '', label: t('zatca2.detail.allBranches') }, ...(overview?.branches ?? []).map((b) => ({ value: b.branchId, label: b.nameEn || b.code || b.branchId }))]} /></div>
        <Button variant="ghost" size="sm" className="ms-auto" leadingIcon={<RefreshCw className="h-4 w-4" />} onClick={() => void load()}>{t('zatca2.detail.refresh')}</Button>
      </div>
      {!data ? <SkeletonTable rows={6} /> : data.items.length === 0 ? <EmptyState title={t('zatca2.log.emptyTitle')} description={t('zatca2.log.emptyBody')} /> : (
        <div className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-200 bg-surface" data-testid="zatca-logs">
          {data.items.map((l) => (
            <button key={l.logId} type="button" onClick={() => setOpen(l.logId)} className="grid w-full gap-1 px-4 py-2.5 text-start hover:bg-ink-50/60 sm:grid-cols-[9rem_10rem_minmax(0,1fr)_auto] sm:items-center sm:gap-3" data-testid="zatca-log-row" data-outcome={l.outcome}>
              <span className="text-2xs text-ink-500">{formatDateTime(l.atUtc)}</span>
              <span className="text-xs font-semibold text-ink-800">{t(`zatca2.action.${l.action}` as TranslationKey)}{l.docRef ? <span className="block font-normal text-ink-500">{l.docRef}</span> : null}</span>
              <span className="min-w-0 text-xs text-ink-700">
                {l.side && <span className="me-1.5"><SideBadge side={l.side} /></span>}
                {language === 'ar' ? l.messageAr : l.messageEn}
                <span className="block text-2xs text-ink-400">{branchName(l.branchId)}{l.actor ? ` · ${l.actor}` : ''}</span>
              </span>
              <span className="flex items-center gap-2">
                {l.httpStatus != null && <span className="numeric text-2xs text-ink-500">HTTP {l.httpStatus}{l.durationMs != null ? ` · ${l.durationMs} ms` : ''}</span>}
                <Badge tone={l.outcome === 'ok' ? 'success' : l.outcome === 'warning' ? 'warning' : 'danger'}>{t(`zatca2.log.outcome.${l.outcome}` as TranslationKey)}</Badge>
              </span>
            </button>
          ))}
        </div>
      )}
      {data && data.total > data.pageSize && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
      <LogDrawer logId={open} onClose={() => setOpen(null)} />
    </section>
  );
}

function LogDrawer({ logId, onClose }: { logId: string | null; onClose: () => void }) {
  const { t, language } = useTranslation();
  const [entry, setEntry] = useState<{ entry: ZatcaLog; request: string | null; response: string | null } | null>(null);
  useEffect(() => { setEntry(null); if (logId) zatcaSetupService.log(logId).then(setEntry).catch(() => undefined); }, [logId]);
  const l = entry?.entry;
  return (
    <Drawer open={Boolean(logId)} onClose={onClose} size="lg" title={l ? `${t(`zatca2.action.${l.action}` as TranslationKey)}${l.docRef ? ` · ${l.docRef}` : ''}` : t('zatca2.detail.loading')}
      description={l ? `${formatDateTime(l.atUtc)}${l.httpStatus != null ? ` · HTTP ${l.httpStatus}` : ''}${l.durationMs != null ? ` · ${l.durationMs} ms` : ''}${l.actor ? ` · ${l.actor}` : ''}` : undefined}>
      {!entry || !l ? <SkeletonTable rows={4} /> : (
        <div className="space-y-4 text-sm" data-testid="zatca-log-drawer">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={l.outcome === 'ok' ? 'success' : l.outcome === 'warning' ? 'warning' : 'danger'}>{t(`zatca2.log.outcome.${l.outcome}` as TranslationKey)}</Badge>
            {l.side && <SideBadge side={l.side} withHint />}
          </div>
          <p className="text-ink-800">{language === 'ar' ? l.messageAr : l.messageEn}</p>
          {l.url && <p className="break-all font-mono text-2xs text-ink-500" dir="ltr">{l.method} {l.url}</p>}
          {entry.request && <div><p className="mb-1 text-xs font-semibold text-ink-700">{t('zatca2.log.request')}</p><CodeBlock text={pretty(entry.request)} name={`zatca-${l.logId}-request.txt`} /></div>}
          {entry.response && <div><p className="mb-1 text-xs font-semibold text-ink-700">{t('zatca2.log.response')}</p><CodeBlock text={pretty(entry.response)} name={`zatca-${l.logId}-response.txt`} /></div>}
        </div>
      )}
    </Drawer>
  );
}
