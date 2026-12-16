import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, CalendarDays, Check, CheckCircle2, ChevronDown, Clock, CreditCard, Loader2, Lock, Minus, Plus, ShieldCheck, Sparkles, Tag, X,
} from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Input, Modal, PageHeader, type BadgeTone } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { IN_APP } from '@/config/appMode';
import { cn } from '@/lib/cn';
import { CancelSubscription } from './CancelSubscription';
import {
  billingService, loadMoyasar, useSubscription, type BillingInvoice, type CheckoutResult, type Cycle, type PaymentStep, type PlanCard, type PlansView, type Quote,
} from '@/services/billingService';

const STATUS_TONE: Record<string, BadgeTone> = { trial: 'info', active: 'success', expired: 'danger', free: 'neutral', suspended: 'danger' };
const sar = (h: number | null | undefined) => ((h ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: (h ?? 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });
const DAY = 86_400_000;

type MoyasarPayment = { id?: string; status?: string; source?: { type?: string; message?: string } };
type MoyasarApi = { init: (cfg: Record<string, unknown>) => void };

/**
 * Plan & payment.
 *  - Your package: what you have now, what it includes and lacks, and how far into the period you are.
 *  - Plans: Free / Basic / Management from the server (Ayn can change them), monthly or yearly.
 *  - Choosing a plan shows exactly what changes: features gained and lost, the dates, and the price worked out by the
 *    server. Paying opens Moyasar's form (mada, Visa, Mastercard, Apple Pay, STC Pay) right here; the server then
 *    checks the payment with Moyasar. Coming back from a bank page (?pay=ID&id=…) reports it and waits for the check.
 *  - Payments: receipt number, method, card, bank reference and every step of the payment.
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
  const [payment, setPayment] = useState<CheckoutResult | null>(null);
  const [formState, setFormState] = useState<'loading' | 'ready' | 'failed' | 'processing'>('loading');
  const [declined, setDeclined] = useState<string | null>(null);
  const [showCompare, setShowCompare] = useState(false);
  const ar = language === 'ar';
  const fmt = useCallback((iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(ar ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium' }) : '—'), [ar]);
  const refreshInvoices = useCallback(() => void billingService.invoices().then(setInvoices).catch(() => undefined), []);

  useEffect(() => { void billingService.plans().then(setPlans); refreshInvoices(); void billingService.state(true); }, [refreshInvoices]);
  useEffect(() => { if (sub?.cycle) setCycle(sub.cycle); }, [sub?.cycle]);

  /* Back from Moyasar: ?paid=ID (Moyasar's invoice page) or ?pay=ID&id=…&status=…&message=… (our form, after a bank
     or Apple Pay / STC Pay step). Also the Android app, where a bank page opens in the phone's browser: poll. */
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const finish = useCallback((ok: boolean, message?: string | null) => {
    setChecking(null); setWaitingFor(null); setParams({}, { replace: true }); refreshInvoices();
    if (ok) { toast.success(tk('paidToast')); setPayment(null); setQuote(null); }
    else toast.error(tk('notPaid'), message ?? '');
  }, [refreshInvoices, setParams, tk, toast]);
  useEffect(() => {
    const formId = params.get('pay');
    const id = params.get('paid') ?? formId ?? waitingFor;
    if (!id) return;
    setChecking(id);
    let tries = 0, stop = false;
    const tick = async () => {
      try {
        const r = formId && tries === 0
          ? await billingService.report(formId, { stage: 'returned', paymentId: params.get('id'), status: params.get('status'), message: params.get('message') })
          : await billingService.verify(id);
        if (r.status === 'paid') { finish(true); return; }
        if (['expired', 'failed', 'cancelled'].includes(r.status)) { finish(false, r.error); return; }
      } catch { /* keep trying for a little while */ }
      if (!stop && ++tries < (waitingFor ? 120 : 20)) setTimeout(tick, waitingFor ? 5000 : 3000); else if (!stop) setChecking(null);
    };
    void tick();
    return () => { stop = true; };
  }, [params, waitingFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (p: PlanCard) => {
    setBusy(p.code);
    try { setQuote(await billingService.quote(p.code, cycle, coupon.trim())); setDeclined(null); }
    catch (e) { toast.error(tk('quoteFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };

  const pay = async () => {
    if (!quote) return;
    setBusy('pay');
    try {
      const r = await billingService.checkout(quote.planCode, quote.cycle, quote.couponCode ?? undefined);
      if (r.paid) { await billingService.state(true); setQuote(null); toast.success(tk('paidToast')); refreshInvoices(); return; }
      if (r.mode === 'form' && r.form) { setDeclined(null); setFormState('loading'); setPayment(r); return; }
      if (r.url) {
        if (IN_APP) { setQuote(null); setWaitingFor(r.invoiceId); }
        window.location.assign(r.url);
      }
    } catch (e) { toast.error(tk('payFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };

  /* Moyasar's form, mounted in the payment step. The server gave the amount, description and our invoice number. */
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!payment?.form) return;
    const f = payment.form; const invoiceId = payment.invoiceId;
    let live = true;
    loadMoyasar().then(() => {
      if (!live || !formRef.current) return;
      formRef.current.innerHTML = '';
      const M = (window as unknown as { Moyasar: MoyasarApi }).Moyasar;
      M.init({
        element: formRef.current,
        amount: f.amount, currency: f.currency, description: f.description, publishable_api_key: f.publishableKey, callback_url: f.callbackUrl,
        methods: f.methods, supported_networks: f.networks, language: ar ? 'ar' : 'en', metadata: f.metadata,
        apple_pay: { country: 'SA', label: f.applePayLabel, validate_merchant_url: 'https://api.moyasar.com/v1/applepay/initiate' },
        /* Moyasar waits for this before any redirect, so the server knows the payment id even if the page closes. */
        on_completed: async (p: MoyasarPayment) => {
          setFormState('processing');
          try {
            const r = await billingService.report(invoiceId, { stage: 'completed', paymentId: p.id, status: p.status, message: p.source?.message, method: p.source?.type });
            if (r.status === 'paid') finish(true);
            else if (r.status === 'failed') { setDeclined(r.diagnosis ? (ar ? r.diagnosis.customerAr : r.diagnosis.customerEn) : r.error ?? p.source?.message ?? ''); setFormState('ready'); }
            else if (IN_APP) setWaitingFor(invoiceId);
          } catch { if (IN_APP) setWaitingFor(invoiceId); }
        },
        on_failure: async (error: unknown) => {
          const message = typeof error === 'string' ? error : (error as { message?: string })?.message ?? '';
          setDeclined(message);
          try {
            /* The server explains it in plain words (wrong code, card refused…): shown instead of Moyasar's text. */
            const r = await billingService.report(invoiceId, { stage: 'failed', message });
            if (r.diagnosis) setDeclined(ar ? r.diagnosis.customerAr : r.diagnosis.customerEn);
          } catch { /* recorded when possible */ }
        },
      });
      setFormState('ready');
    }).catch(() => live && setFormState('failed'));
    return () => { live = false; };
  }, [payment]); // eslint-disable-line react-hooks/exhaustive-deps

  const goFree = async () => {
    setBusy('free');
    try { await billingService.continueFree(); toast.success(tk('freeToast')); } catch (e) { toast.error(tk('freeFailed'), e instanceof Error ? e.message : ''); }
    finally { setBusy(null); }
  };

  const cols = plans?.plans ?? [];
  const allFeatures = plans?.features ?? [];
  const fname = (key: string) => { const f = allFeatures.find((x) => x.key === key); return f ? (ar ? f.nameAr : f.nameEn) : key; };
  const pname = (code: string) => { const p = cols.find((x) => x.code === code); return p ? (ar ? p.nameAr : p.nameEn) : code; };
  const isCurrent = (p: PlanCard) => !!sub && sub.planCode === p.code && sub.status !== 'trial';
  const price = (p: PlanCard) => (cycle === 'annual' ? p.annualH : p.monthlyH);
  const usedPct = sub?.limits.salesPerYear && sub.salesThisYear != null ? Math.min(100, Math.round((sub.salesThisYear * 100) / sub.limits.salesPerYear)) : null;
  const statusText = useMemo(() => {
    if (!sub) return '';
    const v = { days: Math.max(0, sub.daysLeft ?? 0), date: fmt(sub.endsUtc), hours: sub.graceHours };
    const graceOver = sub.status === 'expired' && !(sub.graceUntilUtc && new Date(sub.graceUntilUtc) > new Date());
    return tk(`statusText.${graceOver ? 'expired_done' : sub.status}`, v);
  }, [sub, fmt, tk]);
  const period = useMemo(() => {
    if (!sub?.startsUtc || !sub.endsUtc) return null;
    const a = new Date(sub.startsUtc).getTime(), b = new Date(sub.endsUtc).getTime();
    if (!(b > a)) return null;
    const total = Math.max(1, Math.round((b - a) / DAY));
    const used = Math.min(total, Math.max(0, Math.round((Date.now() - a) / DAY)));
    return { total, used, pct: Math.min(100, Math.round((used * 100) / total)) };
  }, [sub]);
  const missing = allFeatures.filter((f) => sub && !sub.features.includes(f.key));
  const chosen = quote ? cols.find((p) => p.code === quote.planCode) : undefined;
  const gained = chosen && sub ? chosen.features.filter((k) => !sub.features.includes(k)) : [];
  const lost = chosen && sub ? sub.features.filter((k) => !chosen.features.includes(k)) : [];
  const same = chosen && sub ? chosen.features.filter((k) => sub.features.includes(k)).length : 0;
  const renewing = !!quote && !!sub && sub.planCode === quote.planCode && sub.status !== 'trial' && sub.status !== 'free';
  const lim = (n: number | null | undefined) => (n == null ? tk('hero.unlimited') : String(n));

  return (
    <div className="space-y-5" data-testid="subscription-page">
      <PageHeader title={tk('title')} description={tk('description')} />
      {checking && <Alert tone="info" compact><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{tk('checking')}</Alert>}
      {sub?.demo && <Alert tone="info" compact>{tk('demo')}</Alert>}

      {/* ---------------------------------------------------------------- your package */}
      {sub && (
        <Card className="overflow-hidden" data-testid="sub-status" data-status={sub.status}>
          <div className={cn('relative p-4 text-white sm:p-6', sub.status === 'expired' || sub.status === 'suspended' ? 'bg-gradient-to-br from-danger-600 to-danger-800'
            : sub.status === 'free' ? 'bg-gradient-to-br from-ink-600 to-ink-800' : 'bg-gradient-to-br from-brand-600 to-brand-800')}>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium uppercase tracking-wide text-white/70">{tk('hero.title')}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <h2 className="text-2xl font-bold text-white sm:text-3xl" data-testid="sub-plan-name">{ar ? sub.planNameAr : sub.planNameEn}</h2>
                  <Badge tone={STATUS_TONE[sub.status] ?? 'neutral'} dot className="bg-white/90">{tk(`status.${sub.status}`)}</Badge>
                  {sub.cycle && sub.status !== 'trial' && <Badge tone="neutral" className="bg-white/90">{tk(`cycle.${sub.cycle}`)}</Badge>}
                </div>
                {sub.endsUtc && <p className="mt-2 flex items-center gap-1.5 text-sm text-white/85"><CalendarDays className="h-4 w-4" />{tk('hero.period', { from: fmt(sub.startsUtc), to: fmt(sub.endsUtc) })}</p>}
                {sub.lockedPriceH && sub.status === 'active' ? <p className="mt-1 text-sm text-white/85">{tk('hero.price', { price: sar(sub.lockedPriceH), cycle: tk(`per.${sub.lockedCycle ?? 'monthly'}`) })}</p> : null}
              </div>
              {sub.daysLeft != null && sub.status !== 'free' && (
                <div className="text-end" data-testid="sub-days-left">
                  <div className="numeric text-4xl font-bold leading-none">{Math.max(0, sub.daysLeft)}</div>
                  <div className="text-xs text-white/75">{tk('hero.daysLeft', { days: Math.max(0, sub.daysLeft) })}</div>
                </div>
              )}
            </div>
            {period && sub.status !== 'free' && (
              <div className="mt-4 space-y-1" data-testid="sub-period-bar">
                <div className="h-2 overflow-hidden rounded-full bg-white/20"><div className="h-full rounded-full bg-white" style={{ width: `${period.pct}%` }} /></div>
                <div className="flex justify-between text-[11px] text-white/75"><span>{fmt(sub.startsUtc)}</span><span>{tk('hero.dayOf', { used: period.used, total: period.total })}</span><span>{fmt(sub.endsUtc)}</span></div>
              </div>
            )}
          </div>
          <CardBody className="space-y-4">
            <p className={cn('flex items-start gap-2 text-sm', sub.status === 'expired' || sub.status === 'suspended' ? 'text-danger-700' : 'text-ink-700')} data-testid="sub-status-text">
              {sub.status === 'expired' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Clock className="mt-0.5 h-4 w-4 shrink-0" />}{statusText}
            </p>
            {usedPct !== null && (
              <div className="space-y-1" data-testid="sales-usage">
                <div className="flex justify-between text-xs text-ink-600"><span>{tk('salesUsed', { used: sub.salesThisYear ?? 0, cap: sub.limits.salesPerYear ?? 0 })}</span><span className="numeric">{usedPct}%</span></div>
                <div className="h-2 overflow-hidden rounded-full bg-ink-100"><div className={cn('h-full', usedPct >= 100 ? 'bg-danger-500' : usedPct >= 80 ? 'bg-warning-500' : 'bg-brand-500')} style={{ width: `${usedPct}%` }} /></div>
              </div>
            )}
            {allFeatures.length > 0 && (
              <div className="space-y-2" data-testid="sub-includes">
                <h3 className="text-sm font-semibold text-ink-900">{tk('hero.includes')}</h3>
                {sub.status === 'trial' && <p className="text-xs text-info-700">{tk('hero.trialAll', { plan: ar ? sub.planNameAr : sub.planNameEn })}</p>}
                <div className="flex flex-wrap gap-1.5">
                  {allFeatures.filter((f) => sub.features.includes(f.key)).map((f) => (
                    <span key={f.key} className="inline-flex items-center gap-1 rounded-full bg-success-50 px-2.5 py-1 text-xs text-success-800" data-feature-on={f.key}>
                      <Check className="h-3.5 w-3.5" />{ar ? f.nameAr : f.nameEn}
                    </span>
                  ))}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-600">
                  <span>{tk('hero.branches', { n: lim(sub.limits.branches) })}</span>
                  <span>{tk('hero.registers', { n: lim(sub.limits.registers) })}</span>
                  <span>{sub.limits.salesPerYear ? tk('hero.salesCap', { n: sub.limits.salesPerYear.toLocaleString('en-US') }) : tk('hero.noSalesCap')}</span>
                </div>
                {missing.length > 0 && (
                  <details className="group rounded-lg border border-ink-100 bg-ink-50/60 p-2" data-testid="sub-missing">
                    <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-ink-700">
                      <Lock className="h-3.5 w-3.5" />{tk('hero.notIncluded', { n: missing.length })}
                      <ChevronDown className="ms-auto h-4 w-4 transition group-open:rotate-180" />
                    </summary>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {missing.map((f) => <span key={f.key} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs text-ink-500"><Lock className="h-3 w-3" />{ar ? f.nameAr : f.nameEn}</span>)}
                    </div>
                    <p className="mt-2 text-xs font-medium text-brand-700">{tk('hero.unlock', { n: missing.length })}</p>
                  </details>
                )}
              </div>
            )}
            {(sub.discountPct || sub.discountPriceH) ? (
              <p className="text-xs text-success-700" data-testid="price-note">
                {sub.discountPriceH ? tk('specialPrice', { price: sar(sub.discountPriceH) }) : tk('discountPct', { pct: sub.discountPct ?? 0 })}
              </p>
            ) : null}
            {(sub.status === 'expired' || sub.status === 'trial') && !sub.demo && (
              <Button size="sm" variant="ghost" onClick={() => void goFree()} disabled={!!busy} data-testid="go-free">{tk('continueFree')}</Button>
            )}
            {<CancelSubscription sub={sub} onChanged={() => { refreshInvoices(); void billingService.state(true); }} />}
          </CardBody>
        </Card>
      )}

      {/* ---------------------------------------------------------------- plans */}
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
        <div className="grid gap-3 md:grid-cols-3" data-testid="plan-cards">
          {cols.map((p) => {
            const mine = isCurrent(p); const trial = sub?.status === 'trial' && sub.planCode === p.code;
            const top = p.features.length === allFeatures.length && !p.isFree;
            return (
              <Card key={p.code} data-plan-card={p.code}
                className={cn('relative flex flex-col overflow-hidden', mine ? 'ring-2 ring-brand-500' : top ? 'ring-1 ring-brand-200' : '')}>
                {(mine || trial || top) && (
                  <div className={cn('px-3 py-1 text-center text-[11px] font-semibold', mine ? 'bg-brand-600 text-white' : trial ? 'bg-info-600 text-white' : 'bg-brand-50 text-brand-700')}>
                    {mine ? tk('cards.yourPlan') : trial ? tk('cards.trialPlan') : <span className="inline-flex items-center gap-1"><Sparkles className="h-3 w-3" />{tk('cards.popular')}</span>}
                  </div>
                )}
                <CardBody className="flex flex-1 flex-col gap-3">
                  <div>
                    <h3 className="text-lg font-semibold text-ink-900">{ar ? p.nameAr : p.nameEn}</h3>
                    <div className="mt-1 flex items-baseline gap-1">
                      <span className="numeric text-3xl font-bold text-ink-900">{p.isFree ? '0' : sar(price(p))}</span>
                      <span className="text-sm text-ink-500">{p.isFree ? tk('sar') : `${tk('sarPer')} ${tk(`per.${cycle}`)}`}</span>
                    </div>
                    {!p.isFree && cycle === 'annual' && p.annualH ? <p className="text-xs text-success-700">{tk('cards.perMonthEq', { price: sar(Math.round(p.annualH / 12)) })}</p> : null}
                    {p.isFree && <p className="text-xs text-ink-500">{tk('salesYear', { n: (p.limits.salesPerYear ?? 0).toLocaleString('en-US') })}</p>}
                  </div>
                  <p className="text-xs font-medium text-ink-600">{tk('cards.features', { n: p.features.length, total: allFeatures.length })}</p>
                  <ul className="flex-1 space-y-1 text-sm">
                    {allFeatures.map((f) => (
                      <li key={f.key} className={cn('flex items-start gap-2', p.features.includes(f.key) ? 'text-ink-800' : 'text-ink-400 line-through decoration-ink-300')}>
                        {p.features.includes(f.key) ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success-600" /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-ink-300" />}
                        <span>{ar ? f.nameAr : f.nameEn}</span>
                      </li>
                    ))}
                  </ul>
                  {!p.isFree && (
                    <Button className="w-full" variant={mine || top ? 'primary' : 'outline'} disabled={!!busy || !!sub?.demo || sub?.paymentsReady === false}
                      onClick={() => void choose(p)} data-testid={`choose-${p.code}`}>
                      {busy === p.code ? <Loader2 className="h-4 w-4 animate-spin" /> : sub && sub.planCode === p.code && (sub.status === 'active' || sub.status === 'expired') ? tk('renew') : tk('choose')}
                    </Button>
                  )}
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
      {sub && !sub.paymentsReady && !sub.demo && <Alert tone="warning" compact>{tk('paymentsOff')}</Alert>}

      {plans && (
        <Card className="overflow-hidden">
          <button type="button" onClick={() => setShowCompare((v) => !v)} className="flex w-full items-center gap-2 p-3 text-start text-sm font-semibold text-ink-900" data-testid="compare-toggle">
            {tk('cards.compare')}<ChevronDown className={cn('ms-auto h-4 w-4 transition', showCompare && 'rotate-180')} />
          </button>
          <div className={cn('overflow-x-auto', !showCompare && 'hidden')}>
            <table className="w-full table-fixed text-xs sm:text-sm" data-testid="plan-table">
              <thead>
                <tr className="bg-ink-50">
                  <th className="w-[40%] p-2 text-start align-bottom font-semibold text-ink-700 sm:w-auto sm:p-3">{tk('featureCol')}</th>
                  {cols.map((p) => (
                    <th key={p.code} className={cn('px-1 py-2 text-center align-bottom sm:p-3', isCurrent(p) && 'bg-brand-50')} data-plan={p.code}>
                      <div className="hyphens-auto break-words text-[11px] font-semibold leading-tight text-ink-900 sm:text-sm" lang={ar ? 'ar' : 'en'}>{ar ? p.nameAr : p.nameEn}</div>
                      <div className="numeric text-sm font-bold text-ink-900 sm:text-lg">{p.isFree ? '0' : sar(price(p))}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {allFeatures.map((f, i) => (
                  <Row key={f.key} label={ar ? f.nameAr : f.nameEn} odd={i % 2 === 1} cells={cols.map((p) => p.features.includes(f.key))} current={cols.map((p) => isCurrent(p))} />
                ))}
                <Row label={tk('noCap')} odd cells={cols.map((p) => p.limits.salesPerYear == null)} current={cols.map((p) => isCurrent(p))} />
              </tbody>
            </table>
          </div>
        </Card>
      )}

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

      {/* ---------------------------------------------------------------- payments */}
      {invoices.length > 0 && (
        <Card data-testid="sub-invoices"><CardBody className="space-y-2">
          <h2 className="font-semibold text-ink-900">{tk('payments')}</h2>
          <div className="divide-y divide-ink-100 text-sm">
            {invoices.map((i) => <InvoiceRow key={i.invoiceId} inv={i} tk={tk} fmt={fmt} pname={pname} />)}
          </div>
        </CardBody></Card>
      )}
      <p className="text-xs text-ink-500">{tk('footnote')}</p>

      {/* ---------------------------------------------------------------- change preview, then payment */}
      <Modal open={!!quote} onClose={() => { if (formState !== 'processing') { setQuote(null); setPayment(null); } }} size="md"
        title={quote ? tk(renewing ? 'change.renewTitle' : sub && (sub.status === 'active' || sub.status === 'expired') ? 'change.switchTitle' : 'change.subscribeTitle', { plan: pname(quote.planCode) }) : ''}
        footer={payment ? (
          <Button variant="outline" onClick={() => setPayment(null)} disabled={formState === 'processing'}>{tk('back')}</Button>
        ) : (<>
          <Button variant="outline" onClick={() => setQuote(null)}>{tk('back')}</Button>
          <Button leadingIcon={<CreditCard />} onClick={() => void pay()} disabled={busy === 'pay'} data-testid="pay">
            {busy === 'pay' ? <Loader2 className="h-4 w-4 animate-spin" /> : quote?.amountH ? tk('payNow', { amount: sar(quote.amountH) }) : tk('confirmFree')}
          </Button>
        </>)}>
        {quote && !payment && sub && (
          <div className="space-y-4 text-sm" data-testid="quote">
            {/* From → to */}
            <div className="flex items-stretch gap-2" data-testid="change-from-to">
              <div className="flex-1 rounded-lg border border-ink-200 p-2.5">
                <p className="text-[11px] text-ink-500">{tk('change.now')}</p>
                <p className="font-semibold text-ink-900">{ar ? sub.planNameAr : sub.planNameEn}</p>
                <p className="text-[11px] text-ink-500">{tk(`status.${sub.status}`)}{sub.endsUtc ? ` · ${fmt(sub.endsUtc)}` : ''}</p>
              </div>
              <ArrowRight className="h-5 w-5 shrink-0 self-center text-brand-500 rtl:rotate-180" />
              <div className="flex-1 rounded-lg border-2 border-brand-500 bg-brand-50 p-2.5">
                <p className="text-[11px] text-brand-700">{tk('change.after')}</p>
                <p className="font-semibold text-ink-900">{pname(quote.planCode)}</p>
                <p className="text-[11px] text-ink-600">{tk(`cycle.${quote.cycle}`)}</p>
              </div>
            </div>

            {/* Dates */}
            <div className="rounded-lg bg-ink-50 p-3" data-testid="change-dates">
              <p className="mb-1 flex items-center gap-1.5 font-semibold text-ink-900"><CalendarDays className="h-4 w-4" />{tk('change.when')}</p>
              <p className="text-ink-700">{renewing && sub.endsUtc && new Date(quote.periodStartUtc) > new Date(Date.now() + 60_000)
                ? tk('change.startsAfter', { date: fmt(quote.periodStartUtc) }) : tk('change.startsNow', { date: fmt(quote.periodStartUtc) })}</p>
              <p className="text-ink-700">{tk('change.endsOn', { date: fmt(quote.periodEndUtc) })}{quote.bonusDays > 0 ? ` ${tk('q.bonus', { days: quote.bonusDays })}` : ''}</p>
              {quote.planChange && <p className="mt-1 text-xs text-ink-500">{tk('change.currentStops', { plan: ar ? sub.planNameAr : sub.planNameEn })}</p>}
              {sub.status === 'trial' && <p className="mt-1 text-xs text-ink-500">{tk('change.trialStops')}</p>}
            </div>

            {/* Features */}
            {!renewing && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div data-testid="change-gain">
                  <p className="mb-1 font-semibold text-success-700">{tk('change.gain')}</p>
                  {gained.length === 0 ? <p className="text-xs text-ink-500">—</p> : gained.map((k) => (
                    <p key={k} className="flex items-start gap-1.5 text-ink-800"><Plus className="mt-0.5 h-4 w-4 shrink-0 text-success-600" />{fname(k)}</p>
                  ))}
                </div>
                <div data-testid="change-lose">
                  <p className="mb-1 font-semibold text-danger-700">{tk('change.lose')}</p>
                  {lost.length === 0 ? <p className="text-xs text-ink-600">{tk('change.noLose')}</p> : lost.map((k) => (
                    <p key={k} className="flex items-start gap-1.5 text-ink-800"><Minus className="mt-0.5 h-4 w-4 shrink-0 text-danger-600" />{fname(k)}</p>
                  ))}
                </div>
                {same > 0 && <p className="text-xs text-ink-500 sm:col-span-2">{tk('change.keep', { n: same })}</p>}
                {chosen && (chosen.limits.salesPerYear ?? null) !== (sub.limits.salesPerYear ?? null) && (
                  <p className="text-xs text-ink-700 sm:col-span-2">{chosen.limits.salesPerYear == null
                    ? tk('change.salesCapGone', { n: (sub.limits.salesPerYear ?? 0).toLocaleString('en-US') }) : tk('change.salesCapNew', { n: chosen.limits.salesPerYear.toLocaleString('en-US') })}</p>
                )}
              </div>
            )}

            {/* Price */}
            <div className="space-y-1.5 rounded-lg border border-ink-200 p-3">
              <p className="mb-1 font-semibold text-ink-900">{tk('change.price')}</p>
              <Line label={tk('q.list', { cycle: tk(`per.${quote.cycle}`) })} value={sar(quote.listPriceH)} />
              {quote.keepsOldPrice && <Line label={tk('q.kept')} value={sar(quote.lockedPriceH)} good />}
              {quote.clientDiscountH > 0 && <Line label={tk('q.client')} value={`−${sar(quote.clientDiscountH)}`} good />}
              {quote.couponDiscountH > 0 && <Line label={tk('q.coupon', { code: quote.couponCode ?? '' })} value={`−${sar(quote.couponDiscountH)}`} good />}
              {quote.couponError && <p className="flex items-center gap-1 text-xs text-danger-700"><X className="h-3 w-3" />{quote.couponError}</p>}
              {quote.creditH > 0 && <Line label={tk('q.credit')} value={`−${sar(Math.min(quote.creditH, quote.lockedPriceH - quote.clientDiscountH - quote.couponDiscountH))}`} good />}
              <div className="border-t border-ink-200 pt-2"><Line label={tk('q.total')} value={`${sar(quote.amountH)} ${tk('sar')}`} strong /></div>
            </div>
            <p className="flex items-start gap-1.5 text-xs text-ink-500"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />{tk('q.moyasar')}</p>
          </div>
        )}
        {payment && (
          <div className="space-y-3" data-testid="pay-step">
            <div className="flex items-baseline justify-between">
              <p className="text-lg font-semibold text-ink-900">{tk('payStep.title', { amount: sar(payment.form?.amount ?? payment.quote.amountH) })}</p>
              <span className="text-xs text-ink-500">{pname(payment.quote.planCode)} · {tk(`cycle.${payment.quote.cycle}`)}</span>
            </div>
            <p className="text-xs text-ink-500">{tk('payStep.methods')}</p>
            {declined && <div data-testid="pay-declined"><Alert tone="danger" compact>{tk('payStep.declined', { message: declined || '—' })}</Alert></div>}
            {formState === 'loading' && <p className="flex items-center gap-2 text-sm text-ink-600"><Loader2 className="h-4 w-4 animate-spin" />{tk('payStep.loading')}</p>}
            {formState === 'failed' && <Alert tone="danger" compact>{tk('payStep.failedLoad')}</Alert>}
            {formState === 'processing' && <p className="flex items-center gap-2 text-sm text-brand-700"><Loader2 className="h-4 w-4 animate-spin" />{tk('payStep.processing')}</p>}
            <div ref={formRef} className="mysr-form mx-auto w-full max-w-[360px]" data-testid="moyasar-form" dir={ar ? 'rtl' : 'ltr'} />
            {IN_APP && <p className="text-xs text-ink-500">{tk('payStep.inApp')}</p>}
            <p className="flex items-start gap-1.5 text-xs text-ink-500"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />{tk('payStep.secure')}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

function InvoiceRow({ inv, tk, fmt, pname }: { inv: BillingInvoice; tk: (k: string, v?: Record<string, string | number>) => string; fmt: (iso?: string | null) => string; pname: (c: string) => string }) {
  const { language } = useTranslation();
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<PaymentStep[] | null>(null);
  const toggle = () => {
    setOpen((v) => !v);
    if (!steps) void billingService.timeline(inv.invoiceId).then(setSteps).catch(() => setSteps([]));
  };
  const method = inv.method ? `${tk(`method.${inv.method}`)}${inv.brand && inv.method !== 'stcpay' ? ` · ${tk(`method.${inv.brand}`)}` : ''}` : null;
  return (
    <div className="py-2" data-testid="sub-invoice" data-invoice={inv.invoiceId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={inv.status === 'paid' ? 'success' : inv.status === 'pending' ? 'warning' : 'neutral'}>{tk(`invoice.${inv.status}`)}</Badge>
        <span className="text-ink-800">{pname(inv.plan)} · {tk(`cycle.${inv.cycle}`)}</span>
        <span className="numeric font-medium text-ink-900">{sar(inv.amountH)} {tk('sar')}</span>
        {inv.receiptNo && <span className="numeric text-xs text-ink-600" data-testid="receipt-no">{tk('inv.receipt', { no: inv.receiptNo })}</span>}
        {method && <span className="text-xs text-ink-600">{method}{inv.masked ? <span className="numeric ms-1" dir="ltr">{inv.masked}</span> : null}</span>}
        <span className="flex-1" />
        <span className="text-xs text-ink-500">{inv.status === 'paid' ? `${fmt(inv.periodStartUtc)} → ${fmt(inv.periodEndUtc)}` : fmt(inv.createdAtUtc)}</span>
        <button type="button" onClick={toggle} className="text-xs font-medium text-brand-700 underline" data-testid="invoice-details">{tk(open ? 'inv.hide' : 'inv.details')}</button>
      </div>
      {inv.status !== 'paid' && (inv.diagnosis || inv.lastMessage || inv.error) && (
        <p className="mt-1 text-xs text-danger-700" data-testid="invoice-reason">
          {inv.diagnosis ? (language === 'ar' ? inv.diagnosis.customerAr : inv.diagnosis.customerEn) : inv.lastMessage || inv.error}
        </p>
      )}
      {inv.status === 'cancelled' && inv.cancelReason && <p className="mt-1 text-xs text-ink-500">{tk('inv.replaced')}</p>}
      {open && (
        <div className="mt-2 space-y-3 rounded-lg bg-ink-50 p-3 text-xs" data-testid="invoice-timeline">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-ink-500">{tk('inv.invoiceNo', { no: '' }).trim()}</dt><dd className="numeric">{inv.invoiceId}</dd>
            {inv.receiptNo && <><dt className="text-ink-500">{tk('inv.receipt', { no: '' }).trim()}</dt><dd className="numeric">{inv.receiptNo}</dd></>}
            {inv.paymentId && <><dt className="text-ink-500">{tk('inv.paymentId')}</dt><dd className="break-all font-mono" dir="ltr">{inv.paymentId}</dd></>}
            {inv.moyasarInvoiceId && <><dt className="text-ink-500">{tk('inv.moyasarInvoice')}</dt><dd className="break-all font-mono" dir="ltr">{inv.moyasarInvoiceId}</dd></>}
            {inv.reference && <><dt className="text-ink-500">{tk('inv.ref')}</dt><dd className="numeric" dir="ltr">{inv.reference}</dd></>}
            {inv.authCode && <><dt className="text-ink-500">{tk('inv.auth')}</dt><dd className="numeric" dir="ltr">{inv.authCode}</dd></>}
            {inv.paidAtUtc && <><dt className="text-ink-500">{tk('inv.paidAt')}</dt><dd>{new Date(inv.paidAtUtc).toLocaleString()}</dd></>}
          </dl>
          <div>
            <p className="mb-1 font-semibold text-ink-900">{tk('inv.timeline')}</p>
            {!steps ? <Loader2 className="h-4 w-4 animate-spin" /> : steps.length === 0 ? <p className="text-ink-500">{tk('inv.noSteps')}</p> : (
              <ol className="relative space-y-2 border-s border-ink-200 ps-4">
                {steps.map((s) => (
                  <li key={s.id} className="relative" data-step={s.kind} data-ok={s.ok}>
                    <span className={cn('absolute -start-[21px] top-1 grid h-3 w-3 place-items-center rounded-full ring-2 ring-white', s.ok ? 'bg-success-500' : 'bg-danger-500')} />
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink-900">{stepLabel(s.kind, tk)}</span>
                      <span className="rounded bg-white px-1.5 text-[10px] text-ink-600">{tk(`side.${s.side}`)}</span>
                      {s.httpStatus ? <span className="numeric text-[10px] text-ink-500">HTTP {s.httpStatus}</span> : null}
                      {s.paymentStatus && <span className="text-[10px] text-ink-600">{s.paymentStatus}</span>}
                      <span className="ms-auto text-[10px] text-ink-500">{new Date(s.atUtc).toLocaleString()}</span>
                    </p>
                    {s.message && <p className={cn('mt-0.5', s.ok ? 'text-ink-600' : 'text-danger-700')}>{s.message}</p>}
                    {(s.paymentId || s.reference) && <p className="mt-0.5 break-all font-mono text-[10px] text-ink-500" dir="ltr">{[s.paymentId, s.masked, s.reference && `ref ${s.reference}`, s.authCode && `auth ${s.authCode}`].filter(Boolean).join(' · ')}</p>}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function stepLabel(kind: string, tk: (k: string) => string) {
  const key = kind.replace(/\./g, '_');
  const known = ['checkout_created', 'moyasar_request', 'moyasar_response', 'customer_completed', 'customer_failed', 'customer_returned', 'webhook_payment_paid', 'activated', 'error'];
  return known.includes(key) ? tk(`step.${key}`) : `${tk('step.other')}: ${kind}`;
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


