import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3, CalendarClock, Copy, Download, Eye, LayoutGrid, List, Pause, Pencil, Play, Plus, Power, RotateCcw, Send, Trash2,
} from 'lucide-react';
import {
  Badge, Button, Card, CardBody, ConfirmModal, EmptyState, LoadingState, Modal, PageHeader, Pagination, RefreshButton, SearchInput, Select,
  Table, TableBody, TableCell, TableEmptyRow, TableHead, TableHeaderCell, TableRow, Tabs,
} from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useToast } from '@/contexts/ToastContext';
import { useSession } from '@/contexts/SessionContext';
import {
  reportService, type AuditItem, type CustomReport, type ReportCatalog, type ReportRun, type Schedule,
} from '@/services/reportService';
import { ScheduleDialog, type ScheduleTarget } from './ScheduleDialog';
import { ServerOnly } from './ServerOnly';

type Tab = 'all' | 'generic' | 'custom' | 'scheduled' | 'history' | 'audit';
const TABS: Tab[] = ['all', 'generic', 'custom', 'scheduled', 'history', 'audit'];

function when(iso?: string | null, lang = 'en'): string {
  if (!iso) return '—';
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  return d.toLocaleString(lang === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Reports: all, generic, custom, scheduled, history (and the reports audit for those allowed). */
export default function ReportsPage() {
  const { t, language } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const { can } = useSession();
  const segment = location.pathname.split('/')[2] as Tab | undefined;
  const tab: Tab = segment && TABS.includes(segment) ? segment : 'all';
  const [catalog, setCatalog] = useState<ReportCatalog | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!reportService.available) return;
    reportService.catalog(language).then(setCatalog).catch((e: Error) => setProblem(e.message));
  }, [language]);

  if (!reportService.available) return <ServerOnly />;
  const allowed = (p: string) => catalog?.can.includes(p) ?? can(p as never);
  const tabs = TABS.filter((x) => (x === 'history' ? allowed('reports.history') : x === 'audit' ? allowed('reports.audit') : true))
    .map((x) => ({ value: x, label: t(`rpt.tabs.${x}` as TranslationKey) }));

  return (
    <div className="space-y-4" data-testid="reports-page">
      <PageHeader
        title={t('rpt.title')}
        description={t('rpt.description')}
        actions={(allowed('reports.custom_create') || allowed('reports.custom_manage')) && (
          <Button leadingIcon={<Plus className="h-4 w-4" />} onClick={() => navigate('/reports/custom/new')} data-testid="reports-new">{t('rpt.b.newTitle')}</Button>
        )}
      />
      <Tabs items={tabs} value={tab} onChange={(v) => navigate(v === 'all' ? '/reports' : `/reports/${v}`)} aria-label={t('rpt.title')} />
      {problem && <EmptyState title={problem} />}
      {!catalog && !problem && <LoadingState />}
      {catalog && (tab === 'all' || tab === 'generic') && <CatalogView catalog={catalog} withCustom={tab === 'all'} />}
      {catalog && tab === 'custom' && <CustomView catalog={catalog} />}
      {catalog && tab === 'scheduled' && <ScheduledView catalog={catalog} />}
      {catalog && tab === 'history' && <HistoryView />}
      {catalog && tab === 'audit' && <AuditView />}
    </div>
  );
}

