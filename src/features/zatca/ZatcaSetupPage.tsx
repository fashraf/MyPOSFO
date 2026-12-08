import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Building2, CheckCircle2, ChevronDown, FlaskConical, KeyRound, PlugZap, RefreshCw, ScrollText, ShieldCheck, Store } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, Drawer, FormField, Input, PageHeader, Select, SkeletonCards } from '@/components/ui';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { ROUTES } from '@/routes/paths';
import { zatcaSetupService } from '@/services/zatcaSetupService';
import type { ZatcaBranch, ZatcaEnvironment, ZatcaInvoiceTypes, ZatcaOverview, ZatcaProfile, ZatcaStepResult, ZatcaUnitDetails } from '@/types/zatca';
import { StepBar, type StepState } from './shared';

/** ZATCA reasons for 0 % items (only needed when the menu has 0 % items). */
const ZERO_REASONS = ['', 'VATEX-SA-32', 'VATEX-SA-33', 'VATEX-SA-34-1', 'VATEX-SA-35', 'VATEX-SA-36', 'VATEX-SA-EDU', 'VATEX-SA-HEA', 'VATEX-SA-MLTRY'];

type FieldErrors = Record<string, string>;

/** Field messages from a refused save (the API client already picked the language on screen). */
export function errorsFrom(caught: unknown, _language?: string): FieldErrors {
  const source = (caught as { fieldErrors?: Record<string, string[]> }).fieldErrors ?? {};
  return Object.fromEntries(Object.entries(source).map(([k, v]) => [k, v[0]]));
}

export function messageOf(caught: unknown, _language?: string): string {
  return (caught as { message?: string }).message ?? '';
}

/**
 * ZATCA setup: the business once, then each branch (its own device and certificate). One OTP per branch runs
 * every step — certificate, ZATCA's checks, production certificate — and the screen shows exactly where it stands.
 */
