import { useEffect, useState } from 'react';
import { DATA_SOURCE } from '@/config/env';
import { api } from './apiClient';

/**
 * The business's subscription. The server decides everything (status, features, limits, prices); this file only
 * fetches and asks. Payments happen in Moyasar's form (cards / mada, Apple Pay, STC Pay) or on Moyasar's invoice page, and
 * are confirmed by the server with Moyasar, never by this screen.
 * Demo mode (no server): Management, active, and paying is switched off.
 */
export type SubStatus = 'trial' | 'active' | 'expired' | 'free' | 'suspended';
export type SubWarning = 'none' | 'trial_ending' | 'expiring' | 'expired' | 'suspended' | 'sales_cap_near' | 'sales_cap_reached';
export type Cycle = 'monthly' | 'annual';

export interface PlanLimits { branches: number | null; registers: number | null; salesPerYear: number | null }

export interface Subscription {
  /** The client cancelled: the plan ends on its end date and does not renew. */
  cancelAtPeriodEnd?: boolean;
  status: SubStatus;
  planCode: string;
  planNameEn: string;
  planNameAr: string;
  cycle: Cycle | null;
  startsUtc: string | null;
  endsUtc: string | null;
  daysLeft: number | null;
  features: string[];
  limits: PlanLimits;
  salesThisYear: number | null;
  canOpenShift: boolean;
  graceUntilUtc: string | null;
  warning: SubWarning;
  lockedPriceH: number | null;
  lockedCycle: Cycle | null;
  discountPct: number | null;
  discountPriceH: number | null;
  discountEndsUtc: string | null;
  paymentsReady: boolean;
  trialDays: number;
  graceHours: number;
  demo?: boolean;
}

export interface FeatureRow { key: string; nameEn: string; nameAr: string }
export interface PlanCard {
  code: string; nameEn: string; nameAr: string; descriptionEn?: string | null; descriptionAr?: string | null;
  monthlyH: number | null; annualH: number | null; isFree: boolean; features: string[]; limits: PlanLimits;
}
export interface PlansView { features: FeatureRow[]; plans: PlanCard[] }

export interface Quote {
  planCode: string; cycle: Cycle; listPriceH: number; lockedPriceH: number; keepsOldPrice: boolean; clientDiscountH: number;
  couponCode: string | null; couponDiscountH: number; couponError: string | null; creditH: number; amountH: number;
  periodStartUtc: string; periodEndUtc: string; planChange: boolean; bonusDays: number;
}

export interface BillingInvoice {
  invoiceId: string; plan: string; cycle: Cycle; amountH: number; status: 'pending' | 'paid' | 'expired' | 'failed' | 'cancelled';
  coupon?: string | null; periodStartUtc?: string | null; periodEndUtc?: string | null; createdAtUtc: string; paidAtUtc?: string | null;
  receiptNo?: string | null; mode?: 'form' | 'invoice' | null; method?: string | null; brand?: string | null; masked?: string | null;
  reference?: string | null; authCode?: string | null; paymentId?: string | null; moyasarInvoiceId?: string | null; lastMessage?: string | null; error?: string | null;
  /** paid · processing · failed · cancelled · expired */
  outcome?: string; attempts?: number; cancelReason?: string | null; diagnosis?: PaymentReason | null;
}

/** One paid period in a cancellation quote. */
export interface QuoteLine {
  invoiceId: number; cycle: Cycle; startUtc: string; endUtc: string; paidH: number; usedH: number; refundableH: number;
  rule: 'money_back' | 'not_started' | 'used_months' | 'prorata' | 'period_end'; usedDays: number; totalDays: number;
  method?: string | null; masked?: string | null;
}
export interface CancelQuote {
  canCancel: boolean; status: SubStatus; planCode: string; cycle?: Cycle | null; endsUtc?: string | null; moneyBack: boolean; lines: QuoteLine[];
  paidH: number; usedH: number; refundableH: number; feeH: number; refundH: number; belowMinimum: boolean; modes: Array<'now' | 'period_end'>;
  recommended: 'now' | 'period_end' | ''; reviewRefunds: boolean; scheduledAtPeriodEnd: boolean;
}
export interface Journey {
  sinceUtc?: string | null; days: number; orders: number; salesH: number; averageH: number; users: number; branches: number; items: number;
  zatcaInvoices: number; firstSaleUtc?: string | null; lastSaleUtc?: string | null; bestMonth?: string | null; bestMonthH: number; paidToNazadH: number;
}
export interface CancelScreen {
  quote: CancelQuote | null; scheduled?: { cancelId: number; effectiveAtUtc: string; reason?: string } | null; reasons: string[];
  freePlan?: { code: string; nameEn: string; nameAr: string } | null; plan?: { code: string; nameEn: string; nameAr: string } | null;
  lostFeatures: Array<{ key: string; nameEn: string; nameAr: string }>; journey: Journey;
  policy: { moneyBackDays: number; monthly: string; annual: string; countMonthAfterDays: number; feePct: number; feeFixedH: number; minRefundH: number; dataDays: number };
}
export interface CancelResult { cancelId: number; mode: 'now' | 'period_end'; refundH: number; review: boolean }