function CatalogView({ catalog, withCustom }: { catalog: ReportCatalog; withCustom: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [custom, setCustom] = useState<CustomReport[]>([]);
  const [target, setTarget] = useState<ScheduleTarget | null>(null);
  const canSchedule = catalog.can.includes('reports.schedule');
  /* Cards or a compact list; the choice is remembered on this device. */
  const [view, setView] = useState<'cards' | 'list'>(() => {
    try { return localStorage.getItem('reports.view') === 'list' ? 'list' : 'cards'; } catch { return 'cards'; }
  });
  const chooseView = (v: 'cards' | 'list') => { setView(v); try { localStorage.setItem('reports.view', v); } catch { /* private mode */ } };

  useEffect(() => {
    if (withCustom) reportService.customList().then(setCustom).catch(() => setCustom([]));
  }, [withCustom]);

  const q = search.trim().toLowerCase();
  const reports = catalog.reports.filter((r) => (!category || r.category === category) && (!q || `${r.name} ${r.about}`.toLowerCase().includes(q)));
  const customs = custom.filter((r) => r.enabled && (!q || r.name.toLowerCase().includes(q)));

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row">
        <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} onClear={() => setSearch('')} placeholder={t('rpt.search')} className="sm:max-w-sm" />
        <Select value={category} onChange={setCategory} isClearable placeholder={t('rpt.allCategories')} className="sm:w-72"
          options={catalog.categories.map((c) => ({ value: c.key, label: c.name }))} />
        <div className="inline-flex self-start rounded-md border border-ink-200 bg-surface p-0.5 sm:ms-auto" role="group" aria-label={t('rpt.view')}>
          {(['cards', 'list'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => chooseView(v)} data-testid={`view-${v}`}
              className={`inline-flex h-8 items-center gap-1.5 rounded px-3 text-sm font-medium ${view === v ? 'bg-brand-50 text-brand-700' : 'text-ink-500 hover:text-ink-800'}`}>
              {v === 'cards' ? <LayoutGrid className="h-4 w-4" /> : <List className="h-4 w-4" />}
              {t(v === 'cards' ? 'rpt.viewCards' : 'rpt.viewList')}
            </button>
          ))}
        </div>
      </div>
      {view === 'list' && (reports.length > 0 || customs.length > 0) && (
        <Card>
          <Table data-testid="reports-list">
            <TableHead>
              <tr>
                <TableHeaderCell>{t('rpt.col.name')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.category')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.shows')}</TableHeaderCell>
                <TableHeaderCell align="end">{t('rpt.col.actions')}</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {reports.map((r) => (
                <TableRow key={r.key} data-testid={`report-line-${r.key}`}>
                  <TableCell><div className="font-medium text-ink-900">{r.name}</div><div className="text-xs text-ink-500">{r.about}</div></TableCell>
                  <TableCell className="text-sm">{catalog.categories.find((c) => c.key === r.category)?.name}</TableCell>
                  <TableCell className="max-w-sm text-xs text-ink-500">{r.shows}</TableCell>
                  <TableCell align="end">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" disabled={!r.allowed} title={r.allowed ? undefined : t('rpt.noAccess')} leadingIcon={<Play className="h-3.5 w-3.5" />} onClick={() => navigate(`/reports/run/generic/${r.key}`)}>{t('rpt.open')}</Button>
                      {canSchedule && r.allowed && <Button size="sm" variant="ghost" leadingIcon={<CalendarClock className="h-3.5 w-3.5" />} onClick={() => setTarget({ kind: 'generic', key: r.key, name: r.name })}>{t('rpt.schedule')}</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {withCustom && customs.map((r) => (
                <TableRow key={`c${r.id}`}>
                  <TableCell><div className="font-medium text-ink-900">{r.name}</div>{r.description && <div className="text-xs text-ink-500">{r.description}</div>}</TableCell>
                  <TableCell className="text-sm">{t('rpt.tabs.custom')}</TableCell>
                  <TableCell />
                  <TableCell align="end"><Button size="sm" leadingIcon={<Play className="h-3.5 w-3.5" />} onClick={() => navigate(`/reports/run/custom/${r.id}`)}>{t('rpt.open')}</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {view === 'cards' && catalog.categories.filter((c) => !category || c.key === category).map((c) => {
        const list = reports.filter((r) => r.category === c.key);
        if (!list.length) return null;
        return (
          <section key={c.key} className="space-y-2" data-testid={`category-${c.key}`}>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-500">{c.name}</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((r) => (
                <Card key={r.key} className="flex flex-col" data-testid={`report-card-${r.key}`}>
                  <CardBody className="flex flex-1 flex-col gap-2">
                    <div className="flex items-start gap-2">
                      <BarChart3 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                      <h3 className="font-semibold text-ink-900">{r.name}</h3>
                    </div>
                    <p className="text-sm text-ink-600">{r.about}</p>
                    <p className="text-xs text-ink-500">{t('rpt.shows')}: {r.shows}</p>
                    {r.quickFilters.length > 0 && <p className="text-xs text-ink-500">{t('rpt.filters')}: {r.quickFilters.map((f) => f.label).join(' · ')}</p>}
                    <div className="mt-auto flex flex-wrap gap-2 pt-2">
                      <Button size="sm" disabled={!r.allowed} title={r.allowed ? undefined : t('rpt.noAccess')} leadingIcon={<Play className="h-3.5 w-3.5" />}
                        onClick={() => navigate(`/reports/run/generic/${r.key}`)} data-testid={`run-${r.key}`}>{t('rpt.open')}</Button>
                      {canSchedule && r.allowed && (
                        <Button size="sm" variant="ghost" leadingIcon={<CalendarClock className="h-3.5 w-3.5" />} onClick={() => setTarget({ kind: 'generic', key: r.key, name: r.name })}>{t('rpt.schedule')}</Button>
                      )}
                    </div>
                  </CardBody>
                </Card>
              ))}
            </div>
          </section>
        );
      })}
      {view === 'cards' && withCustom && customs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-500">{t('rpt.tabs.custom')}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {customs.map((r) => (
              <Card key={r.id}>
                <CardBody className="flex flex-col gap-2">
                  <h3 className="font-semibold text-ink-900">{r.name}</h3>
                  {r.description && <p className="text-sm text-ink-600">{r.description}</p>}
                  <div className="flex gap-2 pt-1">
                    <Button size="sm" leadingIcon={<Play className="h-3.5 w-3.5" />} onClick={() => navigate(`/reports/run/custom/${r.id}`)}>{t('rpt.open')}</Button>
                  </div>
                </CardBody>
              </Card>
            ))}
          </div>
        </section>
      )}
      {!reports.length && !customs.length && <EmptyState title={t('rpt.nothingFound')} size="sm" />}
      <ScheduleDialog open={!!target} onClose={() => setTarget(null)} target={target} periods={catalog.periods} timeZones={catalog.timeZones}
        onSaved={() => navigate('/reports/scheduled')} />
    </div>
  );
}

