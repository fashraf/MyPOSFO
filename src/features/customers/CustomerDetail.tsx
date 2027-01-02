import { useEffect, useState } from 'react';
import { CashDestination, type CashTo } from '@/features/customers/CashDestination';
import { ArrowDownLeft, ArrowUpRight, HandCoins, RotateCcw, Wallet } from 'lucide-react';
import {
  Alert,
  Button,
  CurrencyDisplay,
  Drawer,
  FormField,
  InfoHint,
  LoadingState,
  Modal,
  PriceInput,
  Select,
  Textarea,
  Tooltip,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { LoyaltyPanel } from './LoyaltyPanel';
import { formatDate, formatPercent, fromMinorUnits, toMinorUnits } from '@/lib/format';
import { useI18n, useTranslation } from '@/i18n';
import { availableCreditH, creditUtilisation } from '@/types/sales';
import type { Customer, StatementEntry, StatementEntryKind } from '@/types/sales';

const ENTRY_ICONS: Record<StatementEntryKind, typeof ArrowUpRight> = {
  credit_sale: ArrowUpRight,
  payment: ArrowDownLeft,
  credit_note: RotateCcw,
  cancellation: RotateCcw,
  refund: RotateCcw,
};

/** Utilisation drives the bar colour: green, amber near the ceiling, red past it. */
function utilisationTone(ratio: number, overLimit: boolean) {
  if (overLimit) return 'bg-danger-500';
  if (ratio >= 0.9) return 'bg-warning-500';
  return 'bg-brand-500';
}

export interface CustomerDetailProps {
  customer: Customer | null;
  open: boolean;
  onClose: () => void;
  statement: StatementEntry[];
  loading: boolean;
  onRecordPayment: (input: {
    amountH: number;
    method: 'cash' | 'card';
    note: string;
    cashTo?: CashTo;
  }) => Promise<boolean>;
  /** R-10: pay back credit the customer holds (shown only when the balance is in their favour and allowed). */
  onRefundCredit?: (input: { amountH: number; method: 'cash' | 'card'; note: string; cashTo?: CashTo }) => Promise<boolean>;
}

export function CustomerDetail({
  customer,
  open,
  onClose,
  statement,
  loading,
  onRecordPayment,
  onRefundCredit,
}: CustomerDetailProps) {
  const { t } = useTranslation();
  const { language } = useI18n();

  const [paying, setPaying] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [cashTo, setCashTo] = useState<CashTo>('drawer');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!paying) return;
    setAmount('');
    setMethod('cash');
    setNote('');
    setError(null);
  }, [paying]);

  if (!customer) return null;

  const name = language === 'ar' ? customer.nameAr : customer.nameEn;
  const ratio = creditUtilisation(customer);
  const available = availableCreditH(customer);
  const overLimit = customer.balanceH > customer.creditLimitH;
  const cashOnly = customer.creditLimitH === 0;

  const amountH = toMinorUnits(amount || '0');
  /* V119-03: a refund pays credit back, so the balance moves up towards zero (−40 + 40 = 0) — the same arithmetic
     the posted receipt uses; a payment moves it down. */
  const afterH = refunding ? customer.balanceH + amountH : customer.balanceH - amountH;
  const settlesFully = amountH > 0 && afterH === 0;
  const creditH = Math.max(0, -customer.balanceH);
  const tooMuch = refunding ? amountH > creditH : amountH > customer.balanceH;

  async function submitPayment() {
    if (amountH <= 0 || tooMuch) {
      setError(refunding ? t('customers.refund.amountHelp') : t('customers.payment.amountHelp'));
      return;
    }

    setSubmitting(true);
    const succeeded = refunding && onRefundCredit
      ? await onRefundCredit({ amountH, method, note, cashTo })
      : await onRecordPayment({ amountH, method, note, cashTo });
    setSubmitting(false);
    if (succeeded) { setPaying(false); setRefunding(false); }
  }

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        size="lg"
        title={name}
        description={customer.phone}
        footer={
          customer.balanceH > 0 ? (
            <Button leadingIcon={<HandCoins />} onClick={() => { setRefunding(false); setPaying(true); }}>
              {t('customers.detail.recordPayment')}
            </Button>
          ) : customer.balanceH < 0 && onRefundCredit ? (
            <Button variant="outline" leadingIcon={<HandCoins />} onClick={() => { setRefunding(true); setPaying(true); }} data-testid="customer-refund-credit">
              {t('customers.refund.action')}
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-5">
          {/* Balance and credit position */}
          <div className="rounded-lg border border-ink-200 bg-surface p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm text-ink-500">{t('customers.columns.balance')}</p>
                <CurrencyDisplay
                  amount={customer.balanceH}
                  className={cn(
                    'mt-0.5 block text-2xl font-semibold',
                    overLimit ? 'text-danger-600' : 'text-ink-900',
                  )}
                />
                {/* OPS-P0-07: a negative balance is money the business owes the customer, not a debt. */}
                {customer.balanceH < 0 && <p className="mt-0.5 text-xs text-success-700" data-testid="customer-in-credit">{t('customers.detail.inCredit')}</p>}
              </div>

              <span
                aria-hidden
                className="flex h-9 w-9 items-center justify-center rounded-md bg-ink-100 text-ink-400"
              >
                <Wallet className="h-4.5 w-4.5" />
              </span>
            </div>

            {cashOnly ? (
              <p className="mt-3 text-sm text-ink-500">{t('customers.credit.none')}</p>
            ) : (
              <div className="mt-4 space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-1.5 text-ink-500">
                    {t('customers.credit.utilisation')}
                    <InfoHint content={t('customers.credit.utilisationHelp')} />
                  </span>
                  <span className="numeric font-medium text-ink-700">
                    {formatPercent(ratio, { language, maximumFractionDigits: 0 })}
                  </span>
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
                  <div
                    className={cn('h-full rounded-full transition-all', utilisationTone(ratio, overLimit))}
                    style={{ width: `${Math.min(100, ratio * 100)}%` }}
                  />
                </div>

                <p className={cn('text-xs', overLimit ? 'text-danger-600' : 'text-ink-500')}>
                  {overLimit
                    ? t('customers.credit.overLimit', {
                        amount: fromMinorUnits(customer.balanceH - customer.creditLimitH),
                      })
                    : available === 0
                      ? t('customers.credit.atLimit')
                      : t('customers.credit.available', { amount: fromMinorUnits(available) })}
                </p>
              </div>
            )}
          </div>

          {overLimit && (
            <Alert tone="warning" title={t('customers.filters.overLimit')}>
              {t('customers.summary.overLimitHelp')}
            </Alert>
          )}

          <LoyaltyPanel customerId={customer.id} />

          {/* Statement */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-ink-400">
              {t('customers.detail.statement')}
              <InfoHint content={t('customers.detail.statementHelp')} />
            </h3>

            {loading ? (
              <LoadingState className="py-10" />
            ) : statement.length === 0 ? (
              <div className="rounded-md border border-dashed border-ink-300 px-4 py-8 text-center">
                <p className="text-base font-medium text-ink-700">
                  {t('customers.detail.noActivity')}
                </p>
                <p className="mt-0.5 text-sm text-ink-400">
                  {t('customers.detail.noActivityHint')}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-ink-200 overflow-hidden rounded-md border border-ink-200">
                {[...statement].reverse().map((entry) => {
                  const Icon = ENTRY_ICONS[entry.kind];
                  const increases = entry.amountH > 0;

                  return (
                    <li key={entry.id} className="flex items-center gap-3 px-3.5 py-2.5">
                      <Tooltip content={t(`customers.detail.entryKind.${entry.kind}`)}>
                        <span
                          aria-hidden
                          className={cn(
                            'flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
                            increases
                              ? 'bg-warning-50 text-warning-600'
                              : 'bg-success-50 text-success-600',
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                      </Tooltip>

                      <div className="min-w-0 flex-1">
                        <p className="numeric truncate text-base font-medium text-ink-900">
                          {entry.reference}
                        </p>
                        <p className="text-xs text-ink-400">
                          {formatDate(entry.date, { language, withTime: true })}
                        </p>
                      </div>

                      <div className="text-end">
                        <CurrencyDisplay
                          amount={entry.amountH}
                          signed
                          className="block text-base font-medium"
                        />
                        <span className="numeric text-xs text-ink-400">
                          {t('customers.detail.running')}: {fromMinorUnits(entry.balanceH)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </Drawer>

      {/* Record payment */}
      <Modal
        open={paying}
        onClose={() => setPaying(false)}
        title={refunding ? t('customers.refund.title') : t('customers.payment.title')}
        description={refunding ? t('customers.refund.description') : t('customers.payment.description')}
        dismissible={!submitting}
        footer={
          <>
            <Button variant="outline" onClick={() => setPaying(false)} disabled={submitting}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submitPayment} loading={submitting} disabled={amountH <= 0 || tooMuch}>
              {refunding ? t('customers.refund.confirm') : t('customers.payment.confirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-md border border-ink-200 bg-ink-50/60 px-4 py-3">
            <span className="text-sm text-ink-500">{refunding ? t('customers.refund.available') : t('customers.payment.outstanding')}</span>
            <CurrencyDisplay
              amount={refunding ? creditH : customer.balanceH}
              className="text-md font-semibold text-ink-900"
            />
          </div>

          <FormField
            label={refunding ? t('customers.refund.amount') : t('customers.payment.amount')}
            required
            error={error ?? undefined}
            help={refunding ? t('customers.refund.amountHelp') : t('customers.payment.amountHelp')}
          >
            <PriceInput
              inputSize="lg"
              autoFocus
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setError(null);
              }}
              invalid={tooMuch}
              placeholder="0.00"
            />
          </FormField>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setAmount(fromMinorUnits(refunding ? creditH : customer.balanceH))}
          >
            {refunding ? t('customers.refund.full') : t('customers.payment.payFull')}
          </Button>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={refunding ? t('customers.refund.method') : t('customers.payment.method')}>
              <Select
                value={method}
                onChange={(value) => setMethod(value as 'cash' | 'card')}
                options={[
                  { value: 'cash', label: t('pos.payment.cash') },
                  { value: 'card', label: t('pos.payment.card') },
                ]}
              />
            </FormField>
            {method === 'cash' && <CashDestination value={cashTo} onChange={setCashTo} outgoing={refunding} />}

            <FormField label={t('customers.payment.note')} showOptional>
              <Textarea
                rows={1}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder={t('customers.payment.noteHint')}
              />
            </FormField>
          </div>

          {amountH > 0 && !tooMuch && (
            <Alert tone={settlesFully ? 'success' : 'tip'} compact>
              {settlesFully ? (
                refunding ? t('customers.refund.settledHint') : t('customers.payment.settledHint')
              ) : (
                <span className="flex items-center gap-1.5" data-testid="payment-after">
                  {refunding ? t('customers.refund.after') : t('customers.payment.afterPayment')}:{' '}
                  <CurrencyDisplay amount={afterH} className="font-semibold" />
                </span>
              )}
            </Alert>
          )}
        </div>
      </Modal>
    </>
  );
}