export default function ZatcaSetupPage() {
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const { can } = useSession();
  const canManage = can('zatca.manage');
  const [data, setData] = useState<ZatcaOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const [optOut, setOptOut] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    try { setData(await zatcaSetupService.overview()); setError(null); } catch (e) { setError(messageOf(e, language)); }
  }, [language]);
  useEffect(() => { void load(); }, [load]);

  const summary = data?.summary;
  const stateTone = summary?.state === 'live' ? 'success' : summary?.state === 'attention' ? 'danger' : summary?.state === 'opted_out' ? 'neutral' : 'warning';

  return (
    <div className="space-y-5" data-testid="zatca-setup">
      <PageHeader
        eyebrow={t('zatca2.eyebrow')}
        title={t('zatca2.setup.title')}
        description={t('zatca2.setup.description')}
        actions={
          <>
            <Button variant="outline" leadingIcon={<BookOpen className="h-4 w-4" />} onClick={() => setGuide(true)} data-testid="zatca-guide-open">{t('zatca2.guide.open')}</Button>
            <Button variant="secondary" leadingIcon={<ScrollText className="h-4 w-4" />} onClick={() => navigate(ROUTES.zatcaLog)}>{t('nav.zatcaLog')}</Button>
          </>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && <SkeletonCards count={3} />}

      {data && summary && (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-ink-200 bg-surface p-3 shadow-xs" data-testid="zatca-summary">
            <Badge tone={stateTone} dot data-testid={`zatca-state-${summary.state}`}>{t(`zatca2.state.${summary.state}` as TranslationKey)}</Badge>
            <span className="text-sm text-ink-700">{t('zatca2.setup.branchesLive', { live: summary.branchesLive, total: summary.branchesTotal })}</span>
            {summary.pending > 0 && <Badge tone="info">{t('zatca2.setup.waitingCount', { n: summary.pending })}</Badge>}
            {summary.rejected + summary.blocked + summary.unsigned > 0 && <Badge tone="danger">{t('zatca2.setup.attentionCount', { n: summary.rejected + summary.blocked + summary.unsigned })}</Badge>}
            {summary.expiringCertificates > 0 && <Badge tone="warning">{t('zatca2.setup.expiring', { n: summary.expiringCertificates })}</Badge>}
            <span className="ms-auto" />
            {canManage && !data.optedOut && (
              <button type="button" className="text-xs font-medium text-ink-500 underline-offset-2 hover:text-ink-800 hover:underline" onClick={() => setOptOut(true)} data-testid="zatca-optout">
                {t('zatca2.optOut.link')}
              </button>
            )}
          </div>

          {data.optedOut ? (
            <Alert tone="info" title={t('zatca2.optOut.title')} action={canManage ? (
              <Button size="sm" onClick={async () => { await zatcaSetupService.saveProfile(null, false); await load(); }} data-testid="zatca-optin">{t('zatca2.optOut.undo')}</Button>
            ) : undefined}>
              {t('zatca2.optOut.body')}
            </Alert>
          ) : (
            <>
              <ProfileCard data={data} canManage={canManage} onSaved={setData} />
              <section className="space-y-3">
                <h2 className="flex items-center gap-2 text-base font-semibold text-ink-900"><Store className="h-4 w-4 text-ink-500" />{t('zatca2.setup.branchesTitle')}</h2>
                <p className="text-sm text-ink-600">{t('zatca2.setup.branchesHint')}</p>
                {data.branches.map((b) => (
                  <BranchCard key={b.branchId} branch={b} data={data} canManage={canManage} onChanged={load} onGuide={() => setGuide(true)} />
                ))}
              </section>
            </>
          )}
        </>
      )}

      <GuideDrawer open={guide} onClose={() => setGuide(false)} />
      <ConfirmDialog
        open={optOut}
        onClose={() => setOptOut(false)}
        title={t('zatca2.optOut.confirmTitle')}
        description={t('zatca2.optOut.confirmBody')}
        confirmLabel={t('zatca2.optOut.confirm')}
        onConfirm={async () => { await zatcaSetupService.saveProfile(null, true); setOptOut(false); toast.success(t('zatca2.optOut.done')); await load(); }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ step 1: the business */

function ProfileCard({ data, canManage, onSaved }: { data: ZatcaOverview; canManage: boolean; onSaved: (d: ZatcaOverview) => void }) {
  const { t, language } = useTranslation();
  const toast = useToast();
  const saved = Object.entries(data.profileErrors ?? {});
  const [open, setOpen] = useState(!data.profileSaved || saved.length > 0);
  const [form, setForm] = useState<ZatcaProfile>(data.profile);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(data.profile), [data.profile]);
  const set = (k: keyof ZatcaProfile, v: string) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: '' })); };

  async function save() {
    setSaving(true);
    try {
      const next = await zatcaSetupService.saveProfile(form);
      onSaved(next); setErrors({}); setOpen(false); toast.success(t('zatca2.profile.saved'));
    } catch (e) {
      setErrors(errorsFrom(e, language));
      toast.error(t('zatca2.profile.fix'), messageOf(e, language));
    } finally { setSaving(false); }
  }

  return (
    <section className="rounded-2xl border border-ink-200 bg-surface shadow-xs" data-testid="zatca-profile">
      <button type="button" className="flex w-full items-center gap-3 p-4 text-start" onClick={() => setOpen((o) => !o)}>
        <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', data.profileSaved ? 'bg-success-100 text-success-700' : 'bg-brand-100 text-brand-700')}>
          {data.profileSaved ? <CheckCircle2 className="h-5 w-5" /> : <Building2 className="h-5 w-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-ink-900">{t('zatca2.profile.title')}</span>
          <span className="block truncate text-xs text-ink-500">
            {data.profileSaved ? `${data.profile.sellerNameAr || data.profile.sellerNameEn} · ${t('zatca2.fields.vatNumber')} ${data.profile.vatNumber}` : t('zatca2.profile.hint')}
          </span>
        </span>
        <ChevronDown className={cn('h-4 w-4 text-ink-400 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-ink-100 p-4">
          {/* Saved details ZATCA warns about (e.g. a placeholder CR number): say so before the next invoice. */}
          {saved.length > 0 && (
            <Alert tone="warning" title={t('zatca2.profile.needsFix')} data-testid="zatca-profile-warning">
              {saved.map(([k, v]) => <span key={k} className="block">{language === 'ar' ? v.ar : v.en}</span>)}
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('zatca2.fields.sellerNameAr')} required error={errors.sellerNameAr} hint={t('zatca2.fields.sellerNameHint')}>
              <Input dir="rtl" value={form.sellerNameAr} onChange={(e) => set('sellerNameAr', e.target.value)} disabled={!canManage} data-testid="zatca-sellerNameAr" />
            </FormField>
            <FormField label={t('zatca2.fields.sellerNameEn')} showOptional error={errors.sellerNameEn}>
              <Input dir="ltr" value={form.sellerNameEn} onChange={(e) => set('sellerNameEn', e.target.value)} disabled={!canManage} />
            </FormField>
            <FormField label={t('zatca2.fields.vatNumber')} required error={errors.vatNumber} hint={t('zatca2.fields.vatNumberHint')}>
              <Input dir="ltr" inputMode="numeric" maxLength={15} value={form.vatNumber} onChange={(e) => set('vatNumber', e.target.value.replace(/\D/g, ''))} disabled={!canManage} data-testid="zatca-vatNumber" />
            </FormField>
            <FormField label={t('zatca2.fields.crNumber')} required error={errors.crNumber} hint={t('zatca2.fields.crNumberHint')}>
              <Input dir="ltr" inputMode="numeric" maxLength={10} value={form.crNumber} onChange={(e) => set('crNumber', e.target.value.replace(/\D/g, ''))} disabled={!canManage} data-testid="zatca-crNumber" />
            </FormField>
            <FormField label={t('zatca2.fields.industry')} required error={errors.industry} hint={t('zatca2.fields.industryHint')}>
              <Input value={form.industry} onChange={(e) => set('industry', e.target.value)} disabled={!canManage} />
            </FormField>
            <FormField label={t('zatca2.fields.zeroReason')} showOptional help={t('zatca2.fields.zeroReasonHelp')}>
              <Select value={form.zeroReasonCode} onChange={(v) => set('zeroReasonCode', v)} disabled={!canManage}
                options={ZERO_REASONS.map((code) => ({ value: code, label: code ? `${code} · ${t(`zatca2.zero.${code.replace(/-/g, '_')}` as TranslationKey)}` : t('zatca2.zero.none') }))} />
            </FormField>
          </div>
          {canManage && (
            <div className="flex justify-end">
              <Button onClick={save} loading={saving} data-testid="zatca-profile-save">{t('zatca2.profile.save')}</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ steps 2–5: each branch */

const EMPTY_UNIT: ZatcaUnitDetails = { branchName: '', street: '', buildingNumber: '', additionalNumber: '', district: '', city: '', postalCode: '', deviceName: '' };

function BranchCard({ branch, data, canManage, onChanged, onGuide }: { branch: ZatcaBranch; data: ZatcaOverview; canManage: boolean; onChanged: () => Promise<void>; onGuide: () => void }) {
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const unit = branch.unit;
  const name = (language === 'ar' ? branch.nameAr : branch.nameEn) || branch.nameEn || branch.code || branch.branchId;
  const [editing, setEditing] = useState(!unit && data.profileSaved);
  const [form, setForm] = useState<ZatcaUnitDetails>(unit?.details ?? branch.suggested ?? EMPTY_UNIT);
  const [environment, setEnvironment] = useState<ZatcaEnvironment>(unit?.environment ?? 'simulation');
  const [types, setTypes] = useState<ZatcaInvoiceTypes>(unit?.invoiceTypes ?? '1100');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState<'save' | 'connect' | 'test' | 'reset' | null>(null);
  const [results, setResults] = useState<{ kind: 'connect' | 'test'; ok: boolean; steps: ZatcaStepResult[] } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const set = (k: keyof ZatcaUnitDetails, v: string) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: '' })); };

  const live = unit?.step === 'live';
  const failed = unit?.failedStep ?? null;
  const steps: { label: string; state: StepState }[] = useMemo(() => {
    const st = (done: boolean, failedHere: boolean, current: boolean): StepState => (done ? 'done' : failedHere ? 'failed' : current ? 'current' : 'todo');
    const s = unit?.steps;
    return [
      { label: t('zatca2.steps.business'), state: data.profileSaved ? 'done' : 'current' },
      { label: t('zatca2.steps.branch'), state: st(Boolean(unit), false, data.profileSaved && !unit) },
      { label: t('zatca2.steps.certificate'), state: st(Boolean(s?.certificate), failed === 'compliance', Boolean(unit) && !s?.certificate) },
      { label: t('zatca2.steps.checks'), state: st(Boolean(s?.checks), failed === 'checks', Boolean(s?.certificate) && !s?.checks) },
      { label: t('zatca2.steps.live'), state: st(Boolean(s?.live), failed === 'production', Boolean(s?.checks) && !s?.live) },
    ];
  }, [unit, data.profileSaved, failed, t]);

  async function saveUnit() {
    setBusy('save');
    try {
      await zatcaSetupService.saveUnit(branch.branchId, environment, types, form);
      setErrors({}); setEditing(false); toast.success(t('zatca2.branch.saved'));
      await onChanged();
    } catch (e) {
      setErrors(errorsFrom(e, language)); toast.error(t('zatca2.profile.fix'), messageOf(e, language));
    } finally { setBusy(null); }
  }

  async function connect(withOtp: boolean) {
    setBusy('connect'); setResults(null);
    try {
      const r = await zatcaSetupService.connect(branch.branchId, withOtp ? otp : null);
      setResults({ kind: 'connect', ok: r.ok, steps: r.steps });
      if (r.ok) { toast.success(t('zatca2.branch.liveNow')); setOtp(''); }
      await onChanged();
    } catch (e) {
      toast.error(t('zatca2.branch.connectFailed'), messageOf(e, language));
    } finally { setBusy(null); }
  }

  async function test() {
    setBusy('test'); setResults(null);
    try {
      const r = await zatcaSetupService.test(branch.branchId);
      setResults({ kind: 'test', ok: r.ok, steps: r.steps });
    } catch (e) {
      toast.error(t('zatca2.branch.testFailed'), messageOf(e, language));
    } finally { setBusy(null); }
  }

  const waiting = (branch.counts.queued ?? 0) + (branch.counts.retrying ?? 0) + (branch.counts.sending ?? 0);
  const attention = (branch.counts.rejected ?? 0) + (branch.counts.blocked ?? 0) + (branch.counts.unsigned ?? 0);
  const done = (branch.counts.reported ?? 0) + (branch.counts.cleared ?? 0) + (branch.counts.warning ?? 0);
  const canConnect = Boolean(unit) && !live && data.profileSaved;
  const resume = unit && !live && (unit.step === 'compliance' || unit.step === 'checks');

  return (
    <article className={cn('rounded-2xl border bg-surface shadow-xs', live ? 'border-success-200' : failed ? 'border-danger-200' : 'border-ink-200')} data-testid={`zatca-branch-${branch.branchId}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-4">
        <span className={cn('flex h-9 w-9 items-center justify-center rounded-full', live ? 'bg-success-100 text-success-700' : 'bg-ink-100 text-ink-600')}>
          {live ? <ShieldCheck className="h-5 w-5" /> : <Store className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-ink-900">{name}</h3>
          <p className="text-xs text-ink-500">
            {unit ? `${t(`zatca2.env.${unit.environment}` as TranslationKey)} · ${t(`zatca2.types.${unit.invoiceTypes}` as TranslationKey)}` : t('zatca2.branch.notSetUp')}
          </p>
        </div>
        <Badge tone={live ? 'success' : failed ? 'danger' : unit ? 'warning' : 'neutral'} dot data-testid="zatca-branch-state">
          {live ? t('zatca2.branch.live') : failed ? t('zatca2.branch.stopped') : unit ? t('zatca2.branch.inProgress') : t('zatca2.branch.notConnected')}
        </Badge>
      </header>

      <div className="space-y-4 p-4">
        <StepBar steps={steps} />

        {failed && unit?.lastErrorEn && (
          <Alert tone="danger" title={t('zatca2.branch.stoppedAt', { step: t(`zatca2.failedStep.${failed}` as TranslationKey) })}>
            <span data-testid="zatca-branch-error">{language === 'ar' ? unit.lastErrorAr : unit.lastErrorEn}</span>
            <span className="mt-1 block text-xs opacity-80">{t(`zatca2.fixHint.${failed}` as TranslationKey)}</span>
          </Alert>
        )}
        {!failed && unit?.lastErrorEn && !live && <Alert tone="warning">{language === 'ar' ? unit.lastErrorAr : unit.lastErrorEn}</Alert>}

        {live && unit && (
          <div className="grid gap-2 text-sm sm:grid-cols-4" data-testid="zatca-branch-live">
            <Stat label={t('zatca2.branch.reported')} value={String(done)} tone="success" />
            <Stat label={t('zatca2.branch.waiting')} value={String(waiting)} tone={waiting ? 'info' : 'neutral'} />
            <Stat label={t('zatca2.branch.attention')} value={String(attention)} tone={attention ? 'danger' : 'neutral'} />
            <Stat label={t('zatca2.branch.certUntil')} value={unit.certExpiresAtUtc ? formatDate(unit.certExpiresAtUtc) : '—'} tone="neutral" />
          </div>
        )}

        {/* Step 2: the branch's address and device. */}
        {(editing || (!unit && canManage)) && data.profileSaved && (
          <div className="space-y-4 rounded-xl border border-ink-200 bg-ink-50/40 p-3" data-testid="zatca-unit-form">
            <p className="text-xs text-ink-600">{t('zatca2.branch.addressHint')}</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FormField label={t('zatca2.fields.buildingNumber')} required error={errors.buildingNumber}>
                <Input dir="ltr" inputMode="numeric" maxLength={4} value={form.buildingNumber} onChange={(e) => set('buildingNumber', e.target.value.replace(/\D/g, ''))} data-testid="zatca-buildingNumber" />
              </FormField>
              <FormField label={t('zatca2.fields.street')} required error={errors.street}>
                <Input value={form.street} onChange={(e) => set('street', e.target.value)} data-testid="zatca-street" />
              </FormField>
              <FormField label={t('zatca2.fields.district')} required error={errors.district}>
                <Input value={form.district} onChange={(e) => set('district', e.target.value)} data-testid="zatca-district" />
              </FormField>
              <FormField label={t('zatca2.fields.city')} required error={errors.city}>
                <Input value={form.city} onChange={(e) => set('city', e.target.value)} data-testid="zatca-city" />
              </FormField>
              <FormField label={t('zatca2.fields.postalCode')} required error={errors.postalCode}>
                <Input dir="ltr" inputMode="numeric" maxLength={5} value={form.postalCode} onChange={(e) => set('postalCode', e.target.value.replace(/\D/g, ''))} data-testid="zatca-postalCode" />
              </FormField>
              <FormField label={t('zatca2.fields.additionalNumber')} showOptional error={errors.additionalNumber}>
                <Input dir="ltr" inputMode="numeric" maxLength={4} value={form.additionalNumber} onChange={(e) => set('additionalNumber', e.target.value.replace(/\D/g, ''))} />
              </FormField>
              <FormField label={t('zatca2.fields.deviceName')} required error={errors.deviceName} hint={t('zatca2.fields.deviceNameHint')}>
                <Input value={form.deviceName} onChange={(e) => set('deviceName', e.target.value)} data-testid="zatca-deviceName" />
              </FormField>
              <FormField label={t('zatca2.fields.branchName')} showOptional>
                <Input value={form.branchName} onChange={(e) => set('branchName', e.target.value)} />
              </FormField>
              <FormField label={t('zatca2.fields.environment')} required help={t('zatca2.fields.environmentHelp')}>
                <Select value={environment} onChange={(v) => setEnvironment(v as ZatcaEnvironment)} data-testid="zatca-environment"
                  options={data.environments.map((e) => ({ value: e, label: t(`zatca2.env.${e}` as TranslationKey) }))} />
              </FormField>
              <FormField label={t('zatca2.fields.invoiceTypes')} required help={t('zatca2.fields.invoiceTypesHelp')}>
                <Select value={types} onChange={(v) => setTypes(v as ZatcaInvoiceTypes)}
                  options={data.invoiceTypeOptions.map((o) => ({ value: o, label: t(`zatca2.types.${o}` as TranslationKey) }))} />
              </FormField>
            </div>
            {unit && unit.step !== 'details' && <p className="text-xs font-medium text-warning-700">{t('zatca2.branch.changeResets')}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {unit && <Button variant="ghost" onClick={() => setEditing(false)}>{t('common.cancel')}</Button>}
              <Button onClick={saveUnit} loading={busy === 'save'} data-testid="zatca-unit-save">{t('zatca2.branch.save')}</Button>
            </div>
          </div>
        )}

        {/* Step 3: one OTP runs everything that is left. */}
        {canManage && canConnect && !editing && (
          <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-3" data-testid="zatca-connect">
            <div className="flex flex-wrap items-end gap-3">
              <FormField label={t('zatca2.connect.otp')} hint={
                <button type="button" className="font-medium text-brand-700 underline-offset-2 hover:underline" onClick={onGuide}>{t('zatca2.connect.howOtp')}</button>
              }>
                <Input dir="ltr" inputMode="numeric" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} placeholder="123456"
                  className="w-40 text-center font-mono text-lg tracking-[0.3em]" data-testid="zatca-otp" leadingAddon={<KeyRound className="h-4 w-4" />} />
              </FormField>
              <Button onClick={() => connect(true)} loading={busy === 'connect'} disabled={otp.length < 6} leadingIcon={<PlugZap className="h-4 w-4" />} data-testid="zatca-connect-btn">
                {t('zatca2.connect.button')}
              </Button>
              {resume && failed !== 'compliance' && (
                <Button variant="outline" onClick={() => connect(false)} loading={busy === 'connect'} leadingIcon={<RefreshCw className="h-4 w-4" />} data-testid="zatca-resume-btn">
                  {t('zatca2.connect.resume')}
                </Button>
              )}
            </div>
            <p className="mt-2 text-xs text-ink-600">{t('zatca2.connect.what')}</p>
          </div>
        )}

        {busy === 'connect' && <Alert tone="info">{t('zatca2.connect.working')}</Alert>}

        {results && (
          <div className={cn('space-y-1.5 rounded-xl border p-3', results.ok ? 'border-success-200 bg-success-50/60' : 'border-danger-200 bg-danger-50/60')} data-testid={`zatca-${results.kind}-results`}>
            <p className="text-sm font-semibold text-ink-900">
              {results.kind === 'connect' ? (results.ok ? t('zatca2.connect.allPassed') : t('zatca2.connect.stopped')) : results.ok ? t('zatca2.test.passed') : t('zatca2.test.failed')}
            </p>
            <ul className="space-y-1">
              {results.steps.map((s, i) => (
                <li key={i} className="flex items-start gap-2 text-xs" data-ok={s.ok}>
                  <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white', s.ok ? 'bg-success-500' : 'bg-danger-500')}>{s.ok ? '✓' : '✗'}</span>
                  <span className="text-ink-800">{language === 'ar' ? s.messageAr : s.messageEn}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {canManage && (
          <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
            {unit && !editing && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="zatca-edit-branch">{t('zatca2.branch.edit')}</Button>
            )}
            {unit?.hasCompliance && (
              <Button variant="outline" size="sm" leadingIcon={<FlaskConical className="h-4 w-4" />} onClick={test} loading={busy === 'test'} data-testid="zatca-test-btn">{t('zatca2.test.button')}</Button>
            )}
            {live && (
              <Button variant="ghost" size="sm" leadingIcon={<ScrollText className="h-4 w-4" />} onClick={() => navigate(`${ROUTES.zatcaLog}?branch=${branch.branchId}`)}>{t('zatca2.branch.viewInvoices')}</Button>
            )}
            {unit && unit.step !== 'details' && (
              <Button variant="ghost" size="sm" className="ms-auto text-danger-700" onClick={() => setConfirmReset(true)}>{t('zatca2.branch.reset')}</Button>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title={t('zatca2.branch.resetTitle')}
        description={t('zatca2.branch.resetBody')}
        confirmLabel={t('zatca2.branch.reset')}
        tone="danger"
        onConfirm={async () => { setBusy('reset'); await zatcaSetupService.reset(branch.branchId); setConfirmReset(false); setBusy(null); await onChanged(); }}
      />
    </article>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone: 'success' | 'info' | 'danger' | 'neutral' }) {
  return (
    <div className={cn('rounded-lg px-3 py-2', tone === 'success' && 'bg-success-50', tone === 'info' && 'bg-info-50', tone === 'danger' && 'bg-danger-50', tone === 'neutral' && 'bg-ink-50')}>
      <p className="text-2xs text-ink-500">{label}</p>
      <p className="numeric text-base font-semibold text-ink-900">{value}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ guide */

function GuideDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const steps = ['portal', 'login', 'onboard', 'generate', 'paste', 'checks', 'live'] as const;
  return (
    <Drawer open={open} onClose={onClose} title={t('zatca2.guide.title')} description={t('zatca2.guide.intro')} size="md">
      <div className="space-y-5 text-sm" data-testid="zatca-guide">
        <ol className="space-y-3">
          {steps.map((s, i) => (
            <li key={s} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-bold text-white">{i + 1}</span>
              <div>
                <p className="font-semibold text-ink-900">{t(`zatca2.guide.${s}.title` as TranslationKey)}</p>
                <p className="text-ink-600">{t(`zatca2.guide.${s}.body` as TranslationKey)}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="space-y-2 rounded-xl border border-ink-200 p-3">
          <p className="font-semibold text-ink-900">{t('zatca2.guide.envTitle')}</p>
          {(['sandbox', 'simulation', 'production'] as const).map((e) => (
            <p key={e} className="text-ink-700"><span className="font-semibold">{t(`zatca2.env.${e}` as TranslationKey)}:</span> {t(`zatca2.guide.env.${e}` as TranslationKey)}</p>
          ))}
        </div>
        <Alert tone="tip" title={t('zatca2.guide.branchesTitle')}>{t('zatca2.guide.branchesBody')}</Alert>
        <Alert tone="info" title={t('zatca2.guide.troubleTitle')}>{t('zatca2.guide.troubleBody')}</Alert>
      </div>
    </Drawer>
  );
}