function CustomView({ catalog }: { catalog: ReportCatalog }) {
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const { user } = useSession();
  const { success, error: showError } = useToast();
  const [rows, setRows] = useState<CustomReport[] | null>(null);
  const [target, setTarget] = useState<ScheduleTarget | null>(null);
  const [deleting, setDeleting] = useState<CustomReport | null>(null);
  const manage = catalog.can.includes('reports.custom_manage');
  const create = catalog.can.includes('reports.custom_create') || manage;
  const mine = (r: CustomReport) => manage || (create && (r.createdBy ?? '').toLowerCase() === (user?.username ?? '').toLowerCase());

  const load = useCallback(() => reportService.customList().then(setRows).catch((e: Error) => { showError(t('rpt.loadFailed'), e.message); setRows([]); }), [showError, t]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); success(done); await load(); } catch (e) { showError(t('rpt.actionFailed'), (e as Error).message); }
  };

  if (!rows) return <LoadingState />;
  return (
    <Card>
      <Table>
        <TableHead>
          <tr>
            <TableHeaderCell>{t('rpt.col.name')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.source')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.status')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.updated')}</TableHeaderCell>
            <TableHeaderCell align="end">{t('rpt.col.actions')}</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {rows.length === 0 && <TableEmptyRow colSpan={5}>{t('rpt.noCustom')}</TableEmptyRow>}
          {rows.map((r) => (
            <TableRow key={r.id} data-testid={`custom-row-${r.id}`}>
              <TableCell><div className="font-medium text-ink-900">{r.name}</div>{r.description && <div className="text-xs text-ink-500">{r.description}</div>}</TableCell>
              <TableCell>{r.source}</TableCell>
              <TableCell>{r.enabled ? <Badge tone="success">{t('rpt.enabled')}</Badge> : <Badge tone="neutral">{t('rpt.disabled')}</Badge>}</TableCell>
              <TableCell className="text-xs text-ink-500">{when(r.updatedAt, language)}<br />{r.updatedBy}</TableCell>
              <TableCell align="end">
                <div className="flex flex-wrap justify-end gap-1">
                  <Button size="sm" variant="ghost" disabled={!r.enabled} leadingIcon={<Play className="h-3.5 w-3.5" />} onClick={() => navigate(`/reports/run/custom/${r.id}`)}>{t('rpt.run')}</Button>
                  {mine(r) && <Button size="sm" variant="ghost" leadingIcon={<Pencil className="h-3.5 w-3.5" />} onClick={() => navigate(`/reports/custom/${r.id}`)}>{t('common.edit')}</Button>}
                  {create && <Button size="sm" variant="ghost" leadingIcon={<Copy className="h-3.5 w-3.5" />} onClick={() => act(() => reportService.customDuplicate(r.id), t('rpt.duplicated'))}>{t('rpt.duplicate')}</Button>}
                  {catalog.can.includes('reports.schedule') && r.enabled && (
                    <Button size="sm" variant="ghost" leadingIcon={<CalendarClock className="h-3.5 w-3.5" />} onClick={() => setTarget({ kind: 'custom', key: String(r.id), name: r.name })}>{t('rpt.schedule')}</Button>
                  )}
                  {mine(r) && (
                    <Button size="sm" variant="ghost" leadingIcon={<Power className="h-3.5 w-3.5" />} data-testid={`custom-toggle-${r.id}`}
                      onClick={() => act(() => reportService.customEnabled(r.id, !r.enabled), r.enabled ? t('rpt.disabledDone') : t('rpt.enabledDone'))}>
                      {r.enabled ? t('rpt.disable') : t('rpt.enable')}
                    </Button>
                  )}
                  {mine(r) && <Button size="sm" variant="ghost" leadingIcon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setDeleting(r)}>{t('common.delete')}</Button>}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ScheduleDialog open={!!target} onClose={() => setTarget(null)} target={target} periods={catalog.periods} timeZones={catalog.timeZones}
        onSaved={() => navigate('/reports/scheduled')} />
      <ConfirmModal
        open={!!deleting}
        onCancel={() => setDeleting(null)}
        title={t('rpt.deleteTitle')}
        description={t('rpt.deleteBody', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')}
        variant="danger"
        onConfirm={async () => { if (deleting) await act(() => reportService.customDelete(deleting.id), t('rpt.deleted')); setDeleting(null); }}
      />
    </Card>
  );
}

function ScheduledView({ catalog }: { catalog: ReportCatalog }) {
  const { t, language } = useTranslation();
  const { user } = useSession();
  const { success, error: showError } = useToast();
  const [rows, setRows] = useState<Schedule[] | null>(null);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const [running, setRunning] = useState<number | null>(null);
  const canSchedule = catalog.can.includes('reports.schedule');
  const manage = catalog.can.includes('reports.custom_manage');
  const mine = (s: Schedule) => canSchedule && (manage || (s.owner ?? '').toLowerCase() === (user?.username ?? '').toLowerCase());
  const reportName = useCallback((s: Schedule) => (s.reportKind === 'generic' ? catalog.reports.find((r) => r.key === s.reportKey)?.name : null) ?? s.name ?? '', [catalog]);

  const load = useCallback(() => reportService.schedules(language).then(setRows).catch((e: Error) => { showError(t('rpt.loadFailed'), e.message); setRows([]); }), [language, showError, t]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); success(done); await load(); } catch (e) { showError(t('rpt.actionFailed'), (e as Error).message); }
  };
  const runNow = async (s: Schedule) => {
    setRunning(s.id);
    try {
      const r = await reportService.scheduleRunNow(s.id);
      if (r.status === 'success') success(t('rpt.sch.ranNow', { n: r.rows }), r.emailStatus ? t(`rpt.email.${r.emailStatus}` as TranslationKey) : undefined);
      else showError(t('rpt.sch.runFailed'), r.error);
      await load();
    } catch (e) { showError(t('rpt.sch.runFailed'), (e as Error).message); } finally { setRunning(null); }
  };

  if (!rows) return <LoadingState />;
  const tone = (s: Schedule['status']) => (s === 'active' ? 'success' : s === 'paused' ? 'warning' : 'neutral');
  return (
    <Card>
      <div className="flex justify-end px-3 pt-3"><RefreshButton onRefresh={() => load()} /></div>
      <Table>
        <TableHead>
          <tr>
            <TableHeaderCell>{t('rpt.col.name')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.when')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.next')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.last')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.recipients')}</TableHeaderCell>
            <TableHeaderCell>{t('rpt.col.status')}</TableHeaderCell>
            <TableHeaderCell align="end">{t('rpt.col.actions')}</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {rows.length === 0 && <TableEmptyRow colSpan={7}>{t('rpt.noSchedules')}</TableEmptyRow>}
          {rows.map((s) => (
            <TableRow key={s.id} data-testid={`schedule-row-${s.id}`}>
              <TableCell><div className="font-medium text-ink-900">{s.name}</div><div className="text-xs text-ink-500">{reportName(s)} · {s.format.toUpperCase()}</div></TableCell>
              <TableCell className="text-sm">{s.describe}<div className="text-xs text-ink-500">{s.timeZone} · {t(`rpt.period.${s.period}` as TranslationKey)}</div></TableCell>
              <TableCell className="text-sm">{s.status === 'active' ? when(s.nextRunUtc, language) : '—'}</TableCell>
              <TableCell className="text-sm">{when(s.lastRunUtc, language)}{s.lastStatus && <div className="text-xs text-ink-500">{t(`rpt.last.${s.lastStatus}` as TranslationKey)}</div>}</TableCell>
              <TableCell className="text-xs" dir="ltr">{s.recipients.join(', ')}</TableCell>
              <TableCell><Badge tone={tone(s.status)}>{t(`rpt.sch.status.${s.status}` as TranslationKey)}</Badge></TableCell>
              <TableCell align="end">
                {mine(s) && (
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button size="sm" variant="ghost" leadingIcon={<Send className="h-3.5 w-3.5" />} loading={running === s.id} onClick={() => runNow(s)} data-testid={`schedule-run-${s.id}`}>{t('rpt.sch.runNow')}</Button>
                    <Button size="sm" variant="ghost" leadingIcon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(s)}>{t('common.edit')}</Button>
                    {s.status === 'active' && <Button size="sm" variant="ghost" leadingIcon={<Pause className="h-3.5 w-3.5" />} onClick={() => act(() => reportService.scheduleStatus(s.id, 'paused'), t('rpt.sch.paused'))} data-testid={`schedule-pause-${s.id}`}>{t('rpt.sch.pause')}</Button>}
                    {s.status !== 'active' && <Button size="sm" variant="ghost" leadingIcon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => act(() => reportService.scheduleStatus(s.id, 'active'), t('rpt.sch.resumed'))} data-testid={`schedule-resume-${s.id}`}>{t('rpt.sch.resume')}</Button>}
                    {s.status !== 'disabled' && <Button size="sm" variant="ghost" leadingIcon={<Power className="h-3.5 w-3.5" />} onClick={() => act(() => reportService.scheduleStatus(s.id, 'disabled'), t('rpt.sch.disabledDone'))}>{t('rpt.disable')}</Button>}
                    <Button size="sm" variant="ghost" leadingIcon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setDeleting(s)}>{t('common.delete')}</Button>
                  </div>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ScheduleDialog open={!!editing} onClose={() => setEditing(null)} existing={editing}
        target={editing ? { kind: editing.reportKind, key: editing.reportKey, name: reportName(editing) } : null}
        periods={catalog.periods} timeZones={catalog.timeZones} onSaved={() => void load()} />
      <ConfirmModal open={!!deleting} onCancel={() => setDeleting(null)} title={t('rpt.sch.deleteTitle')} description={t('rpt.sch.deleteBody', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')} variant="danger"
        onConfirm={async () => { if (deleting) await act(() => reportService.scheduleDelete(deleting.id), t('rpt.sch.deleted')); setDeleting(null); }} />
    </Card>
  );
}

function HistoryView() {
  const { t, language } = useTranslation();
  const { error: showError } = useToast();
  const [status, setStatus] = useState('');
  const [trigger, setTrigger] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; items: ReportRun[] } | null>(null);
  const [detail, setDetail] = useState<ReportRun | null>(null);
  const [canDownload, setCanDownload] = useState(true);

  const load = useCallback(() => reportService.history({ status: status || undefined, trigger: trigger || undefined, page, lang: language })
    .then(setData).catch((e: Error) => { showError(t('rpt.loadFailed'), e.message); setData({ total: 0, items: [] }); }), [status, trigger, page, language, showError, t]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { reportService.catalog(language).then((c) => setCanDownload(c.can.includes('reports.export'))).catch(() => undefined); }, [language]);

  const download = async (r: ReportRun) => {
    try { await reportService.historyFile(r); } catch (e) { showError(t('rpt.exportFailed'), (e as Error).message); }
  };
  const statusTone = (s: string) => (s === 'success' || s === 'sent' ? 'success' : s === 'partial' || s === 'limited' ? 'warning' : 'danger');

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} isClearable placeholder={t('rpt.h.anyStatus')} className="w-44"
          options={[{ value: 'success', label: t('rpt.h.success') }, { value: 'failed', label: t('rpt.h.failed') }]} />
        <Select value={trigger} onChange={(v) => { setTrigger(v); setPage(1); }} isClearable placeholder={t('rpt.h.anyTrigger')} className="w-48"
          options={['manual', 'scheduled', 'export', 'print'].map((x) => ({ value: x, label: t(`rpt.trigger.${x}` as TranslationKey) }))} />
        <div className="ms-auto"><RefreshButton onRefresh={() => load()} /></div>
      </div>
      {!data ? <LoadingState /> : (
        <>
          <Table>
            <TableHead>
              <tr>
                <TableHeaderCell>{t('rpt.col.name')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.kind')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.by')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.trigger')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.time')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('rpt.col.records')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('rpt.col.duration')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.status')}</TableHeaderCell>
                <TableHeaderCell>{t('rpt.col.email')}</TableHeaderCell>
                <TableHeaderCell align="end">{t('rpt.col.actions')}</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody paged={false}>
              {data.items.length === 0 && <TableEmptyRow colSpan={10}>{t('rpt.h.empty')}</TableEmptyRow>}
              {data.items.map((r) => (
                <TableRow key={r.id} data-testid={`history-row-${r.id}`}>
                  <TableCell className="font-medium text-ink-900">{r.reportName}</TableCell>
                  <TableCell>{t(`rpt.kind.${r.reportKind}` as TranslationKey)}</TableCell>
                  <TableCell>{r.executedBy}</TableCell>
                  <TableCell>{t(`rpt.trigger.${r.trigger}` as TranslationKey)}{r.scheduleId ? ` #${r.scheduleId}` : ''}</TableCell>
                  <TableCell className="text-sm">{when(r.startedAtUtc, language)}</TableCell>
                  <TableCell numeric>{r.rowCount}</TableCell>
                  <TableCell numeric>{r.durationMs} ms</TableCell>
                  <TableCell><Badge tone={statusTone(r.status)}>{t(`rpt.h.${r.status}` as TranslationKey)}</Badge></TableCell>
                  <TableCell>{r.emailStatus ? <Badge tone={statusTone(r.emailStatus)}>{t(`rpt.email.${r.emailStatus}` as TranslationKey)}</Badge> : '—'}</TableCell>
                  <TableCell align="end">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" leadingIcon={<Eye className="h-3.5 w-3.5" />} onClick={() => setDetail(r)}>{t('rpt.h.details')}</Button>
                      {r.hasFile && canDownload && <Button size="sm" variant="ghost" leadingIcon={<Download className="h-3.5 w-3.5" />} onClick={() => download(r)}>{r.format?.toUpperCase()}</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {data.total > 100 && <div className="p-3"><Pagination page={page} pageSize={100} total={data.total} onPageChange={setPage} /></div>}
        </>
      )}
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.reportName} size="md">
        {detail && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-ink-500">{t('rpt.col.kind')}</dt><dd>{t(`rpt.kind.${detail.reportKind}` as TranslationKey)}</dd>
            <dt className="text-ink-500">{t('rpt.col.trigger')}</dt><dd>{t(`rpt.trigger.${detail.trigger}` as TranslationKey)}{detail.scheduleId ? ` #${detail.scheduleId}` : ''}</dd>
            <dt className="text-ink-500">{t('rpt.col.by')}</dt><dd>{detail.executedBy}</dd>
            <dt className="text-ink-500">{t('rpt.col.time')}</dt><dd>{when(detail.startedAtUtc, language)}</dd>
            <dt className="text-ink-500">{t('rpt.period.label')}</dt><dd>{when(detail.periodFromUtc, language)} → {when(detail.periodToUtc, language)}</dd>
            <dt className="text-ink-500">{t('rpt.col.records')}</dt><dd>{detail.rowCount} · {detail.durationMs} ms</dd>
            <dt className="text-ink-500">{t('rpt.col.status')}</dt><dd>{t(`rpt.h.${detail.status}` as TranslationKey)}{detail.error ? ` — ${detail.error}` : ''}</dd>
            {detail.fileName && <><dt className="text-ink-500">{t('rpt.h.file')}</dt><dd dir="ltr">{detail.fileName}</dd></>}
            {detail.emailStatus && <><dt className="text-ink-500">{t('rpt.col.email')}</dt><dd dir="ltr" className="break-words">{detail.emailDetail}</dd></>}
          </dl>
        )}
      </Modal>
    </Card>
  );
}

function AuditView() {
  const { t, language } = useTranslation();
  const { error: showError } = useToast();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState('');
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const load = useCallback(() => reportService.audit({ page, result: result || undefined }).then((r) => setItems(r.items))
    .catch((e: Error) => { showError(t('rpt.loadFailed'), e.message); setItems([]); }), [page, result, showError, t]);
  useEffect(() => { void load(); }, [load]);
  const action = useMemo(() => (a: string) => a.replace(/^reports\./, '').replace(/_/g, ' '), []);
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Select value={result} onChange={(v) => { setResult(v); setPage(1); }} isClearable placeholder={t('rpt.h.anyStatus')} className="w-48"
          options={['success', 'failure', 'denied'].map((x) => ({ value: x, label: t(`rpt.audit.${x}` as TranslationKey) }))} />
        <div className="ms-auto"><RefreshButton onRefresh={() => load()} /></div>
      </div>
      {!items ? <LoadingState /> : (
        <Table>
          <TableHead>
            <tr>
              <TableHeaderCell>{t('rpt.col.time')}</TableHeaderCell>
              <TableHeaderCell>{t('rpt.col.by')}</TableHeaderCell>
              <TableHeaderCell>{t('rpt.audit.action')}</TableHeaderCell>
              <TableHeaderCell>{t('rpt.audit.subject')}</TableHeaderCell>
              <TableHeaderCell>{t('rpt.audit.details')}</TableHeaderCell>
              <TableHeaderCell>{t('rpt.col.status')}</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody paged={false}>
            {items.length === 0 && <TableEmptyRow colSpan={6}>{t('rpt.h.empty')}</TableEmptyRow>}
            {items.map((a) => (
              <TableRow key={a.audit_id}>
                <TableCell className="text-sm">{when(a.occurred_at_utc, language)}</TableCell>
                <TableCell>{a.username}</TableCell>
                <TableCell className="capitalize">{action(a.action)}</TableCell>
                <TableCell className="text-xs">{a.entity_type} {a.entity_id}{a.branch_id ? ` · ${t('rpt.branch')} ${a.branch_id}` : ''}</TableCell>
                <TableCell className="max-w-md truncate text-xs" title={a.details}>{a.details}</TableCell>
                <TableCell><Badge tone={a.result === 'success' ? 'success' : a.result === 'denied' ? 'danger' : 'warning'}>{t(`rpt.audit.${a.result === 'success' || a.result === 'denied' ? a.result : 'failure'}` as TranslationKey)}</Badge></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <div className="flex justify-end gap-2 p-3">
        <Button size="sm" variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</Button>
        <Button size="sm" variant="secondary" disabled={(items?.length ?? 0) < 100} onClick={() => setPage(page + 1)}>{t('common.next')}</Button>
      </div>
    </Card>
  );
}
