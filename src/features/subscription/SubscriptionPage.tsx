import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Check, CheckCircle2, Clock, CreditCard, Info, Loader2, Tag, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Input, Modal, PageHeader, type BadgeTone } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { IN_APP } from '@/config/appMode';
import { cn } from '@/lib/cn';
import {
  billingService, useSubscription, type BillingInvoice, type Cycle, type PlanCard, type PlansView, type Quote,
} from '@/services/billingService';

const STATUS_TONE: Record<string, BadgeTone> = { trial: 'info', active: 'success', expired: 'danger', free: 'neutral', suspended: 'danger' };
const sar = (h: number | null | undefined) => ((h ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: (h ?? 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });

/**
 * Plans and payment. The comparison is the approved proposal (Free / Basic / Management), drawn from the server so
 * Ayn can change it. Paying opens Moyasar's page; coming back with ?paid=ID asks the server to check with Moyasar.
 */
export default function SubscriptionPage() {
  const { t, language } = useTranslation();
  const tk = useCallback((k: string, v?: Record<string, string | number>) => t(`subscription.${k}` as TranslationKey, v), [t]);
  const toast = useToast();
  const sub = useSubscription();
  const [params, setParams] = useSearchParams();
  const [plans, setPlans] = useState<PlansView | null>(null);
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [coupon, setCoupon] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const ar = language === 'ar';
  const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(ar ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium' }) : '—');

  useEffect(() => { void billingService.plans().then(setPlans); void billingService.invoices().then(setInvoices).catch(() => undefined); void billingService.state(true); }, []);
  useEffect(() => { if (sub?.cycle) setCycle(sub.cycle); }, [sub?.cycle]);

  /* Back from Moyasar (?paid=ID), or paying from the Android app (the payment page opens in the phone's browser and
     returns there): ask the server to check the invoice until Moyasar confirms it. */
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  useEffect(() => {
    const id = params.get('paid') ?? waitingFor;
    if (!id) return;
    setChecking(id);
    let tries = 0, stop = false;
    const tick = async () => {
      try {
        const r = await billingService.verify(id);
        if (r.status === 'paid') { toast.success(tk('paidToast')); setChecking(null); setWaitingFor(null); setParams({}, { replace: true }); void billingService.invoices().then(setInvoices); return; }
        if (['expired', 'failed', 'cancelled'].includes(r.status)) { toast.error(tk('notPaid')); setChecking(null); setWaitingFor(null); setParams({}, { replace: true }); return; }
      } catch { /* keep trying for a little while */ }
      /* About 1 minute after coming back; up to 10 minutes while the app waits for the browser. */
      if (!stop && ++tries < (waitingFor ? 120 : 20)) setTimeout(tick, waitingFor ? 5000 : 3000); else if (!stop) setChecking(null);
    };
    void tick();
    return () => { stop = true; };
  }, [params, waitingFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (p: PlanCard) => {
    setBusy(p.code);
    try { setQuote(await billingService.quote(p.code, cycle, coupon.trim())); }
    catch (e) { toast.error(tk('quoteFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };
  const pay = async () => {
    if (!quote) return;
    setBusy('pay');
    try {
      const r = await billingService.checkout(quote.planCode, quote.cycle, quote.couponCode ?? undefined);
      if (r.paid) { await billingService.state(true); setQuote(null); toast.success(tk('paidToast')); void billingService.invoices().then(setInvoices); return; }
      if (r.url) {
        if (IN_APP) { setQuote(null); setWaitingFor(r.invoiceId); }
        window.location.assign(r.url);
      }
    } catch (e) { toast.error(tk('payFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };
  const goFree = async () => {
    setBusy('free');
    try { await billingService.continueFree(); toast.success(tk('freeToast')); } catch (e) { toast.error(tk('freeFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };

  const cols = plans?.plans ?? [];
  const isCurrent = (p: PlanCard) => sub && sub.planCode === p.code && sub.status !== 'trial';
  const label = (p: PlanCard) => {
    if (!sub || p.isFree) return '';
    if (sub.planCode === p.code && sub.status === 'active') return tk('renew');
    if (sub.planCode === p.code && sub.status === 'expired') return tk('renew');
    return tk('choose');
  };
  const price = (p: PlanCard) => (cycle === 'annual' ? p.annualH : p.monthlyH);
  const usedPct = sub?.limits.salesPerYear && sub.salesThisYear != null ? Math.min(100, Math.round((sub.salesThisYear * 100) / sub.limits.salesPerYear)) : null;
  const statusText = useMemo(() => {
    if (!sub) return '';
    const v = { days: Math.max(0, sub.daysLeft ?? 0), date: fmt(sub.endsUtc), hours: sub.graceHours };
    const graceOver = sub.status === 'expired' && !(sub.graceUntilUtc && new Date(sub.graceUntilUtc) > new Date());
    return tk(`statusText.${graceOver ? 'expired_done' : sub.status}`, v);
  }, [sub, language]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-4" data-testid="subscription-page">
      <PageHeader title={tk('title')} description={tk('description')} />
      {checking && <Alert tone="info" compact><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{tk('checking')}</Alert>}
      {sub?.demo && <Alert tone="info" compact>{tk('demo')}</Alert>}

      {sub && (
        <Card data-testid="sub-status" data-status={sub.status}>
          <CardBody className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-lg font-semibold text-ink-900">{ar ? sub.planNameAr : sub.planNameEn}</span>
              <Badge tone={STATUS_TONE[sub.status] ?? 'neutral'} dot>{tk(`status.${sub.status}`)}</Badge>
              {sub.cycle && <Badge tone="neutral">{tk(`cycle.${sub.cycle}`)}</Badge>}
              <span className="flex-1" />
              {(sub.status === 'expired' || sub.status === 'trial') && !sub.demo && (
                <Button size="sm" variant="ghost" onClick={() => void goFree()} disabled={!!busy} data-testid="go-free">{tk('continueFree')}</Button>
              )}
            </div>
            <p className={cn('flex items-start gap-2 text-sm', sub.status === 'expired' || sub.status === 'suspended' ? 'text-danger-700' : 'text-ink-700')} data-testid="sub-status-text">
              {sub.status === 'expired' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Clock className="mt-0.5 h-4 w-4 shrink-0" />}{statusText}
            </p>
            {usedPct !== null && (
              <div className="space-y-1" data-testid="sales-usage">
                <div className="flex justify-between text-xs text-ink-600"><span>{tk('salesUsed', { used: sub.salesThisYear ?? 0, cap: sub.limits.salesPerYear ?? 0 })}</span><span className="numeric">{usedPct}%</span></div>
                <div className="h-2 overflow-hidden rounded-full bg-ink-100"><div className={cn('h-full', usedPct >= 100 ? 'bg-danger-500' : usedPct >= 80 ? 'bg-warning-500' : 'bg-brand-500')} style={{ width: `${usedPct}%` }} /></div>
              </div>
            )}
            {((sub.lockedPriceH && (sub.status === 'active' || sub.status === 'expired')) || sub.discountPct || sub.discountPriceH) && (
              <p className="text-xs text-ink-500" data-testid="price-note">
                {sub.lockedPriceH && (sub.status === 'active' || sub.status === 'expired') ? tk('lockedPrice', { price: sar(sub.lockedPriceH), cycle: tk(`per.${sub.lockedCycle ?? 'monthly'}`) }) : ''}
                {sub.discountPriceH ? ` ${tk('specialPrice', { price: sar(sub.discountPriceH) })}` : sub.discountPct ? ` ${tk('discountPct', { pct: sub.discountPct })}` : ''}
              </p>
            )}
          </CardBody>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-ink-200 bg-white p-0.5" role="radiogroup" aria-label={tk('billing')}>
          {(['monthly', 'annual'] as Cycle[]).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={cycle === c} onClick={() => setCycle(c)} data-cycle={c}
              className={cn('rounded-md px-3 py-1.5 text-sm', cycle === c ? 'bg-brand-600 font-semibold text-white' : 'text-ink-700')}>{tk(`cycle.${c}`)}</button>
          ))}
        </div>
        {cycle === 'annual' && <span className="text-xs text-success-700">{tk('annualSaves')}</span>}
        <span className="flex-1" />
        <div className="flex items-center gap-2">
          <Tag className="h-4 w-4 text-ink-400" />
          <Input inputSize="sm" className="w-36" value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} placeholder={tk('coupon')} data-testid="coupon" />
        </div>
      </div>

      {plans && (
        <Card className="overflow-hidden" data-testid="plan-table">
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-xs sm:text-sm">
              <thead>
                <tr className="bg-ink-50">
                  <th className="w-[40%] p-2 text-start align-bottom font-semibold text-ink-700 sm:w-auto sm:p-3">{tk('featureCol')}</th>
                  {cols.map((p) => (
                    <th key={p.code} className={cn('px-1 py-2 text-center align-bottom sm:p-3', isCurrent(p) && 'bg-brand-50')} data-plan={p.code}>
                      <div className="hyphens-auto break-words text-[11px] font-semibold leading-tight text-ink-900 sm:text-sm" lang={ar ? "ar" : "en"}>{ar ? p.nameAr : p.nameEn}</div>
                      <div className="numeric text-base font-bold text-ink-900 sm:text-2xl">{p.isFree ? '0' : sar(price(p))}</div>
                      <div className="text-[10px] font-normal leading-tight text-ink-500 sm:text-[11px]">{p.isFree ? tk('salesYear', { n: (p.limits.salesPerYear ?? 0).toLocaleString('en-US') }) : `${tk('sarPer')} ${tk(`per.${cycle}`)}`}</div>
                      {isCurrent(p) && <Badge tone="success" className="mt-1">{tk('current')}</Badge>}
                      {sub?.status === 'trial' && sub.planCode === p.code && <Badge tone="info" className="mt-1">{tk('status.trial')}</Badge>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {plans.features.map((f, i) => (
                  <Row key={f.key} label={ar ? f.nameAr : f.nameEn} odd={i % 2 === 1} cells={cols.map((p) => p.features.includes(f.key))} current={cols.map((p) => !!isCurrent(p))} />
                ))}
                <Row label={tk('noCap')} odd cells={cols.map((p) => p.limits.salesPerYear == null)} current={cols.map((p) => !!isCurrent(p))} />
                <tr>
                  <td className="p-2 sm:p-3" />
                  {cols.map((p) => (
                    <td key={p.code} className={cn('px-1 py-2 text-center sm:p-3', isCurrent(p) && 'bg-brand-50')}>
                      {!p.isFree && (
                        <Button size="sm" className="w-full" variant={sub?.planCode === p.code ? 'primary' : 'outline'} disabled={!!busy || !!sub?.demo || sub?.paymentsReady === false}
                          onClick={() => void choose(p)} data-testid={`choose-${p.code}`}>
                          {busy === p.code ? <Loader2 className="h-4 w-4 animate-spin" /> : label(p)}
                        </Button>
                      )}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {sub && !sub.paymentsReady && !sub.demo && <Alert tone="warning" compact>{tk('paymentsOff')}</Alert>}

      <div className="grid gap-3 md:grid-cols-2">
        <Card><CardBody className="space-y-1">
          <h2 className="font-semibold text-ink-900">{tk('trialTitle', { days: sub?.trialDays ?? 15 })}</h2>
          <p className="text-sm text-ink-600">{tk('trialText')}</p>
        </CardBody></Card>
        <Card className="border-s-4 border-s-warning-500"><CardBody className="space-y-1">
          <h2 className="font-semibold text-ink-900">{tk('expiryTitle')}</h2>
          <p className="text-sm text-ink-600">{tk('expiryText', { hours: sub?.graceHours ?? 24 })}</p>
        </CardBody></Card>
      </div>

      {invoices.length > 0 && (
        <Card data-testid="sub-invoices"><CardBody className="space-y-2">
          <h2 className="font-semibold text-ink-900">{tk('payments')}</h2>
          <div className="divide-y divide-ink-100 text-sm">
            {invoices.map((i) => (
              <div key={i.invoiceId} className="flex flex-wrap items-center gap-3 py-2">
                <Badge tone={i.status === 'paid' ? 'success' : i.status === 'pending' ? 'warning' : 'neutral'}>{tk(`invoice.${i.status}`)}</Badge>
                <span className="text-ink-800">{i.plan} · {tk(`cycle.${i.cycle}`)}</span>
                <span className="numeric text-ink-800">{sar(i.amountH)} {tk('sar')}</span>
                <span className="flex-1" />
                <span className="text-xs text-ink-500">{i.status === 'paid' ? `${fmt(i.periodStartUtc)} → ${fmt(i.periodEndUtc)}` : fmt(i.createdAtUtc)}</span>
              </div>
            ))}
          </div>
        </CardBody></Card>
      )}
      <p className="text-xs text-ink-500">{tk('footnote')}</p>

      <Modal open={!!quote} onClose={() => setQuote(null)} title={quote ? tk('payTitle', { plan: cols.find((p) => p.code === quote.planCode)?.[ar ? 'nameAr' : 'nameEn'] ?? quote.planCode }) : ''} size="sm"
        footer={<>
          <Button variant="outline" onClick={() => setQuote(null)}>{tk('back')}</Button>
          <Button leadingIcon={<CreditCard />} onClick={() => void pay()} disabled={busy === 'pay'} data-testid="pay">{quote?.amountH ? tk('payNow', { amount: sar(quote.amountH) }) : tk('confirmFree')}</Button>
        </>}>
        {quote && (
          <div className="space-y-2 text-sm" data-testid="quote">
            <Line label={tk('q.list', { cycle: tk(`per.${quote.cycle}`) })} value={sar(quote.listPriceH)} />
            {quote.keepsOldPrice && <Line label={tk('q.kept')} value={sar(quote.lockedPriceH)} good />}
            {quote.clientDiscountH > 0 && <Line label={tk('q.client')} value={`−${sar(quote.clientDiscountH)}`} good />}
            {quote.couponDiscountH > 0 && <Line label={tk('q.coupon', { code: quote.couponCode ?? '' })} value={`−${sar(quote.couponDiscountH)}`} good />}
            {quote.couponError && <p className="flex items-center gap-1 text-xs text-danger-700"><X className="h-3 w-3" />{quote.couponError}</p>}
            {quote.creditH > 0 && <Line label={tk('q.credit')} value={`−${sar(Math.min(quote.creditH, quote.lockedPriceH - quote.clientDiscountH - quote.couponDiscountH))}`} good />}
            <div className="border-t border-ink-200 pt-2"><Line label={tk('q.total')} value={`${sar(quote.amountH)} ${tk('sar')}`} strong /></div>
            <p className="flex items-start gap-1 text-xs text-ink-500"><Info className="mt-0.5 h-3 w-3 shrink-0" />
              {tk('q.period', { from: fmt(quote.periodStartUtc), to: fmt(quote.periodEndUtc) })}{quote.bonusDays > 0 ? ` ${tk('q.bonus', { days: quote.bonusDays })}` : ''}</p>
            <p className="text-xs text-ink-500">{tk('q.moyasar')}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

function Row({ label, cells, odd, current }: { label: string; cells: boolean[]; odd?: boolean; current: boolean[] }) {
  return (
    <tr className={cn('border-t border-ink-100', odd && 'bg-ink-50/40')}>
      <td className="break-words p-2 text-ink-800 sm:p-3">{label}</td>
      {cells.map((on, i) => (
        <td key={i} className={cn('px-1 py-2 text-center sm:p-3', current[i] && 'bg-brand-50/60')} data-on={on}>
          {on
            ? <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-success-50 text-success-700"><Check className="h-4 w-4" /></span>
            : <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-danger-50 text-danger-600"><X className="h-4 w-4" /></span>}
        </td>
      ))}
    </tr>
  );
}

function Line({ label, value, good, strong }: { label: string; value: string; good?: boolean; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3', strong && 'text-base font-semibold')}>
      <span className="text-ink-700">{label}</span>
      <span className={cn('numeric', good ? 'text-success-700' : 'text-ink-900')}>{good && <CheckCircle2 className="me-1 inline h-3 w-3" />}{value}</span>
    </div>
  );
}