/** Why a payment did not go through, in plain words for the owner, and whether trying again can help. */
export interface PaymentReason { code: string; side: string; customerEn: string; customerAr: string; retry: boolean }

/** One step of a payment, as the server recorded it (what we sent, what Moyasar answered, what the customer did). */
export interface PaymentStep {
  id: string; atUtc: string; side: 'nazad' | 'moyasar' | 'customer'; kind: string; ok: boolean; httpStatus?: number | null;
  moyasarInvoiceId?: string | null; paymentId?: string | null; paymentStatus?: string | null; method?: string | null; brand?: string | null;
  masked?: string | null; reference?: string | null; authCode?: string | null; amountH?: number | null; message?: string | null;
}

/** Moyasar's payment form, as the server set it up for one invoice. */
export interface MoyasarForm {
  amount: number; currency: string; description: string; publishableKey: string; callbackUrl: string;
  methods: string[]; networks: string[]; applePayLabel: string; metadata: Record<string, string>;
}
export interface CheckoutResult { invoiceId: string; paid: boolean; url?: string | null; quote: Quote; mode?: 'form' | 'invoice'; form?: MoyasarForm }

/* Moyasar's payment form library (their CDN; loaded only when someone pays). */
export const MOYASAR_FORM_VERSION = '1.15.0';
let moyasarLoading: Promise<void> | null = null;
export function loadMoyasar(): Promise<void> {
  const w = window as unknown as { Moyasar?: unknown };
  if (w.Moyasar) return Promise.resolve();
  moyasarLoading ??= new Promise<void>((resolve, reject) => {
    const base = `https://cdn.moyasar.com/mpf/${MOYASAR_FORM_VERSION}`;
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = `${base}/moyasar.css`;
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = `${base}/moyasar.js`; js.async = true;
    js.onload = () => resolve();
    js.onerror = () => { moyasarLoading = null; reject(new Error('moyasar_unavailable')); };
    document.head.appendChild(js);
  });
  return moyasarLoading;
}

const MOCK = DATA_SOURCE === 'mock';

const F_ALL = ['demo', 'pos', 'receipts', 'past_sales', 'inventory_expenses', 'owner_summary', 'staff_permissions', 'purchasing', 'credit_sales', 'profit_reports', 'renewals_backup'];
const F_BASE = F_ALL.slice(0, 4);

/* Demo mode shows the approved proposal so the page can be seen without a server. */
const DEMO_PLANS: PlansView = {
  features: [
    { key: 'demo', nameEn: 'Demo with sample data', nameAr: 'تجربة ببيانات نموذجية' },
    { key: 'pos', nameEn: 'Live sales', nameAr: 'البيع المباشر' },
    { key: 'receipts', nameEn: 'Receipts, returns & shift closing', nameAr: 'الإيصالات والمرتجعات وإغلاق الوردية' },
    { key: 'past_sales', nameEn: 'View past sales', nameAr: 'عرض المبيعات السابقة' },
    { key: 'inventory_expenses', nameEn: 'Basic inventory & expenses', nameAr: 'المخزون الأساسي والمصروفات' },
    { key: 'owner_summary', nameEn: 'Daily owner summary & data export', nameAr: 'ملخص يومي للمالك وتصدير البيانات' },
    { key: 'staff_permissions', nameEn: 'Advanced staff permissions', nameAr: 'صلاحيات متقدمة للموظفين' },
    { key: 'purchasing', nameEn: 'Purchases, suppliers & stock counts', nameAr: 'المشتريات والموردون وجرد المخزون' },
    { key: 'credit_sales', nameEn: 'Credit sales & collections', nameAr: 'البيع الآجل والتحصيل' },
    { key: 'profit_reports', nameEn: 'Profit & commission reports', nameAr: 'تقارير الأرباح والعمولات' },
    { key: 'renewals_backup', nameEn: 'Renewal reminders & cloud backup', nameAr: 'تذكير التجديد والنسخ الاحتياطي السحابي' },
  ],
  plans: [
    { code: 'Free', nameEn: 'Free', nameAr: 'مجانية', monthlyH: 0, annualH: 0, isFree: true, features: F_BASE, limits: { branches: 1, registers: 1, salesPerYear: 1500 } },
    { code: 'Basic', nameEn: 'Basic', nameAr: 'أساسية', monthlyH: 5900, annualH: 59000, isFree: false, features: [...F_BASE, 'inventory_expenses', 'owner_summary'], limits: { branches: 1, registers: 1, salesPerYear: null } },
    { code: 'Management', nameEn: 'Management', nameAr: 'الإدارة', monthlyH: 9900, annualH: 99000, isFree: false, features: F_ALL, limits: { branches: 1, registers: 1, salesPerYear: null } },
  ],
};
const DEMO_STATE: Subscription = {
  status: 'active', planCode: 'Management', planNameEn: 'Management', planNameAr: 'الإدارة', cycle: 'annual', startsUtc: null, endsUtc: null, daysLeft: null,
  features: F_ALL, limits: { branches: null, registers: null, salesPerYear: null }, salesThisYear: null, canOpenShift: true, graceUntilUtc: null, warning: 'none',
  lockedPriceH: null, lockedCycle: null, discountPct: null, discountPriceH: null, discountEndsUtc: null, paymentsReady: false, trialDays: 15, graceHours: 24, demo: true,
};

