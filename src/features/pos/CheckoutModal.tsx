import { itemsBeforeDiscountH } from './cartTotals';
import type { Requirement } from '@/config/menuByType';
import { customerService } from '@/services';
import { CREDIT_SALES, CUSTOMERS } from '@/config/features';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CreditCard,
  Layers,
  UserCheck,
  UserRound,
} from 'lucide-react';
import {
  Alert,
  Button,
  CurrencyDisplay,
  Modal,
  PriceInput,
  SearchableSelect,
  Switch,
  Input,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatCurrency, fromMinorUnits, toMinorUnits } from '@/lib/format';
import { useI18n, useTranslation, type TranslationKey } from '@/i18n';
import { lineGrossH, type CartTotals, type Customer, type SaleLine } from '@/types/sales';
import type { Discount } from '@/types/discounts';
import type { BranchSettings } from '@/types/settings';
import type { User } from '@/types/permissions';

export type PaymentMode = 'cash' | 'card' | 'mixed' | 'credit';

import { ReceiptChoice, type ReceiptSelection } from '@/features/printing/ReceiptChoice';
import { OrderTypeCards } from './OrderTypeCards';
import type { SaleDelivery, SaleOrderType } from '@/types/sales';

export interface CheckoutResult {
  mode: PaymentMode;
  /** Who performed the work, when the branch records it. */
  servedByUserId: string | null;
  /** Their name, printed on the receipt as "Served by". */
  servedByName?: string | null;
  /**
   * HR-P0-04: who performed each service line (line id → person). A product line never needs one. The order-level
   * "Served by" is only the default for lines nobody was picked for.
   */
  lineProviders?: Record<string, { userId: string; name: string }>;
  delivery?: SaleDelivery | null;
  cashH: number;
  cardH: number;
  creditH: number;
  tenderedH: number | null;
  changeH: number;
  /** Extra collected against the customer's existing balance. */
  settleH: number;
  /** Which receipt to print, and where. */
  print?: ReceiptSelection;
}

export interface CheckoutModalProps {
  open: boolean;
  onClose: () => void;
  lines: SaleLine[];
  totals: CartTotals;
  customers: Customer[];
  customerId: string | null;
  onCustomerChange: (customerId: string | null) => void;
  /** From the business type (Ayn): off = walk-in only, required = a customer with name and mobile before payment. */
  customerRule?: Requirement;
  /** A customer added from the checkout: the till adds them to its list and puts them on the order. */
  onCustomerCreated?: (customer: Customer) => void;
  /** The discount currently applied, so the modal can name it. */
  appliedDiscount: Discount | null;
  /** Branch rules: which tab opens first, and whether "served by" is asked. */
  settings: BranchSettings | null;
  /** People who can be credited with the work. */
  staff: User[];
  onConfirm: (result: CheckoutResult) => Promise<boolean>;
  /** Editing an order: what the customer paid on the original, deducted from what is due now. */
  alreadyPaidH?: number;
  alreadyPaidLabel?: string;
  /** Dine-in, takeaway, delivery… chosen here, defaulted from settings. */
  orderType?: SaleOrderType;
  onOrderTypeChange?: (type: SaleOrderType) => void;
}

const MODES: { value: PaymentMode; icon: typeof Banknote }[] = [
  { value: 'cash', icon: Banknote },
  { value: 'card', icon: CreditCard },
  { value: 'mixed', icon: Layers },
  /* Credit (on account) only when credit sales are switched on in config/features.ts. */
  ...(CREDIT_SALES ? [{ value: 'credit' as const, icon: UserCheck }] : []),
];

/** Days since a date, or null when there is none. */
function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

/**
 * The checkout workspace.
 *
 * Three columns because the cashier is answering three separate questions at
 * once — what is being bought, who is buying it, and how they are paying — and
 * a wizard would hide two of them at every step.
 */
