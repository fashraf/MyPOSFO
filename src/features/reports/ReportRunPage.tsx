import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CalendarClock, FileDown, FileSpreadsheet, FileText, Mail, Play, Printer } from 'lucide-react';
import { Alert, Button, Card, CardBody, DatePicker, EmptyState, FormField, Input, LoadingState, PageHeader, Select } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { printHtml } from '@/lib/receipt';
import { logoService } from '@/services/logoService';
import {
  reportService, type CatalogReport, type CustomReport, type ReportCatalog, type ReportKind, type ReportParams, type ReportResult, type RunRequest,
} from '@/services/reportService';
import { ReportTable, reportPrintHtml } from './ReportTable';
import { ScheduleDialog } from './ScheduleDialog';
import { ServerOnly } from './ServerOnly';
import { EmailNowDialog } from './EmailNowDialog';

/** Run one report: period, branch and quick filters; view, print, download PDF or Excel, or schedule it. */
export default function ReportRunPage() {
  const { kind = 'generic', key = '' } = useParams<{ kind: ReportKind; key: string }>();
  const navigate = useNavigate();
  const { t, language } = useTranslation();
  const { branches, can } = useSession();
  const { error: showError, success } = useToast();
  const [catalog, setCatalog] = useState<ReportCatalog | null>(null);
  const [custom, setCustom] = useState<CustomReport | null>(null);
  const [period, setPeriod] = useState('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [branchId, setBranchId] = useState('');
  const [quick, setQuick] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ReportResult | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<'' | 'pdf' | 'xlsx' | 'csv' | 'print'>('');
  /* NREP-08: each quick filter offers the values in this report's own data (names backed by real records), not free text. */
  const [choices, setChoices] = useState<Record<string, string[] | null>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [emailing, setEmailing] = useState(false);

  useEffect(() => {
    if (!reportService.available) return;
    reportService.catalog(language).then(setCatalog).catch((e: Error) => setProblem(e.message));
    if (kind === 'custom') reportService.customGet(key).then(setCustom).catch((e: Error) => setProblem(e.message));
  }, [kind, key, language]);

  const generic: CatalogReport | undefined = useMemo(() => catalog?.reports.find((r) => r.key === key), [catalog, key]);
  const name = kind === 'custom' ? custom?.name : generic?.name;
  const canExport = catalog?.can.includes('reports.export') ?? can('reports.export');
  const canSchedule = catalog?.can.includes('reports.schedule') ?? false;

  const request = useCallback((): RunRequest => {
    const params: ReportParams = period === 'custom' ? { from: from || null, to: to || null } : { period };
    if (branchId) params.branchId = Number(branchId);
    return { kind, key, params, quick: Object.fromEntries(Object.entries(quick).filter(([, v]) => v.trim())), lang: language };
  }, [kind, key, period, from, to, branchId, quick, language]);

  const run = useCallback(async () => {
    if (period === 'custom' && (!from || !to)) return setProblem(t('rpt.chooseDates'));
    setRunning(true);
    setProblem(null);
    try {
      setResult(await reportService.run(request()));
    } catch (e) {
      setProblem((e as Error).message);
      setResult(null);
    } finally {
      setRunning(false);
    }
  }, [request, period, from, to, t]);

  /* First run as soon as the report is known. */
  useEffect(() => {
    if ((kind === 'generic' && generic) || (kind === 'custom' && custom)) void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generic?.key, custom?.id]);

  const filters = kind === 'generic' ? generic?.quickFilters ?? [] : [];
  const filterKeys = filters.map((f) => f.key).join(',');
  useEffect(() => {
    if (!filterKeys || kind !== 'generic') return;
    let live = true;
    const params: ReportParams = period === 'custom' ? { from: from || null, to: to || null } : { period };
    if (branchId) params.branchId = Number(branchId);
    void Promise.all(filterKeys.split(',').map(async (field) => [field, await reportService.options({ kind, key, field, params, lang: language }).catch(() => null)] as const))
      .then((list) => { if (live) setChoices(Object.fromEntries(list)); });
    return () => { live = false; };
  }, [filterKeys, kind, key, period, from, to, branchId, language]);

  const download = async (format: 'pdf' | 'xlsx' | 'csv') => {
    setBusy(format);
    try {
      const file = await reportService.export({ ...request(), format });
      success(t('rpt.downloaded'), file);
    } catch (e) {
      showError(t('rpt.exportFailed'), (e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const print = async () => {
    setBusy('print');
    try {
      const r = await reportService.print(request());
      const logo = await logoService.get().catch(() => null);
      await printHtml(reportPrintHtml(r, logo, language, {
        period: t('rpt.period.label'), generated: t('rpt.generated'), subtotal: t('rpt.subtotal'), total: t('rpt.grandTotal'),
        rows: t('rpt.rowsWord'), page: t('rpt.page'), sar: t('rpt.sar'), filters: t('rpt.filters'), run: t('rpt.runNo'), none: t('rpt.noRowsScope'),
      }));
    } catch (e) {
      showError(t('rpt.printFailed'), (e as Error).message);
    } finally {
      setBusy('');
    }
  };

  if (!reportService.available) return <ServerOnly />;

  const periodOptions = [...(catalog?.periods ?? ['today']).filter((p) => p !== 'since_last_run'), 'custom'].map((p) => ({ value: p, label: t(`rpt.period.${p}` as TranslationKey) }));
  return (
    <div className="space-y-4" data-testid="report-run">
      <PageHeader
        back={{ label: t('rpt.title'), onClick: () => navigate('/reports') }}
        title={name ?? t('rpt.loading')}
        description={kind === 'generic' ? generic?.about : custom?.description ?? undefined}
        actions={
          <>
            <Button variant="secondary" leadingIcon={<Printer className="h-4 w-4" />} onClick={print} loading={busy === 'print'} disabled={!result} data-testid="report-print">{t('rpt.print')}</Button>
            {canExport && <Button variant="secondary" leadingIcon={<FileText className="h-4 w-4" />} onClick={() => download('pdf')} loading={busy === 'pdf'} data-testid="report-pdf">PDF</Button>}
            {canExport && <Button variant="secondary" leadingIcon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => download('xlsx')} loading={busy === 'xlsx'} data-testid="report-xlsx">Excel</Button>}
            {canExport && <Button variant="secondary" leadingIcon={<FileDown className="h-4 w-4" />} onClick={() => download('csv')} loading={busy === 'csv'} data-testid="report-csv">CSV</Button>}
            {canExport && <Button variant="secondary" leadingIcon={<Mail className="h-4 w-4" />} onClick={() => setEmailing(true)} disabled={!result} data-testid="report-email">{t('rpt.mail.button')}</Button>}
            {canSchedule && <Button variant="secondary" leadingIcon={<CalendarClock className="h-4 w-4" />} onClick={() => setScheduling(true)} data-testid="report-schedule">{t('rpt.schedule')}</Button>}
          </>
        }
      />
      {kind === 'generic' && generic?.shows && <p className="text-sm text-ink-500">{t('rpt.shows')}: {generic.shows}</p>}
      <Card>
        <CardBody>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6" data-testid="report-filters">
            <FormField label={t('rpt.period.label')}>
              <div data-testid="report-period"><Select value={period} onChange={setPeriod} options={periodOptions} /></div>
            </FormField>
            {period === 'custom' && (
              <>
                <FormField label={t('rpt.from')}><DatePicker value={from} onChange={setFrom} max={to || undefined} /></FormField>
                <FormField label={t('rpt.to')}><DatePicker value={to} onChange={setTo} min={from || undefined} /></FormField>
              </>
            )}
            {branches.length > 1 && (
              <FormField label={t('rpt.branch')}>
                <Select value={branchId} onChange={setBranchId} isClearable placeholder={t('rpt.allBranches')}
                  options={branches.map((b) => ({ value: String(b.id), label: language === 'ar' ? b.nameAr : b.nameEn }))} />
              </FormField>
            )}
            {filters.map((f) => (
              <FormField key={f.key} label={f.label}>
                {choices[f.key] ? (
                  <div data-testid={`quick-${f.key}`}>
                    <Select value={quick[f.key] ?? ''} onChange={(v) => setQuick({ ...quick, [f.key]: v })} isClearable placeholder={t('rpt.any')}
                      options={choices[f.key]!.map((v) => ({ value: v, label: v }))} emptyMessage={t('rpt.noChoices')} />
                  </div>
                ) : (
                  <Input value={quick[f.key] ?? ''} onChange={(e) => setQuick({ ...quick, [f.key]: e.target.value })} placeholder={t('rpt.any')} data-testid={`quick-${f.key}`} />
                )}
              </FormField>
            ))}
            <div className="flex items-end">
              <Button onClick={run} loading={running} leadingIcon={<Play className="h-4 w-4" />} className="w-full sm:w-auto" data-testid="report-run-button">{t('rpt.run')}</Button>
            </div>
          </div>
        </CardBody>
      </Card>
      {problem && <Alert tone="danger">{problem}</Alert>}
      {running && !result && <LoadingState />}
      {result && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3 text-sm text-ink-500">
            <span data-testid="report-scope">{result.branch ?? t('rpt.allBranches')} · {result.period}{result.filters ? ` · ${t('rpt.filters')}: ${result.filters}` : ''}</span>
            <span data-testid="report-count">{t('rpt.rowCount', { n: result.rowCount })} · {result.durationMs} ms</span>
          </div>
          <p className="px-4 pt-2 text-xs text-ink-500" data-testid="report-zone">{t('rpt.generated')}: {result.generatedAt}{result.zone ? ` · ${result.zone}` : ''}{result.runId ? ` · ${t('rpt.runNo')} #${result.runId}` : ''}</p>
          {result.summary && result.summary.length > 0 && (
            <div className="grid grid-cols-2 gap-2 px-4 pt-3 sm:grid-cols-4" data-testid="report-summary">
              {result.summary.map((s) => (
                <div key={s.label} className="rounded-lg border border-ink-100 p-3">
                  <p className="text-2xs uppercase tracking-wide text-ink-500">{s.label}</p>
                  <p className="text-lg font-bold tabular-nums text-ink-900">{s.value}</p>
                  {s.sub && <p className="truncate text-xs text-ink-500">{s.sub}</p>}
                </div>
              ))}
            </div>
          )}
          {result.truncated && <Alert tone="warning" className="m-3">{t('rpt.truncated')}</Alert>}
          {result.rows.length === 0 ? <EmptyState title={t('rpt.noRowsScope')} description={t('rpt.noRowsHint')} size="sm" /> : <ReportTable result={result} />}
        </Card>
      )}
      <EmailNowDialog open={emailing} onClose={() => setEmailing(false)} request={request} title={name ?? ''} />
      <ScheduleDialog
        open={scheduling}
        onClose={() => setScheduling(false)}
        target={name ? { kind, key, name, quick: request().quick } : null}
        periods={catalog?.periods ?? []}
        timeZones={catalog?.timeZones ?? ['Asia/Riyadh']}
        onSaved={() => navigate('/reports/scheduled')}
      />
    </div>
  );
}