let current: Subscription | null = MOCK ? DEMO_STATE : null;
let loadedAt = 0;
let loading: Promise<Subscription | null> | null = null;
const listeners = new Set<(s: Subscription | null) => void>();

function set(s: Subscription | null) { current = s; loadedAt = Date.now(); for (const l of listeners) l(s); }

export const billingService = {
  /** The status, refreshed at most every minute unless asked. Null until known (and on a single-business server). */
  async state(fresh = false): Promise<Subscription | null> {
    if (MOCK) return DEMO_STATE;
    if (!fresh && current && Date.now() - loadedAt < 60_000) return current;
    /* A forced refresh (after paying or cancelling) never reuses a request that started before the change: its older
       answer would land last and undo what the screen just showed. */
    if (loading && !fresh) return loading;
    const mine: Promise<Subscription | null> = api.get<Subscription & { singleBusiness?: boolean }>('/api/business/billing')
      .then((s) => { const v = s.singleBusiness ? null : s; if (loading === mine) set(v); return v; })
      .catch(() => current)
      .finally(() => { if (loading === mine) loading = null; });
    loading = mine;
    return mine;
  },
  plans: (): Promise<PlansView> => (MOCK ? Promise.resolve(DEMO_PLANS) : api.get<PlansView>('/api/business/billing/plans')),
  quote: (plan: string, cycle: Cycle, coupon?: string) => api.post<Quote>('/api/business/billing/quote', { plan, cycle, coupon: coupon || undefined }),
  /** Starts a payment: Moyasar's form settings (form), or the Moyasar page to open (invoice), or paid when nothing is due. */
  checkout: (plan: string, cycle: Cycle, coupon?: string) =>
    api.post<CheckoutResult>('/api/business/billing/checkout', { plan, cycle, coupon: coupon || undefined, returnUrl: window.location.origin }),
  /** Tells the server what Moyasar's form did; the server then checks the payment with Moyasar. */
  async report(invoiceId: string, body: { stage: 'completed' | 'failed' | 'returned'; paymentId?: string | null; status?: string | null; message?: string | null; method?: string | null }) {
    const r = await api.post<{ status: string; error?: string | null; diagnosis?: PaymentReason | null; state: Subscription }>(`/api/business/billing/invoices/${invoiceId}/payment`, body);
    set(r.state);
    return r;
  },
  timeline: (invoiceId: string) => api.get<PaymentStep[]>(`/api/business/billing/invoices/${invoiceId}/timeline`),
  async verify(invoiceId: string) {
    const r = await api.post<{ status: string; error?: string | null; state: Subscription }>(`/api/business/billing/invoices/${invoiceId}/verify`, {});
    set(r.state);
    return r;
  },
  invoices: () => (MOCK ? Promise.resolve([] as BillingInvoice[]) : api.get<BillingInvoice[]>('/api/business/billing/invoices')),
  /* Cancelling (server only). */
  cancelScreen: () => api.get<CancelScreen>('/api/business/billing/cancel'),
  async cancel(body: { mode: 'now' | 'period_end'; reason: string; comment?: string; confirmRefundH?: number }) {
    const r = await api.post<CancelResult>('/api/business/billing/cancel', body);
    await billingService.state(true);
    return r;
  },
  async undoCancel() { const r = await api.post<{ undone: boolean }>('/api/business/billing/cancel/undo', {}); await billingService.state(true); return r; },
  /** The activity report as an Excel file, saved by the browser. */
  async downloadReport() {
    const blob = await api.blob('/api/business/billing/export.xlsx');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `nazad-activity-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
  canCancel: () => !MOCK,
  async continueFree() { const s = await api.post<Subscription>('/api/business/billing/free', {}); set(s); return s; },
  subscribe(l: (s: Subscription | null) => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  peek: () => current,
};

/** The subscription for screens; refetches when the app regains focus. */
export function useSubscription(): Subscription | null {
  const [s, setS] = useState<Subscription | null>(current);
  useEffect(() => {
    const off = billingService.subscribe(setS);
    void billingService.state().then(setS);
    const onFocus = () => void billingService.state();
    window.addEventListener('focus', onFocus);
    return () => { off(); window.removeEventListener('focus', onFocus); };
  }, []);
  return s;
}

/** True when the plan includes the feature (or nothing is known yet: the server still checks). */
export const hasFeature = (s: Subscription | null, feature: string | null | undefined) => !feature || !s || s.features.includes(feature);