export function CheckoutModal({
  open,
  onClose,
  lines,
  totals,
  customers,
  customerId,
  onCustomerChange,
  customerRule = 'optional',
  onCustomerCreated,
  appliedDiscount,
  settings,
  staff,
  onConfirm,
  alreadyPaidH = 0,
  alreadyPaidLabel,
  orderType,
  onOrderTypeChange,
}: CheckoutModalProps) {
  const { t } = useTranslation();
  const { language } = useI18n();

  const [mode, setMode] = useState<PaymentMode>('cash');
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [settle, setSettle] = useState(false);
  const [customerTab, setCustomerTab] = useState<'walkin' | 'customer'>('walkin');
  const [servedById, setServedById] = useState<string | null>(null);
  const [lineProvider, setLineProvider] = useState<Record<string, string | null>>({});
  /* R-05: delivery by our driver needs someone to call and somewhere to go; a delivery app handles its own destination. */
  const [deliveryBy, setDeliveryBy] = useState<'own' | 'app'>('app');
  const [deliveryPhone, setDeliveryPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryDriver, setDeliveryDriver] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [print, setPrint] = useState<ReceiptSelection>({ kind: 'receipt', printerId: null });
  /* The bill prints now unless this order type prints it when the order completes (or never). */
  const billNow = (type: SaleOrderType | undefined) => {
    if (!type) return true;
    const timing = settings?.receiptTiming?.[type] ?? 'on_payment';
    /* "On completion" needs a kitchen ticket to complete; without one, print now. */
    return timing === 'on_payment' || (timing === 'on_completion' && settings?.kitchenRouting?.[type] === 'none');
  };

  useEffect(() => {
    if (!open) return;
    setMode('cash');
    setCash('');
    setCard('');
    setSettle(false);
    setConfirming(false);
    setServedById(null);
    setLineProvider({});
    setPrint({ kind: billNow(orderType) ? 'receipt' : 'none', printerId: null });
    setAdding(false); setNewName(''); setNewPhone(''); setAddError(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Open on whichever tab this branch uses more, but never drop a customer that is already on the order. Choosing a
     customer must not clear the cash already entered, so this is apart from the reset above. */
  useEffect(() => {
    if (!open) return;
    setCustomerTab(customerId || customerRule === 'required' ? 'customer' : (settings?.defaultCustomerMode ?? 'walkin'));
  }, [open, customerId, settings?.defaultCustomerMode, customerRule]);

  /* A new customer from the checkout: just a name and a mobile (what a laundry or repair shop needs to call them). */
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const addCustomer = async () => {
    const name = newName.trim();
    const digits = newPhone.replace(/[\s-]/g, '');
    const phone = /^(\+?966)5\d{8}$/.test(digits) ? `0${digits.slice(-9)}` : digits;
    if (!name) { setAddError(t('checkout.customer.newNameRequired')); return; }
    if (!/^05\d{8}$/.test(phone)) { setAddError(t('checkout.customer.newPhoneInvalid')); return; }
    const existing = customers.find((c) => (c.phone ?? '').replace(/[\s-]/g, '') === phone);
    if (existing) { onCustomerChange(existing.id); setAdding(false); return; }
    setSavingCustomer(true); setAddError(null);
    try {
      const created = await customerService.create({ nameAr: name, nameEn: name, phone, email: '', creditLimitH: 0, openingBalanceH: 0 });
      onCustomerCreated?.(created);
      onCustomerChange(created.id);
      setAdding(false); setNewName(''); setNewPhone('');
    } catch (error) {
      const fields = (error as { fields?: Record<string, string[]> }).fields;
      setAddError(fields ? Object.values(fields).flat()[0] ?? String(error) : error instanceof Error ? error.message : String(error));
    } finally { setSavingCustomer(false); }
  };

  const nameOf = <T extends { nameAr: string; nameEn: string }>(record: T) =>
    language === 'ar' ? record.nameAr : record.nameEn;

  const customer = customers.find((candidate) => candidate.id === customerId) ?? null;

  const dueH = Math.max(0, totals.totalH - alreadyPaidH);
  const settleH = settle && customer ? customer.balanceH : 0;
  const targetH = dueH + settleH;

  const cashH = toMinorUnits(cash || '0');
  const cardH = toMinorUnits(card || '0');

  /**
   * What counts as paid depends on the mode, so this is computed once here
   * rather than being re-derived by each control that needs it.
   */
  const paidH = useMemo(() => {
    switch (mode) {
      case 'cash':
        return cashH;
      case 'card':
        return cardH || targetH;
      case 'mixed':
        return cashH + cardH;
      case 'credit':
        return targetH;
      default:
        return 0;
    }
  }, [mode, cashH, cardH, targetH]);

  /* Cards are charged at most what is left to pay; change only ever comes from cash (DASH-MAJ-01: a card typed above
     the total showed cash change with no cash handed over). */
  const cardChargedH = mode === 'mixed' ? Math.min(cardH, targetH) : 0;
  const shortfallH = Math.max(0, targetH - (mode === 'mixed' ? cardChargedH + cashH : paidH));
  const changeH =
    mode === 'cash' ? Math.max(0, cashH - targetH)
    : mode === 'mixed' ? Math.max(0, cashH - Math.max(0, targetH - cardChargedH))
    : 0;

  /* Credit is the only mode that needs a customer, and it must fit their
     remaining limit. Both are checked again in the service. */
  const creditBlocker = useMemo(() => {
    if (mode !== 'credit') return null;
    if (!customer) return t('checkout.payment.creditNeedsCustomer');
    if (customer.balanceH + dueH > customer.creditLimitH) {
      return t('checkout.payment.creditOverLimit', { name: nameOf(customer) });
    }
    return null;
  }, [mode, customer, dueH, t, language]);

  const customerBlocker = customerRule === 'required' && !customer ? t('checkout.customer.required') : null;
  const isDelivery = orderType === 'delivery';
  const deliveryMode = settings?.deliveryBy ?? 'ask';
  const effectiveDeliveryBy: 'own' | 'app' = deliveryMode === 'own' ? 'own' : deliveryMode === 'app' ? 'app' : deliveryBy;
  useEffect(() => {
    if (!isDelivery || !customer) return;
    setDeliveryPhone((p) => p || customer.phone || '');
    setDeliveryAddress((a) => a || [customer.street, customer.buildingNumber, customer.district, customer.city].filter(Boolean).join(', '));
  }, [isDelivery, customer]);
  const deliveryBlocker = isDelivery && effectiveDeliveryBy === 'own' && (!/\d{7,}/.test(deliveryPhone.replace(/\D/g, '')) || deliveryAddress.trim().length < 5)
    ? t('checkout.delivery.required') : null;

  /* HR-P0-03/04, OPS-P1-14: only services are performed by someone. A basket of products alone never asks for a
     provider, even where "Served by" is required; where it is required, every service line needs one (its own pick,
     or the order default). */
  const serviceLines = lines.filter((line) => line.kind === 'service' || (line.components ?? []).length > 0);
  const providerFor = (lineId: string) => lineProvider[lineId] ?? servedById;
  const missingProvider = serviceLines.filter((line) => !providerFor(line.id));
  const servedByBlocker =
    settings?.servedBy === 'required' && serviceLines.length > 0 && missingProvider.length > 0
      ? t('checkout.customer.servedByRequired')
      : null;

  const canComplete =
    lines.length > 0 &&
    !creditBlocker &&
    !servedByBlocker &&
    !customerBlocker &&
    !deliveryBlocker &&
    (mode === 'credit' || shortfallH === 0) &&
    !submitting;

  function buildResult(): CheckoutResult {
    const base = {
      settleH,
      servedByUserId: servedById,
      servedByName: (() => {
        const member = staff.find((m) => m.id === servedById);
        return member ? (language === 'ar' ? member.nameAr : member.nameEn) : null;
      })(),
      lineProviders: Object.fromEntries(serviceLines.flatMap((line) => {
        const id = providerFor(line.id);
        const member = id ? staff.find((m) => m.id === id) : undefined;
        return member ? [[line.id, { userId: member.id, name: language === 'ar' ? member.nameAr : member.nameEn }]] : [];
      })),
      tenderedH: null as number | null,
      changeH: 0,
      delivery: isDelivery
        ? (effectiveDeliveryBy === 'own'
          ? { by: 'own' as const, phone: deliveryPhone.trim(), address: deliveryAddress.trim(), ...(deliveryDriver.trim() ? { driver: deliveryDriver.trim() } : {}) }
          : { by: 'app' as const })
        : null,
    };

    switch (mode) {
      case 'cash':
        return { ...base, mode, cashH: targetH, cardH: 0, creditH: 0, tenderedH: cashH, changeH };
      case 'card':
        return { ...base, mode, cashH: 0, cardH: targetH, creditH: 0 };
      case 'mixed':
        return {
          ...base,
          mode,
          /* Change always comes out of the cash side — you cannot hand back
             change on a card. */
          cashH: Math.max(0, targetH - cardH),
          cardH: Math.min(cardH, targetH),
          creditH: 0,
          tenderedH: cashH,
          changeH,
        };
      case 'credit':
      default:
        return { ...base, mode, cashH: 0, cardH: 0, creditH: dueH };
    }
  }

  async function place() {
    setSubmitting(true);
    const succeeded = await onConfirm({ ...buildResult(), print });
    setSubmitting(false);
    if (succeeded) setConfirming(false);
  }

  const modeLabel = t(`checkout.payment.${mode}`);

  return (
    <>
      <Modal
        open={open && !confirming}
        onClose={onClose}
        size="xl"
        title={t('checkout.title')}
        dismissible={!submitting}
        /* Phone: a near-full-height sheet whose body scrolls; tablet and up: the three-column till. */
        className="h-[92svh] max-h-[92svh] w-full max-w-full sm:h-[80vh] sm:max-h-[80vh] sm:w-[80vw] sm:max-w-[80vw]"
        footer={
          /* Totals live along the bottom, spanning all three columns, so the
             number the cashier says out loud sits next to the button that
             commits it. */
          <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
              <div className="flex items-center gap-1.5">
                <dt className="text-ink-500">{totals.pricesIncludeTax && totals.taxEnabled ? t('pos.cart.itemsInclVat') : t('checkout.items.subtotal')}</dt>
                <dd>
                  <CurrencyDisplay amount={itemsBeforeDiscountH(totals)} className="text-ink-700" />
                </dd>
              </div>

              {totals.discountH > 0 && (
                <div className="flex items-center gap-1.5">
                  <dt className="text-ink-500">
                    {t('checkout.items.discount')}
                    {appliedDiscount && (
                      <span className="ms-1 text-brand-600">{nameOf(appliedDiscount)}</span>
                    )}
                  </dt>
                  <dd>
                    <CurrencyDisplay amount={-totals.discountH} className="text-danger-600" />
                  </dd>
                </div>
              )}

              {totals.taxEnabled &&
                (totals.taxLines.length > 0 ? totals.taxLines : [{ label: t('checkout.items.vat'), taxH: 0 }]).map((line) => (
                  <div key={line.label} className="flex items-center gap-1.5" data-testid="checkout-tax-line">
                    {/* R3-04: say whether VAT is inside the price (information) or added to it, as the cart does. */}
                    <dt className="text-ink-500">{line.label}<span className="ms-1 text-ink-400">{totals.pricesIncludeTax ? t('tax.included') : t('tax.added')}</span></dt>
                    <dd>
                      <CurrencyDisplay amount={line.taxH} className="text-ink-700" />
                    </dd>
                  </div>
                ))}

              <div className="flex items-center gap-2 rounded-md bg-ink-100 px-3 py-1.5">
                <dt className="text-sm font-semibold text-ink-900">{t('checkout.items.total')}</dt>
                <dd>
                  <CurrencyDisplay
                    amount={targetH}
                    className="text-lg font-semibold text-ink-900"
                  />
                </dd>
              </div>
            </dl>

            <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" onClick={onClose} disabled={submitting}>
                {t('common.cancel')}
              </Button>
              <Button size="lg" onClick={() => setConfirming(true)} disabled={!canComplete}>
                {t('checkout.complete')}
              </Button>
            </div>
          </div>
        }
      >
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:h-full lg:min-h-0 lg:grid-cols-3">
          {/* Items */}
          <section className="flex min-h-0 flex-col gap-2">
            <h3 className="shrink-0 text-2xs font-semibold uppercase tracking-wider text-ink-400">
              {t('checkout.columns.items')}
            </h3>

            <ul className="max-h-40 min-h-0 flex-1 divide-y divide-ink-100 overflow-y-auto rounded-md border border-ink-200 lg:max-h-none">
              {lines.map((line) => (
                <li key={line.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-ink-900">
                      {nameOf(line)}
                    </span>
                    {line.modifiers && line.modifiers.length > 0 && (
                      <span className="block truncate text-2xs text-ink-500">
                        {line.modifiers.map((modifier) => nameOf(modifier)).join(' · ')}
                      </span>
                    )}
                    {line.components && line.components.length > 0 && (
                      <span className="block truncate text-2xs text-ink-500">
                        {line.components
                          .map((c) => `${c.quantity > 1 ? `${c.quantity}× ` : ''}${nameOf(c)}${c.modifiers?.length ? ` (${c.modifiers.map((m) => nameOf(m)).join(', ')})` : ''}`)
                          .join(' · ')}
                      </span>
                    )}
                    <span className="numeric text-2xs text-ink-400">
                      {line.quantity} × {formatCurrency(line.unitPriceH, { language })}
                    </span>
                  </span>
                  <CurrencyDisplay
                    amount={lineGrossH(line)}
                    className="shrink-0 text-xs font-semibold text-ink-900"
                  />
                </li>
              ))}
            </ul>

          </section>

          {/* Customer */}
          <section className="flex flex-col gap-2 lg:min-h-0 lg:overflow-y-auto">
            <h3 className="shrink-0 text-2xs font-semibold uppercase tracking-wider text-ink-400">
              {t('checkout.columns.customer')}
            </h3>

            {settings && orderType && onOrderTypeChange && (
              <OrderTypeCards
                value={orderType}
                onChange={(type) => {
                  onOrderTypeChange(type);
                  setPrint({ kind: billNow(type) ? 'receipt' : 'none', printerId: null });
                }}
                types={settings.enabledOrderTypes ?? []}
                routing={settings.kitchenRouting}
                receiptTiming={settings.receiptTiming}
                defaultType={settings.defaultOrderType}
              />
            )}

            {isDelivery && (
              <div className="space-y-2 rounded-lg border border-ink-200 p-2.5" data-testid="delivery-details">
                {deliveryMode === 'ask' ? (
                  <div className="flex gap-1 rounded-md bg-ink-100 p-0.5 text-xs font-medium" role="radiogroup">
                    {(['own', 'app'] as const).map((by) => (
                      <button key={by} type="button" role="radio" aria-checked={deliveryBy === by} data-testid={`delivery-by-${by}`} onClick={() => setDeliveryBy(by)}
                        className={`flex-1 rounded px-2 py-1 ${deliveryBy === by ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-500'}`}>
                        {t(`checkout.delivery.by.${by}`)}
                      </button>
                    ))}
                  </div>
                ) : <p className="text-xs text-ink-500">{t(`checkout.delivery.by.${deliveryMode}`)}</p>}
                {effectiveDeliveryBy === 'own' ? (
                  <>
                    <Input inputSize="sm" dir="ltr" inputMode="tel" placeholder={t('checkout.delivery.phone')} value={deliveryPhone} onChange={(e) => setDeliveryPhone(e.target.value)} data-testid="delivery-phone" />
                    <Input inputSize="sm" placeholder={t('checkout.delivery.address')} value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} data-testid="delivery-address" />
                    <Input inputSize="sm" placeholder={t('checkout.delivery.driver')} value={deliveryDriver} onChange={(e) => setDeliveryDriver(e.target.value)} data-testid="delivery-driver" />
                    {deliveryBlocker && <p className="text-2xs text-danger-600" data-testid="delivery-blocker">{deliveryBlocker}</p>}
                  </>
                ) : <p className="text-2xs text-ink-500">{t('checkout.delivery.appHint')}</p>}
              </div>
            )}

            {/* Two tabs rather than a dropdown with a blank option: a walk-in
                sale is a deliberate choice, not the absence of one. */}
            {CUSTOMERS && (customerRule !== 'off' || mode === 'credit') && (
            <div className={cn('grid shrink-0 gap-1 rounded-md bg-ink-100 p-1', customerRule === 'required' ? 'grid-cols-1' : 'grid-cols-2')}>
              {(customerRule === 'required' ? (['customer'] as const) : (['walkin', 'customer'] as const)).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setCustomerTab(tab);
                    if (tab === 'walkin') onCustomerChange(null);
                  }}
                  className={cn(
                    'rounded px-3 py-1.5 text-xs font-medium transition-colors',
                    customerTab === tab
                      ? 'bg-surface text-ink-900 shadow-xs'
                      : 'text-ink-500 hover:text-ink-800',
                  )}
                >
                  {t(`checkout.customer.${tab === 'walkin' ? 'tabWalkin' : 'tabCustomer'}`)}
                </button>
              ))}
            </div>
            )}

            {!CUSTOMERS || (customerRule === 'off' && mode !== 'credit') || (customerTab === 'walkin' && customerRule !== 'required') ? (
              <div className="rounded-md border border-dashed border-ink-300 px-3 py-6 text-center">
                <UserRound aria-hidden className="mx-auto h-5 w-5 text-ink-300" />
                <p className="mt-1.5 text-sm font-medium text-ink-700">
                  {t('checkout.customer.walking')}
                </p>
                <p className="mt-0.5 text-2xs text-ink-400">
                  {t('checkout.customer.walkingHint')}
                </p>
              </div>
            ) : (
              <>
                {customerRule === 'required' && (
                  <p className="text-2xs font-medium text-ink-500" data-testid="customer-required-note">{t('checkout.customer.requiredHint')}</p>
                )}
                <SearchableSelect
                  size="sm"
                  options={customers.map((entry) => ({
                    value: entry.id,
                    label: nameOf(entry),
                    description: entry.phone,
                  }))}
                  value={customerId}
                  onChange={onCustomerChange}
                  placeholder={t('checkout.customer.select')}
                  isClearable
                  error={Boolean(customerBlocker)}
                />
                {!customer && !adding && (
                  <button type="button" className="self-start text-xs font-medium text-brand-700 underline" onClick={() => setAdding(true)} data-testid="customer-add-open">
                    {t('checkout.customer.addNew')}
                  </button>
                )}
                {adding && !customer && (
                  <div className="space-y-2 rounded-md border border-ink-200 p-3" data-testid="customer-add">
                    <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('checkout.customer.newName')} autoFocus
                           className="h-9 w-full rounded-md border border-ink-200 px-2.5 text-sm" data-testid="customer-add-name" />
                    <input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="05XXXXXXXX" dir="ltr" inputMode="tel"
                           className="h-9 w-full rounded-md border border-ink-200 px-2.5 text-sm" data-testid="customer-add-phone" />
                    {addError && <p className="text-2xs text-danger-600" data-testid="customer-add-error">{addError}</p>}
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void addCustomer()} disabled={savingCustomer} data-testid="customer-add-save">{t('checkout.customer.addSave')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>{t('common.cancel')}</Button>
                    </div>
                  </div>
                )}
                {customerBlocker && <p className="text-2xs text-danger-600" data-testid="customer-blocker">{customerBlocker}</p>}

                {customer && (
                  <div className="space-y-2 rounded-md border border-ink-200 p-3">
                    <p className="text-sm font-semibold text-ink-900">{nameOf(customer)}</p>

                    <dl className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <dt className="text-ink-500">{t('checkout.customer.phone')}</dt>
                        <dd className="text-ink-700" dir="ltr">
                          {customer.phone || '—'}
                        </dd>
                      </div>

                      <div className="flex justify-between">
                        <dt className="text-ink-500">{t('checkout.customer.outstanding')}</dt>
                        <dd>
                          <CurrencyDisplay
                            amount={customer.balanceH}
                            className={cn(
                              'font-medium',
                              customer.balanceH > 0 ? 'text-warning-700' : 'text-ink-700',
                            )}
                          />
                        </dd>
                      </div>

                      <div className="flex justify-between">
                        <dt className="text-ink-500">{t('checkout.customer.lastVisit')}</dt>
                        <dd className="text-ink-700">
                          {(() => {
                            const days = daysSince(customer.updatedAt);
                            if (days === null) return t('checkout.customer.never');
                            if (days === 0) return t('checkout.customer.today');
                            return t('checkout.customer.daysAgo', { days });
                          })()}
                        </dd>
                      </div>
                    </dl>

                    {customer.balanceH > 0 && (
                      <div className="border-t border-dashed border-ink-200 pt-2">
                        <Switch
                          checked={settle}
                          onCheckedChange={setSettle}
                          label={t('checkout.payment.settle')}
                          description={t('checkout.payment.settleHint')}
                        />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Served by sits under the customer, because it answers the same
                kind of question: who is this sale attached to? */}
            {settings?.servedBy !== 'off' && serviceLines.length > 0 && (
              <div className="shrink-0 space-y-1 border-t border-dashed border-ink-200 pt-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-ink-600">
                  {t('checkout.customer.servedBy')}
                  {settings?.servedBy === 'required' && (
                    <span aria-hidden className="text-danger-500">
                      *
                    </span>
                  )}
                </span>

                <SearchableSelect
                  size="sm"
                  options={staff.map((member) => ({
                    value: member.id,
                    label: language === 'ar' ? member.nameAr : member.nameEn,
                    description: member.username,
                  }))}
                  value={servedById}
                  onChange={setServedById}
                  placeholder={t('checkout.customer.servedByPlaceholder')}
                  isClearable
                  error={Boolean(servedByBlocker)}
                />

                {/* Each service on its own line: two people on one bill (haircut by one, beard by another). */}
                {serviceLines.length > 1 && (
                  <ul className="space-y-1 pt-1" data-testid="line-providers">
                    {serviceLines.map((line) => (
                      <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] items-center gap-2">
                        <span className="truncate text-2xs text-ink-600">{line.quantity > 1 ? `${line.quantity}× ` : ''}{language === 'ar' ? line.nameAr : line.nameEn}</span>
                        <SearchableSelect
                          size="sm"
                          options={staff.map((member) => ({ value: member.id, label: language === 'ar' ? member.nameAr : member.nameEn }))}
                          value={lineProvider[line.id] ?? null}
                          onChange={(value) => setLineProvider((cur) => ({ ...cur, [line.id]: value }))}
                          placeholder={servedById ? t('checkout.customer.sameAsOrder') : t('checkout.customer.servedByPlaceholder')}
                          isClearable
                          error={Boolean(servedByBlocker) && !providerFor(line.id)}
                          data-testid={`line-provider-${line.itemId}`}
                        />
                      </li>
                    ))}
                  </ul>
                )}

                {servedByBlocker && <p className="text-2xs text-danger-600">{servedByBlocker}</p>}
              </div>
            )}
          </section>

          {/* Payment */}
          <section className="flex flex-col gap-2 lg:min-h-0 lg:overflow-y-auto">
            <h3 className="shrink-0 text-2xs font-semibold uppercase tracking-wider text-ink-400">
              {t('checkout.columns.payment')}
            </h3>

            <div className="grid grid-cols-2 gap-1.5">
              {MODES.map((entry) => {
                const Icon = entry.icon;
                const selected = mode === entry.value;
                return (
                  <button
                    key={entry.value}
                    type="button"
                    onClick={() => setMode(entry.value)}
                    className={cn(
                      'flex items-center gap-2 rounded-md border px-2.5 py-2 transition-colors',
                      selected
                        ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500/30'
                        : 'border-ink-200 hover:border-ink-300',
                    )}
                  >
                    <Icon
                      aria-hidden
                      className={cn('h-4 w-4 shrink-0', selected ? 'text-brand-600' : 'text-ink-400')}
                    />
                    <span className="truncate text-xs font-medium text-ink-800">
                      {t(`checkout.payment.${entry.value}`)}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Amount due is the anchor for everything in this column. */}
            <div className="rounded-md border border-brand-200 bg-brand-50/60 px-3 py-2.5 text-center">
              <p className="text-2xs font-medium uppercase tracking-wide text-brand-700">
                {t('checkout.payment.due')}
              </p>
              <CurrencyDisplay
                amount={targetH}
                className="mt-0.5 block text-2xl font-semibold text-ink-900"
              />
              {alreadyPaidH > 0 && (
                <p className="mt-1 text-xs text-ink-600">
                  {alreadyPaidLabel}: <CurrencyDisplay amount={alreadyPaidH} className="font-medium" />
                </p>
              )}
            </div>

            {(mode === 'cash' || mode === 'mixed') && (
              <div className="space-y-2">
                {mode === 'mixed' && (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-ink-600">
                      {t('checkout.payment.cardAmount')}
                    </span>
                    <PriceInput
                      inputSize="sm"
                      value={card}
                      onChange={(event) => setCard(event.target.value)}
                      placeholder="0.00"
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-ink-600">
                    {mode === 'mixed'
                      ? t('checkout.payment.cashAmount')
                      : t('checkout.payment.received')}
                  </span>
                  <PriceInput
                    inputSize="lg"
                    autoFocus={typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches}
                    value={cash}
                    onChange={(event) => setCash(event.target.value)}
                    invalid={shortfallH > 0 && cash !== ''}
                    placeholder={fromMinorUnits(Math.max(0, targetH - cardH))}
                  />
                </label>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCash(fromMinorUnits(Math.max(0, targetH - cardH)))}
                    className="min-h-[2.5rem] rounded-md border border-ink-200 px-3 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-100"
                  >
                    {t('checkout.payment.exact')}
                  </button>
                  {/* The notes a customer is likely to hand over for this amount:
                      SAR 14 → 20, 50, 100 — never a button smaller than what is owed. */}
                  {[500, 1000, 2000, 5000, 10000, 20000, 50000]
                    .filter((note) => note > Math.max(0, targetH - cardH))
                    .slice(0, 3)
                    .map((amount) => (
                    <button
                      key={amount}
                      type="button"
                      onClick={() => setCash(fromMinorUnits(amount))}
                      className="numeric min-h-[2.5rem] rounded-md border border-ink-200 px-3 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-100"
                    >
                      {amount / 100}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode === 'credit' && customer && !creditBlocker && (
              <dl className="space-y-1 rounded-md border border-ink-200 p-3 text-xs">
                <div className="flex justify-between">
                  <dt className="text-ink-500">{t('checkout.payment.currentOutstanding')}</dt>
                  <dd>
                    <CurrencyDisplay amount={customer.balanceH} className="text-ink-700" />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-500">{t('checkout.payment.thisOrder')}</dt>
                  <dd>
                    <CurrencyDisplay amount={dueH} className="text-ink-700" />
                  </dd>
                </div>
                <div className="flex justify-between border-t border-dashed border-ink-200 pt-1.5">
                  <dt className="font-semibold text-ink-900">
                    {t('checkout.payment.newOutstanding')}
                  </dt>
                  <dd>
                    <CurrencyDisplay
                      amount={customer.balanceH + dueH}
                      className="font-semibold text-warning-700"
                    />
                  </dd>
                </div>
              </dl>
            )}

            {/* Running state: what is still owed, or what to hand back. */}
            {creditBlocker ? (
              <Alert tone="danger" compact icon={<AlertTriangle className="h-3.5 w-3.5" />}>
                {creditBlocker}
              </Alert>
            ) : shortfallH > 0 && mode !== 'credit' ? (
              <div className="flex items-center justify-between rounded-md border border-warning-100 bg-warning-50 px-3 py-2.5">
                <span className="text-sm font-medium text-warning-700">
                  {t('checkout.payment.remaining')}
                </span>
                <CurrencyDisplay
                  amount={shortfallH}
                  className="text-xl font-semibold text-warning-700"
                />
              </div>
            ) : changeH > 0 ? (
              <div className="flex items-center justify-between rounded-md border border-success-100 bg-success-50 px-3 py-2.5">
                <span className="text-sm font-medium text-success-700">
                  {t('checkout.payment.change')}
                </span>
                <CurrencyDisplay
                  amount={changeH}
                  className="text-xl font-semibold text-success-700"
                />
              </div>
            ) : null}
          </section>
        </div>
      </Modal>

      {/* Final confirmation — the last chance to catch a mistyped tender. */}
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        size="sm"
        dismissible={!submitting}
        title={t('checkout.confirm.title')}
        description={t('checkout.confirm.description')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={submitting}>
              {t('checkout.confirm.back')}
            </Button>
            <Button onClick={place} loading={submitting}>
              {t('checkout.confirm.place')}
            </Button>
          </>
        }
      >
        <dl className="space-y-1.5 rounded-md bg-ink-50 p-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-ink-500">{t('checkout.confirm.orderTotal')}</dt>
            <dd>
              <CurrencyDisplay amount={targetH} className="font-semibold text-ink-900" />
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-ink-500">{t('checkout.confirm.paymentMethod')}</dt>
            <dd className="font-medium text-ink-800">{modeLabel}</dd>
          </div>

          {mode === 'mixed' && (
            <>
              <div className="flex justify-between text-xs">
                <dt className="text-ink-500">{t('checkout.payment.cardAmount')}</dt>
                <dd>
                  <CurrencyDisplay amount={Math.min(cardH, targetH)} className="text-ink-700" />
                </dd>
              </div>
              <div className="flex justify-between text-xs">
                <dt className="text-ink-500">{t('checkout.payment.cashAmount')}</dt>
                <dd>
                  <CurrencyDisplay amount={cashH} className="text-ink-700" />
                </dd>
              </div>
            </>
          )}

          {changeH > 0 && (
            <div className="flex justify-between border-t border-dashed border-ink-200 pt-1.5">
              <dt className="text-ink-500">{t('checkout.payment.change')}</dt>
              <dd>
                <CurrencyDisplay amount={changeH} className="font-semibold text-success-600" />
              </dd>
            </div>
          )}
        </dl>
        <div className="mt-3 border-t border-ink-100 pt-3">
          {orderType && settings?.receiptTiming?.[orderType] === 'on_completion' && (
            <p className="mb-2 rounded-md bg-info-50 px-2.5 py-1.5 text-xs text-info-800" data-testid="bill-later-note">{t('orders.billLater', { type: t(`kitchen.orderType.${orderType}` as TranslationKey) })}</p>
          )}
          <ReceiptChoice value={print} onChange={setPrint} />
        </div>
      </Modal>
    </>
  );
}
