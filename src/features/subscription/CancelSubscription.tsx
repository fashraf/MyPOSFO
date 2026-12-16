import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BarChart3, Building2, CalendarClock, CalendarDays, Check, Download, FileCheck2, Gift, Package, Receipt, RotateCcw,
  ShoppingBag, Sparkles, TrendingUp, Users, Wallet, X,
} from 'lucide-react';
import { Alert, Button, Checkbox, Modal, Textarea } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { billingService, type CancelResult, type CancelScreen, type Subscription } from '@/services/billingService';
import { HttpError } from '@/services/http';
import { TermsDialog } from '@/features/legal/TermsDialog';

const sar = (h: number | null | undefined) => ((h ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: (h ?? 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });
const METHOD: Record<string, string> = { creditcard: 'card', applepay: 'Apple Pay', stcpay: 'STC Pay' };

/**
 * "Cancel subscription" on the Subscription page, and the note with "Keep my subscription" once a cancellation is set
 * for the end date. The dialog walks through three short steps: the client's time with Nazad (with an Excel report of
 * their activity), what changes, and the refund (exact amount, the fee, where the money goes) with a reason and a tick.
 * The server works out the amount; if it changed since it was shown, the server refuses and the new amount is shown.
 */
export function CancelSubscription({ sub, onChanged }: { sub: Subscription; onChanged: () => void }) {
  const { t, language } = useTranslation();
  const tc = useCallback((k: string, v?: Record<string, string | number>) => t(`cancel.${k}` as TranslationKey, v), [t]);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const ar = language === 'ar';
  const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(ar ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium' }) : '—');

  /* Once open, the dialog stays until it is closed: cancelling moves the plan to Free, which would otherwise hide it
     before the confirmation is shown. */
  if (open) return <CancelDialog onClose={() => setOpen(false)} onDone={onChanged} />;
  if (sub.demo || !billingService.canCancel()) return null;
  const paid = sub.status === 'active' && sub.planCode !== 'Free';
  if (!paid && sub.status !== 'trial') return null;

  if (sub.cancelAtPeriodEnd) {
    return (
      <div data-testid="cancel-scheduled">
      <Alert tone="warning" compact>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2"><CalendarClock className="h-4 w-4" />{tc('scheduled', { date: fmt(sub.endsUtc) })}</span>
          <Button size="sm" variant="secondary" data-testid="cancel-undo" onClick={async () => {
            try { await billingService.undoCancel(); await billingService.state(true); toast.success(tc('undone')); onChanged(); } catch (e) { toast.error(tc('unavailable'), e instanceof Error ? e.message : ''); }
          }}>{tc('undo')}</Button>
        </div>
      </Alert>
      </div>
    );
  }
  return (
    <>
      <Button size="sm" variant="ghost" className="text-danger-700 hover:bg-danger-50" onClick={() => setOpen(true)} data-testid="cancel-open"
        leadingIcon={<X aria-hidden />}>{tc('open')}</Button>
    </>
  );
}

function CancelDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t, language } = useTranslation();
  const tc = useCallback((k: string, v?: Record<string, string | number>) => t(`cancel.${k}` as TranslationKey, v), [t]);
  const toast = useToast();
  const ar = language === 'ar';
  const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(ar ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium' }) : '—');
  const [screen, setScreen] = useState<CancelScreen | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<'now' | 'period_end'>('period_end');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CancelResult | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const s = await billingService.cancelScreen();
      setScreen(s);
      if (s.quote?.recommended) setMode(s.quote.recommended);
    } catch (e) { setFailed(e instanceof Error ? e.message : tc('unavailable')); }
  }, [tc]);
  useEffect(() => { void load(); }, [load]);

  const q = screen?.quote;
  const planName = screen?.plan ? (ar ? screen.plan.nameAr : screen.plan.nameEn) : '';
  const freeName = screen?.freePlan ? (ar ? screen.freePlan.nameAr : screen.freePlan.nameEn) : 'Free';
  const refundNow = mode === 'now' ? q?.refundH ?? 0 : 0;

  const submit = async () => {
    if (!q) return;
    setBusy(true);
    try {
      const r = await billingService.cancel({ mode, reason, comment: comment.trim() || undefined, confirmRefundH: mode === 'now' ? q.refundH : undefined });
      setResult(r); onDone();
    } catch (e) {
      if (e instanceof HttpError && e.code === 'quote_changed') { toast.error(tc('changed')); setSure(false); await load(); }
      else toast.error(tc('unavailable'), e instanceof Error ? e.message : '');
    } finally { setBusy(false); }
  };

  const download = async () => {
    setDownloading(true);
    try { await billingService.downloadReport(); } catch { toast.error(tc('excelFailed')); } finally { setDownloading(false); }
  };

  const steps = [tc('steps.journey'), tc('steps.lose'), tc('steps.refund')];
  const footer = result ? (
    <Button onClick={onClose} data-testid="cancel-close">{tc('done.close')}</Button>
  ) : (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <Button variant="secondary" onClick={onClose} data-testid="cancel-keep">{tc('keep')}</Button>
      <div className="flex gap-2">
        {step > 0 && <Button variant="ghost" onClick={() => setStep(step - 1)} leadingIcon={<ArrowLeft className="flip-rtl" aria-hidden />}>{tc('back')}</Button>}
        {step < 2
          ? <Button onClick={() => setStep(step + 1)} disabled={!q} data-testid="cancel-next" trailingIcon={<ArrowRight className="flip-rtl" aria-hidden />}>{tc('next')}</Button>
          : <Button variant="danger" onClick={() => void submit()} disabled={!reason || !sure || busy || !q?.canCancel} data-testid="cancel-submit">{busy ? tc('submitting') : tc('submit')}</Button>}
      </div>
    </div>
  );

  return (
    <Modal open onClose={onClose} size="lg" title={tc('title')} footer={footer} dismissible={!busy}>
      {failed ? <Alert tone="danger">{failed}</Alert> : !screen ? <p className="py-8 text-center text-sm text-ink-500">…</p> : result ? (
        /* ---------------- done */
        <div className="space-y-3 py-2 text-center" data-testid="cancel-done" data-mode={result.mode}>
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-success-50 text-success-700"><Check className="h-6 w-6" /></span>
          {result.mode === 'now' ? (
            <>
              <p className="text-base font-semibold text-ink-900">{tc('done.now')}</p>
              {result.refundH > 0 && <p className="text-sm text-ink-700">{tc('done.refund', { amount: sar(result.refundH) })}</p>}
              {result.refundH > 0 && result.review && <p className="text-sm text-ink-500">{tc('done.review')}</p>}
            </>
          ) : <p className="text-base font-semibold text-ink-900">{tc('done.end', { date: fmt(q?.endsUtc), plan: freeName })}</p>}
        </div>
      ) : (
        <div className="space-y-4">
          {/* step bar */}
          <ol className="grid grid-cols-3 gap-2" aria-label={tc('title')}>
            {steps.map((label, i) => (
              <li key={label} className={cn('rounded-full px-2 py-1 text-center text-xs font-medium', i === step ? 'bg-brand-600 text-white' : i < step ? 'bg-brand-50 text-brand-800' : 'bg-ink-100 text-ink-500')}>
                <span className="numeric">{i + 1}</span> · {label}
              </li>
            ))}
          </ol>

          {step === 0 && <Journey screen={screen} tc={tc} fmt={fmt} onDownload={() => void download()} downloading={downloading} />}

          {step === 1 && (
            <div className="grid gap-3 sm:grid-cols-2" data-testid="cancel-lose">
              <section className="rounded-xl border border-danger-200 bg-danger-50/40 p-3">
                <h3 className="mb-2 text-sm font-semibold text-danger-800">{tc('lose.title')}</h3>
                {screen.lostFeatures.length === 0 ? <p className="text-sm text-ink-600">{tc('lose.none')}</p> : (
                  <ul className="space-y-1.5">
                    {screen.lostFeatures.map((f) => (
                      <li key={f.key} className="flex items-start gap-2 text-sm text-ink-800" data-lost={f.key}><X className="mt-0.5 h-4 w-4 shrink-0 text-danger-600" />{ar ? f.nameAr : f.nameEn}</li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="rounded-xl border border-success-200 bg-success-50/40 p-3">
                <h3 className="mb-2 text-sm font-semibold text-success-800">{tc('lose.keepTitle')}</h3>
                <ul className="space-y-1.5 text-sm text-ink-800">
                  {[tc('lose.keep1'), tc('lose.keep2', { plan: freeName }), tc('lose.keep3')].map((x) => (
                    <li key={x} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success-600" />{x}</li>
                  ))}
                </ul>
              </section>
            </div>
          )}

          {step === 2 && q && (
            <div className="space-y-3" data-testid="cancel-refund">
              {/* the two ways to stop */}
              <div className="grid gap-2" role="radiogroup">
                {q.modes.map((m) => {
                  const on = mode === m;
                  return (
                    <button key={m} type="button" role="radio" aria-checked={on} onClick={() => { setMode(m); setSure(false); }} data-mode={m}
                      className={cn('flex items-start gap-3 rounded-xl border p-3 text-start transition', on ? 'border-brand-600 bg-brand-50/60 ring-1 ring-brand-600' : 'border-ink-200 hover:border-ink-400')}>
                      <span className={cn('mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2', on ? 'border-brand-600' : 'border-ink-300')}>{on && <span className="h-2.5 w-2.5 rounded-full bg-brand-600" />}</span>
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-ink-900">
                          {m === 'now' ? (q.status === 'trial' ? tc('trialNow', { plan: freeName }) : q.refundH > 0 ? tc('refund.nowRefund', { amount: sar(q.refundH) }) : tc('refund.nowNone')) : tc('refund.end', { date: fmt(q.endsUtc) })}
                        </span>
                        {m === 'period_end' && <span className="mt-0.5 block text-xs text-ink-600">{tc('refund.endHint')}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* the amount, line by line */}
              {mode === 'now' && q.lines.length > 0 && (
                <div className="rounded-xl border border-ink-200 p-3 text-sm" data-testid="refund-breakdown">
                  {q.moneyBack && <p className="mb-2 flex items-center gap-2 rounded-lg bg-success-50 px-2.5 py-1.5 text-success-800"><Gift className="h-4 w-4" />{tc('refund.moneyBack', { days: screen.policy.moneyBackDays })}</p>}
                  {q.lines.map((l) => (
                    <div key={l.invoiceId} className="space-y-1 border-b border-ink-100 pb-2 last:border-0">
                      <div className="flex justify-between text-xs text-ink-500"><span>{tc(`refund.rules.${l.rule}`)}</span><span>{tc('refund.period', { from: fmt(l.startUtc), to: fmt(l.endUtc) })}</span></div>
                      <Row label={tc('refund.paid')} value={sar(l.paidH)} />
                      <Row label={tc('refund.used', { days: l.usedDays, total: l.totalDays })} value={'− ' + sar(l.usedH)} />
                    </div>
                  ))}
                  {q.feeH > 0 && <Row label={tc('refund.fee', { pct: screen.policy.feePct })} value={'− ' + sar(q.feeH)} />}
                  <div className="mt-2 flex items-center justify-between rounded-lg bg-brand-50 px-3 py-2 text-base font-semibold text-brand-900" data-testid="refund-total">
                    <span className="flex items-center gap-2"><Wallet className="h-4 w-4" />{tc('refund.back')}</span>
                    <span className="numeric">{sar(refundNow)} SAR</span>
                  </div>
                  {q.belowMinimum && <p className="mt-2 text-xs text-ink-500">{tc('refund.below', { min: sar(screen.policy.minRefundH) })}</p>}
                  {refundNow > 0 && (
                    <ul className="mt-2 space-y-1 text-xs text-ink-600">
                      <li className="flex gap-1.5"><RotateCcw className="h-3.5 w-3.5 shrink-0" />
                        {q.lines[0]?.method ? tc('refund.to', { method: METHOD[q.lines[0].method] ?? q.lines[0].method, masked: q.lines[0].masked ?? '' }) : tc('refund.toSame')}</li>
                      <li className="flex gap-1.5"><CalendarDays className="h-3.5 w-3.5 shrink-0" />{tc('refund.when')}</li>
                      {q.reviewRefunds && <li className="flex gap-1.5"><FileCheck2 className="h-3.5 w-3.5 shrink-0" />{tc('refund.review')}</li>}
                    </ul>
                  )}
                </div>
              )}
              <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setPolicyOpen(true)}>{tc('refund.policy')}</button>

              {/* why */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-ink-800">{tc('reason.label')}</label>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" data-testid="cancel-reasons">
                  {screen.reasons.map((r) => (
                    <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason(r)} data-reason={r}
                      className={cn('rounded-full border px-3 py-1.5 text-sm', reason === r ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 text-ink-700 hover:bg-ink-50')}>{tc(`reason.${r}`)}</button>
                  ))}
                </div>
                <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={tc('reason.comment')} maxLength={1000} />
              </div>
              <Checkbox checked={sure} onChange={(e) => setSure(e.target.checked)} data-testid="cancel-sure"
                label={mode === 'now' ? tc('confirmNow', { plan: planName }) : tc('confirmEnd', { plan: planName, date: fmt(q.endsUtc) })} />
            </div>
          )}
        </div>
      )}
      <TermsDialog open={policyOpen} tab="cancellation" onClose={() => setPolicyOpen(false)} />
    </Modal>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><span className="text-ink-600">{label}</span><span className="numeric text-ink-900">{value}</span></div>;
}

function Journey({ screen, tc, fmt, onDownload, downloading }: {
  screen: CancelScreen; tc: (k: string, v?: Record<string, string | number>) => string; fmt: (iso?: string | null) => string;
  onDownload: () => void; downloading: boolean;
}) {
  const j = screen.journey;
  const n = (v: number) => v.toLocaleString('en-US');
  const month = j.bestMonth ? new Date(j.bestMonth + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : '—';
  const tiles = [
    { icon: CalendarDays, label: tc('journey.since'), value: fmt(j.sinceUtc), sub: tc('journey.days', { n: n(j.days) }) },
    { icon: ShoppingBag, label: tc('journey.orders'), value: n(j.orders) },
    { icon: TrendingUp, label: tc('journey.sales'), value: `${sar(j.salesH)} SAR` },
    { icon: BarChart3, label: tc('journey.average'), value: `${sar(j.averageH)} SAR` },
    { icon: Users, label: tc('journey.users'), value: n(j.users) },
    { icon: Building2, label: tc('journey.branches'), value: n(j.branches) },
    { icon: Package, label: tc('journey.items'), value: n(j.items) },
    { icon: Receipt, label: tc('journey.zatca'), value: n(j.zatcaInvoices) },
    { icon: Sparkles, label: tc('journey.best'), value: month, sub: j.bestMonthH ? `${sar(j.bestMonthH)} SAR` : undefined },
  ];
  return (
    <div className="space-y-3" data-testid="cancel-journey">
      <p className="text-sm text-ink-600">{tc('journey.thanks')}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {tiles.map(({ icon: Icon, label, value, sub }) => (
          <div key={label} className="rounded-xl border border-ink-200 bg-surface p-2.5">
            <div className="flex items-center gap-1.5 text-xs text-ink-500"><Icon className="h-3.5 w-3.5" />{label}</div>
            <div className="numeric mt-1 truncate text-base font-semibold text-ink-900">{value}</div>
            {sub && <div className="numeric text-xs text-ink-500">{sub}</div>}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-200 bg-brand-50/50 p-3">
        <p className="min-w-0 flex-1 text-xs text-ink-600">{tc('excelHint')}</p>
        <Button size="sm" variant="secondary" onClick={onDownload} disabled={downloading} data-testid="cancel-excel" leadingIcon={<Download aria-hidden />}>{tc('excel')}</Button>
      </div>
    </div>
  );
}
