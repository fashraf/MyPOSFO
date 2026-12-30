import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, DatePicker, FormField, Input, Modal, Select, Textarea } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { reportService, type ReportFormat, type ReportKind, type Schedule, type ScheduleInput } from '@/services/reportService';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DAYS = [0, 1, 2, 3, 4, 5, 6];

export interface ScheduleTarget { kind: ReportKind; key: string; name: string; quick?: Record<string, string> }

/** Create or edit a report schedule: how often, when, which period each run covers, who receives it, and the format. */
export function ScheduleDialog({ open, onClose, target, existing, periods, timeZones, onSaved }: {
  open: boolean; onClose: () => void; target: ScheduleTarget | null; existing?: Schedule | null;
  periods: string[]; timeZones: string[]; onSaved: (s: Schedule) => void;
}) {
  const { t, language } = useTranslation();
  const { branches } = useSession();
  const { success } = useToast();
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<ScheduleInput['frequency']>('daily');
  const [hours, setHours] = useState('6');
  const [runTime, setRunTime] = useState('08:00');
  const [days, setDays] = useState<number[]>([0]);
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [timeZone, setTimeZone] = useState('Asia/Riyadh');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [period, setPeriod] = useState('yesterday');
  const [branchId, setBranchId] = useState('');
  const [recipients, setRecipients] = useState('');
  const [format, setFormat] = useState<ReportFormat>('pdf');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const e = existing;
    setName(e?.name ?? target?.name ?? '');
    setFrequency(e?.frequency ?? 'daily');
    setHours(String(e?.everyHours ?? 6));
    setRunTime(e?.runTime ?? '08:00');
    setDays(e?.daysOfWeek?.length ? e.daysOfWeek : [0]);
    setDayOfMonth(String(e?.dayOfMonth ?? 1));
    setTimeZone(e?.timeZone ?? 'Asia/Riyadh');
    setStartsOn(e?.startsOn?.slice(0, 10) ?? '');
    setEndsOn(e?.endsOn?.slice(0, 10) ?? '');
    setPeriod(e?.period ?? 'yesterday');
    setBranchId(e?.branchId ? String(e.branchId) : '');
    setRecipients((e?.recipients ?? []).join('\n'));
    setFormat(e?.format ?? 'pdf');
  }, [open, existing, target]);

  /* A sensible period for the chosen frequency, until the person picks one. */
  useEffect(() => {
    if (existing) return;
    setPeriod(frequency === 'hours' ? 'since_last_run' : frequency === 'weekly' ? 'previous_7_days' : frequency === 'monthly' ? 'last_month' : 'yesterday');
  }, [frequency, existing]);

  const list = useMemo(() => recipients.split(/[\s,;]+/).map((r) => r.trim().toLowerCase()).filter(Boolean), [recipients]);
  const invalid = list.find((r) => !EMAIL.test(r));

  const save = async () => {
    if (!target) return;
    if (list.length === 0) return setError(t('rpt.sch.needRecipients'));
    if (invalid) return setError(t('rpt.sch.badEmail', { email: invalid }));
    if (frequency === 'weekly' && days.length === 0) return setError(t('rpt.sch.needDays'));
    const h = Number(hours);
    if (frequency === 'hours' && !(h >= 1 && h <= 168)) return setError(t('rpt.sch.badHours'));
    if (startsOn && endsOn && endsOn < startsOn) return setError(t('rpt.sch.badDates'));
    const body: ScheduleInput = {
      reportKind: target.kind, reportKey: target.key, name: name.trim() || target.name, frequency,
      everyHours: frequency === 'hours' ? h : null, runTime: runTime || null,
      daysOfWeek: frequency === 'weekly' ? days : null, dayOfMonth: frequency === 'monthly' ? Number(dayOfMonth) : null,
      timeZone, startsOn: startsOn || null, endsOn: endsOn || null, period, branchId: branchId ? Number(branchId) : null,
      quick: existing?.quick ?? target.quick ?? null, recipients: list, format, lang: language,
    };
    setSaving(true);
    setError(null);
    try {
      const saved = existing ? await reportService.scheduleUpdate(existing.id, body) : await reportService.scheduleCreate(body);
      success(existing ? t('rpt.sch.updated') : t('rpt.sch.created'));
      onSaved(saved);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const freqOptions = (['hours', 'daily', 'weekly', 'monthly'] as const).map((f) => ({ value: f, label: t(`rpt.sch.freq.${f}` as TranslationKey) }));
  const hourOptions = ['1', '6', '12'].map((h) => ({ value: h, label: t('rpt.sch.everyN', { n: h }) }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? t('rpt.sch.editTitle') : t('rpt.sch.newTitle')}
      description={target?.name}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button onClick={save} loading={saving} data-testid="schedule-save">{t('common.save')}</Button>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2" data-testid="schedule-dialog">
        {error && <Alert tone="danger" className="sm:col-span-2">{error}</Alert>}
        <FormField label={t('rpt.sch.name')} className="sm:col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} />
        </FormField>
        <FormField label={t('rpt.sch.frequency')}>
          <Select value={frequency} onChange={(v) => setFrequency(v as ScheduleInput['frequency'])} options={freqOptions} />
        </FormField>
        {frequency === 'hours' ? (
          <FormField label={t('rpt.sch.every')} hint={t('rpt.sch.everyHint')}>
            <div className="flex gap-2">
              <Select value={['1', '6', '12'].includes(hours) ? hours : ''} onChange={(v) => setHours(v)} options={hourOptions} placeholder={t('rpt.sch.custom')} className="flex-1" />
              <Input type="number" min={1} max={168} value={hours} onChange={(e) => setHours(e.target.value)} className="w-24" data-testid="schedule-hours" />
            </div>
          </FormField>
        ) : (
          <FormField label={t('rpt.sch.time')}>
            <Input type="time" value={runTime} onChange={(e) => setRunTime(e.target.value)} data-testid="schedule-time" />
          </FormField>
        )}
        {frequency === 'hours' && (
          <FormField label={t('rpt.sch.startAt')} hint={t('rpt.sch.startAtHint')}>
            <Input type="time" value={runTime} onChange={(e) => setRunTime(e.target.value)} />
          </FormField>
        )}
        {frequency === 'weekly' && (
          <FormField label={t('rpt.sch.days')} className="sm:col-span-2">
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d) => {
                const on = days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d].sort())}
                    className={`h-9 min-w-[3.25rem] rounded-md border px-2 text-sm font-medium ${on ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600 hover:bg-ink-50'}`}
                  >
                    {t(`rpt.sch.day.${d}` as TranslationKey)}
                  </button>
                );
              })}
            </div>
          </FormField>
        )}
        {frequency === 'monthly' && (
          <FormField label={t('rpt.sch.dayOfMonth')} hint={t('rpt.sch.dayOfMonthHint')}>
            <Select value={dayOfMonth} onChange={setDayOfMonth} options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
          </FormField>
        )}
        <FormField label={t('rpt.sch.timeZone')}>
          <Select value={timeZone} onChange={setTimeZone} options={timeZones.map((z) => ({ value: z, label: z }))} />
        </FormField>
        <FormField label={t('rpt.sch.period')} hint={t('rpt.sch.periodHint')}>
          <Select value={period} onChange={setPeriod} options={periods.map((p) => ({ value: p, label: t(`rpt.period.${p}` as TranslationKey) }))} />
        </FormField>
        <FormField label={t('rpt.branch')}>
          <Select value={branchId} onChange={setBranchId} isClearable placeholder={t('rpt.allBranches')}
            options={branches.map((b) => ({ value: String(b.id), label: language === 'ar' ? b.nameAr : b.nameEn }))} />
        </FormField>
        <FormField label={t('rpt.sch.startsOn')} showOptional>
          <DatePicker value={startsOn} onChange={setStartsOn} />
        </FormField>
        <FormField label={t('rpt.sch.endsOn')} showOptional>
          <DatePicker value={endsOn} onChange={setEndsOn} min={startsOn || undefined} />
        </FormField>
        <FormField label={t('rpt.sch.format')}>
          <Select value={format} onChange={(v) => setFormat(v as ReportFormat)} options={[{ value: 'pdf', label: 'PDF' }, { value: 'xlsx', label: 'Excel (.xlsx)' }, { value: 'csv', label: 'CSV' }]} />
        </FormField>
        <FormField label={t('rpt.sch.recipients')} hint={t('rpt.sch.recipientsHint')} className="sm:col-span-2" error={invalid ? t('rpt.sch.badEmail', { email: invalid }) : undefined}>
          <Textarea rows={3} value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@business.sa" data-testid="schedule-recipients" dir="ltr" />
        </FormField>
      </div>
    </Modal>
  );
}
