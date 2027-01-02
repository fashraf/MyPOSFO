import { useEffect, useMemo, useState } from 'react';
import { invoiceDueH } from '@/services/salesService';
import { AlertTriangle, Ban, Link2, PencilLine, Printer, RotateCcw } from 'lucide-react';
import { OrderTracker } from './OrderTracker';
import { useFoodService } from '@/services/menuConfigService';
import { PrintDialog } from './PrintDialog';
import { companyService, customerService, kitchenService, safeCall, settingsService } from '@/services';
import { useSession } from '@/contexts/SessionContext';
import { stageOf, type KitchenOrder } from '@/types/kitchen';
import type { CompanyProfile } from '@/types/company';
import type { Customer } from '@/types/sales';
import { CANCEL_REASONS, type CancelReasonCode } from '@/types/sales';
import {
  Button,
  CurrencyDisplay,
  Drawer,
  FormField,
  Modal,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatCurrency, formatDate, formatQuantity } from '@/lib/format';
import { useI18n, useTranslation } from '@/i18n';
import { allocateRefund, computeReturnTotals, isDivisibleUnit, lineGrossH, normaliseQuantity, refundableByMethod, type RefundPart } from '@/types/sales';
import type {
  CreditNote,
  CreditNoteLine,
  PaymentMethod,
  ReturnReason,
  Sale,
} from '@/types/sales';

const REASONS: ReturnReason[] = [
  'damaged',
  'not_as_described',
  'changed_mind',
  'wrong_item',
  'other',
];

export interface SaleDetailProps {
  sale: Sale | null;
  open: boolean;
  onClose: () => void;
  notes: CreditNote[];
  remaining: Record<string, number>;
  canReturn: boolean;
  canVoid: boolean;
  /** Offered only while the kitchen has not started the order. */
  canEdit: boolean;
  onEdit: () => void;
  onReturn: (input: {
    lines: { saleLineId: string; quantity: number }[];
    reason: ReturnReason;
    note: string;
    refundMethod: PaymentMethod;
    refunds?: RefundPart[];
  }) => Promise<boolean>;
  onVoid: (reason: string, code: CancelReasonCode, options?: { restock?: boolean }) => Promise<boolean>;
}

export function SaleDetail({
  sale,
  open,
  onClose,
  notes,
  remaining,
  canReturn,
  canVoid,
  canEdit,
  onEdit,
  onReturn,
  onVoid,
}: SaleDetailProps) {
  const { t } = useTranslation();
  const { language } = useI18n();

  const nameOf = <T extends { nameAr: string; nameEn: string }>(record: T) =>
    language === 'ar' ? record.nameAr : record.nameEn;

  /* Orders from before checkout recorded their routing (WEB-07, history): use today's routing for the order type,
     and only when no kitchen ticket was ever made for them. */
  const [routing, setRouting] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (!sale || sale.kitchenRoute) return;
    void safeCall(() => settingsService.get(sale.branchId ?? '')).then((r) => { if (r.ok) setRouting((r.data as { kitchenRouting?: Record<string, string> }).kitchenRouting ?? {}); });
  }, [sale]);
  const [returning, setReturning] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [reason, setReason] = useState<ReturnReason>('damaged');
  const [note, setNote] = useState('');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  /* NQA-04: the refund goes back the way it was paid, method by method; the cashier can move it between those methods. */
  const [refundSplit, setRefundSplit] = useState<RefundPart[]>([]);
  const [splitEdited, setSplitEdited] = useState(false);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidCode, setVoidCode] = useState<CancelReasonCode | ''>('');
  /* OPS-P0-02: after the food was made (or goods handed over) nothing goes back on the shelf unless someone says so. */
  const [restock, setRestock] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [ticket, setTicket] = useState<KitchenOrder | null>(null);
  const [company, setCompany] = useState<CompanyProfile | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const { branches } = useSession();

  /* Live status, the business header for printing, and the buyer. */
  useEffect(() => {
    if (!open || !sale) return;
    let cancelled = false;
    void (async () => {
      const [ticketResult, companyResult, customerResult] = await Promise.all([
        safeCall(() => kitchenService.forOrder(sale.invoiceNumber)),
        safeCall(() => companyService.get()),
        sale.customerId ? safeCall(() => customerService.get(sale.customerId!)) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      setTicket(ticketResult.ok ? ticketResult.data : null);
      setCompany(companyResult.ok ? companyResult.data : null);
      setCustomer(customerResult && customerResult.ok ? customerResult.data : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, sale]);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!returning) return;
    setQuantities({});
    setReason('damaged');
    setNote('');
    setRefundMethod(sale?.payments[0]?.method ?? 'cash');
    setRefundSplit([]);
    setSplitEdited(false);
    setFormError(null);
  }, [returning, sale]);

  useEffect(() => {
    if (!voiding) return;
    setVoidReason('');
    setVoidCode('');
    setRestock(true);
    setFormError(null);
  }, [voiding]);

  const returnableTotal = useMemo(
    () => Object.values(remaining).reduce((sum, quantity) => sum + quantity, 0),
    [remaining],
  );

  const proposedLines: CreditNoteLine[] = useMemo(() => {
    if (!sale) return [];
    return sale.lines
      .filter((line) => (quantities[line.id] ?? 0) > 0)
      .map((line) => ({
        saleLineId: line.id,
        itemId: line.itemId,
        nameAr: line.nameAr,
        nameEn: line.nameEn,
        quantity: quantities[line.id],
        unitPriceH: line.unitPriceH,
      }));
  }, [sale, quantities]);

  const returnTotals = computeReturnTotals(proposedLines, sale ?? undefined);
  const refundable = useMemo(() => (sale ? refundableByMethod(sale, notes) : { cash: 0, card: 0, credit: 0 }), [sale, notes]);
  const paidMethods = (['cash', 'card', 'credit'] as PaymentMethod[]).filter((m) => sale?.payments.some((p) => p.method === m));
  /* Until the cashier changes it, the split follows the total (5 card + 20 cash for a full return of that invoice). */
  useEffect(() => {
    if (!sale || splitEdited) return;
    setRefundSplit(allocateRefund(sale, notes, returnTotals.totalH));
  }, [sale, notes, returnTotals.totalH, splitEdited]);
  const splitSum = refundSplit.reduce((sum, p) => sum + p.amountH, 0);
  const splitOver = refundSplit.find((p) => p.amountH > refundable[p.method]);

  /* NQA-21: only food service has a kitchen. A haircut is never "waiting for the kitchen"; elsewhere the order shows
     the kitchen steps only if it really has a ticket. R-01: every hook stays above the early return below (React #310). */
  const food = useFoodService();

  if (!sale) return null;

  const isVoided = sale.status === 'voided';
  /* WEB-07: an order routed nowhere ("Do not send") never waits for the kitchen. */
  const route = sale.kitchenRoute ?? (ticket ? 'kitchen' : routing?.[sale.orderType ?? 'takeaway'] ?? 'kitchen');
  const stage = stageOf(ticket, isVoided, food && route !== 'none' && sale.lines.some((line) => line.kind !== 'product'));
  const paidOnInvoiceH = sale.payments.filter((p) => p.method !== 'credit').reduce((n, p) => n + p.amountH, 0);
  const onAccountH = sale.payments.filter((p) => p.method === 'credit').reduce((n, p) => n + p.amountH, 0);
  const hasStock = sale.lines.some((line) => line.kind === 'product' || (line.components ?? []).length > 0);
  const kitchenStarted = Boolean(ticket && (ticket.status !== 'open' || ticket.items.some((i) => i.completedQuantity > 0)));
  const branch = branches.find((candidate) => candidate.id === sale.branchId);

  async function submitReturn() {
    if (proposedLines.length === 0) {
      setFormError(t('sales.returnDialog.nothingSelected'));
      return;
    }
    if (reason === 'other' && !note.trim()) {
      setFormError(t('sales.returnDialog.noteRequired'));
      return;
    }
    if (returnTotals.totalH <= 0) {
      setFormError(t('sales.returnDialog.nothingSelected'));
      return;
    }
    if (paidMethods.length > 0 && splitSum !== returnTotals.totalH) {
      setFormError(t('sales.returnDialog.splitMismatch', { sum: formatCurrency(splitSum, { language }), total: formatCurrency(returnTotals.totalH, { language }) }));
      return;
    }
    if (splitOver) {
      setFormError(t('sales.returnDialog.splitOver', { method: t(`pos.payment.${splitOver.method}`), max: formatCurrency(refundable[splitOver.method], { language }) }));
      return;
    }
    const parts = refundSplit.filter((p) => p.amountH > 0);

    setSubmitting(true);
    const succeeded = await onReturn({
      lines: proposedLines.map((line) => ({
        saleLineId: line.saleLineId,
        quantity: line.quantity,
      })),
      reason,
      note,
      refundMethod: parts.length ? [...parts].sort((a, b) => b.amountH - a.amountH)[0]!.method : refundMethod,
      refunds: parts.length ? parts : undefined,
    });
    setSubmitting(false);

    if (succeeded) setReturning(false);
  }

  async function submitVoid() {
    if (!voidCode) {
      setFormError(t('cancelOrder.pickReason'));
      return;
    }
    if (voidCode === 'other' && !voidReason.trim()) {
      setFormError(t('cancelOrder.noteRequired'));
      return;
    }

    const label = t(`cancelOrder.reasons.${voidCode}`);
    setSubmitting(true);
    const succeeded = await onVoid(voidReason.trim() ? `${label} — ${voidReason.trim()}` : label, voidCode, { restock });
    setSubmitting(false);

    if (succeeded) setVoiding(false);
  }

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        size="lg"
        title={t('sales.detail.title', { invoice: sale.invoiceNumber })}
        description={formatDate(sale.soldAt, { language, withTime: true })}
        footer={
          <div className="flex w-full flex-wrap items-center gap-2">
            <Button leadingIcon={<Printer />} onClick={() => setPrinting(true)}>
              {t('sales.actions.print')}
            </Button>
            {canEdit && !isVoided && notes.length === 0 && !kitchenStarted && (
              <Button variant="outline" leadingIcon={<PencilLine />} onClick={() => (sale.zatca ? setConfirmEdit(true) : onEdit())} data-testid="sale-edit">
                {t('cancelOrder.edit')}
              </Button>
            )}
            <span className="flex-1" />
            {canReturn && !isVoided && returnableTotal > 0 && (
              <Button variant="outline" leadingIcon={<RotateCcw />} onClick={() => setReturning(true)}>
                {t('sales.actions.returnItems')}
              </Button>
            )}
            {canVoid && !isVoided && notes.length === 0 && (
              <Button variant="outline" className="border-danger-200 text-danger-600 hover:bg-danger-50" leadingIcon={<Ban />} onClick={() => setVoiding(true)}>
                {t('sales.actions.voidSale')}
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-3">
          {isVoided && (
            <div className="flex items-start gap-2.5 rounded-md border border-danger-200 bg-danger-50 px-3.5 py-3">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-danger-600" />
              <p className="text-sm text-danger-700">
                {t('sales.detail.voidedBanner', {
                  actor: sale.voidedBy ?? '—',
                  reason: sale.voidReason ?? '—',
                })}
              </p>
            </div>
          )}

          {(food || ticket) && <OrderTracker stage={stage} paidAt={sale.soldAt} ticket={ticket} orderType={sale.orderType} onAccountH={invoiceDueH(sale.invoiceNumber)} />}
          {/* R-05: where a delivery goes and who takes it. */}
          {sale.orderType === 'delivery' && sale.delivery && (
            <div className="rounded-md border border-ink-200 px-3 py-2 text-sm" data-testid="sale-delivery">
              <span className="font-medium text-ink-800">{t(`checkout.delivery.by.${sale.delivery.by}`)}</span>
              {sale.delivery.by === 'own' && (
                <span className="text-ink-600"> · <span dir="ltr">{sale.delivery.phone}</span> · {sale.delivery.address}{sale.delivery.driver ? ` · ${sale.delivery.driver}` : ''}</span>
              )}
            </div>
          )}

          {canEdit && !isVoided && kitchenStarted && (
            <p className="text-xs text-ink-500">{t('cancelOrder.editLocked')}</p>
          )}

          {(sale.replacesInvoice || sale.replacedByInvoice) && (
            <p className="flex items-center gap-1.5 text-sm text-ink-600">
              <Link2 aria-hidden className="h-4 w-4 text-ink-400" />
              {sale.replacesInvoice
                ? t('cancelOrder.replaces', { invoice: sale.replacesInvoice })
                : t('cancelOrder.replacedBy', { invoice: sale.replacedByInvoice! })}
            </p>
          )}

          {/* How it was paid, in the words used at the counter. */}
          <section className="space-y-1.5">
            <h3 className="eyebrow">{t('payBreakdown.title')}</h3>
            <dl className="divide-y divide-ink-200 rounded-md border border-ink-200 text-sm">
              <div className="flex justify-between px-4 py-1.5">
                <dt className="text-ink-500">{t('sales.detail.soldBy')}</dt>
                <dd className="font-medium text-ink-900">{sale.cashierName}</dd>
              </div>
              {/* Where it was taken: the app on which phone or till, or a browser, with versions. */}
              {(sale.source || sale.pendingSync) && (
                <div className="flex items-start justify-between gap-3 px-4 py-1.5">
                  <dt className="text-ink-500">{t('sales.detail.takenOn')}</dt>
                  <dd className="text-end text-ink-900" data-testid="taken-on">
                    <span className="block font-medium">
                      {sale.source?.channel === 'app' ? t('sales.detail.app', { device: sale.source.model ?? sale.source.deviceName ?? '' }) : t('sales.detail.web', { browser: sale.source?.browser ?? '', os: sale.source?.os ?? '' })}
                    </span>
                    <span className="block text-xs text-ink-500">
                      {[sale.source?.appVersion && `app ${sale.source.appVersion}`, sale.source?.webVersion && `web ${sale.source.webVersion}`].filter(Boolean).join(' · ')}
                    </span>
                    {sale.offlineAt && (
                      <span className="block text-xs text-warning-700">
                        {sale.pendingSync ? t('sales.detail.offlineWaiting') : t('sales.detail.offlineSynced', { at: new Date(sale.offlineAt).toLocaleString() })}
                      </span>
                    )}
                  </dd>
                </div>
              )}
              <div className="flex items-start justify-between gap-3 px-4 py-1.5">
                <dt className="text-ink-500">{t('payBreakdown.paidBy')}</dt>
                <dd className="text-end font-medium text-ink-900" data-testid="paid-by">
                  {sale.payments.length === 0
                    ? '—'
                    : sale.payments.map((payment) => (
                        <span key={payment.method} className="block">
                          {t(`payBreakdown.how.${payment.method}`)}
                          {sale.payments.length > 1 && (
                            <span className="ms-1.5 font-normal text-ink-500">
                              <CurrencyDisplay amount={payment.amountH} />
                            </span>
                          )}
                        </span>
                      ))}
                </dd>
              </div>
              {sale.tenderedH !== null && sale.tenderedH > 0 && (
                <>
                  <div className="flex justify-between px-4 py-1.5">
                    <dt className="text-ink-500">{t('payBreakdown.given')}</dt>
                    <dd><CurrencyDisplay amount={sale.tenderedH} className="font-medium text-ink-900" /></dd>
                  </div>
                  <div className="flex justify-between bg-success-50/60 px-4 py-1.5">
                    <dt className="font-medium text-success-700">{t('payBreakdown.change')}</dt>
                    <dd><CurrencyDisplay amount={sale.changeH} className="font-semibold text-success-700" /></dd>
                  </div>
                </>
              )}
              {(sale.refundH ?? 0) > 0 && (
                <div className="flex justify-between bg-warning-50/60 px-4 py-1.5">
                  <dt className="font-medium text-warning-700">{t('payBreakdown.refunded')}</dt>
                  <dd><CurrencyDisplay amount={sale.refundH!} className="font-semibold text-warning-700" /></dd>
                </div>
              )}
              {customer && (
                <div className="flex justify-between px-4 py-1.5">
                  <dt className="text-ink-500">{t('payBreakdown.customer')}</dt>
                  <dd className="font-medium text-ink-900">{nameOf(customer)}</dd>
                </div>
              )}
            </dl>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-2xs font-semibold uppercase tracking-wider text-ink-400">
              {t('sales.detail.lines')}
            </h3>

            <div className="overflow-hidden rounded-md border border-ink-200">
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>{t('catalog.columns.name')}</TableHeaderCell>
                    <TableHeaderCell numeric>{t('sales.detail.quantity')}</TableHeaderCell>
                    <TableHeaderCell numeric>{t('sales.detail.unitPrice')}</TableHeaderCell>
                    <TableHeaderCell numeric>{t('sales.detail.lineTotal')}</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {sale.lines.map((line) => {
                    const left = remaining[line.id] ?? line.quantity;
                    const returned = line.quantity - left;

                    return (
                      <TableRow key={line.id}>
                        <TableCell>
                          <p className="font-medium text-ink-900">{nameOf(line)}</p>
                          {line.modifiers && line.modifiers.length > 0 && (
                            <p className="text-xs text-ink-500">{line.modifiers.map((m) => nameOf(m)).join(' · ')}</p>
                          )}
                          {/* HR-P0-04: who performed this line (its own pick, or the order's "Served by" for a service). */}
                          {(line.servedByName || (line.kind === 'service' && sale.servedByName)) && (
                            <p className="text-xs text-ink-500" data-testid={`line-served-${line.id}`}>{t('sales.detail.servedBy', { name: line.servedByName || sale.servedByName || '' })}</p>
                          )}
                          {line.components?.map((c) => (
                            <p key={c.slotId} className="text-xs text-ink-500">
                              · {c.quantity > 1 ? `${c.quantity}× ` : ''}{nameOf(c)}
                              {c.modifiers?.length ? ` (${c.modifiers.map((m) => nameOf(m)).join(', ')})` : ''}
                              {c.allocatedH != null && <span className="numeric float-end">{formatCurrency(c.allocatedH * line.quantity, { language })}</span>}
                            </p>
                          ))}
                          {returned > 0 && (
                            <p className="text-xs text-warning-600">
                              {t('sales.detail.returnedQty')}:{' '}
                              <span className="numeric">
                                {formatQuantity(returned, { language })}
                              </span>
                            </p>
                          )}
                        </TableCell>
                        <TableCell numeric>{formatQuantity(line.quantity, { language, unit: line.unit })}</TableCell>
                        <TableCell numeric>
                          <CurrencyDisplay amount={line.unitPriceH} />
                        </TableCell>
                        <TableCell numeric className="font-medium text-ink-900">
                          <CurrencyDisplay amount={lineGrossH(line)} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </section>

          <dl className="space-y-1 rounded-md border border-ink-200 bg-ink-50/60 px-4 py-2.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-500">{t('sales.columns.subtotal')}</dt>
              <dd>
                <CurrencyDisplay amount={sale.subtotalH} className="text-ink-700" />
              </dd>
            </div>
            {sale.discountH > 0 && (
              <div className="flex justify-between">
                <dt className="text-ink-500">{t('pos.cart.discount')}</dt>
                <dd>
                  <CurrencyDisplay amount={-sale.discountH} className="text-danger-600" />
                </dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt className="text-ink-500">{t('sales.columns.tax')}</dt>
              <dd>
                <CurrencyDisplay amount={sale.taxH} className="text-ink-700" />
              </dd>
            </div>
            <div className="flex justify-between border-t border-ink-200 pt-2">
              <dt className="font-semibold text-ink-900">{t('sales.columns.total')}</dt>
              <dd>
                <CurrencyDisplay amount={sale.totalH} className="text-lg font-semibold text-ink-900" />
              </dd>
            </div>
          </dl>

          {notes.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-2xs font-semibold uppercase tracking-wider text-ink-400">
                {t('sales.detail.creditNotes')}
              </h3>
              <ul className="space-y-2">
                {notes.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between rounded-md border border-ink-200 px-3.5 py-2.5"
                  >
                    <div>
                      <p className="numeric text-base font-medium text-ink-900">
                        {entry.noteNumber}
                      </p>
                      <p className="text-xs text-ink-500">
                        {t(`sales.returnDialog.reasons.${entry.reason}`)}
                        {entry.note ? ` — ${entry.note}` : ''}
                      </p>
                    </div>
                    <CurrencyDisplay
                      amount={-entry.totalH}
                      className="font-semibold text-danger-600"
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </Drawer>

      <PrintDialog
        open={printing}
        onClose={() => setPrinting(false)}
        hasCustomer={Boolean(customer)}
        context={
          company
            ? {
                sale,
                company,
                customer,
                language: language === 'ar' ? 'ar' : 'en',
                branchName: branch ? (language === 'ar' ? branch.nameAr : branch.nameEn) : '',
              }
            : null
        }
      />

      {/* NQA-04: a reported invoice is never changed; correcting it means a credit note plus a new invoice. */}
      <Modal
        open={confirmEdit}
        onClose={() => setConfirmEdit(false)}
        title={t('cancelOrder.correctTitle', { invoice: sale.invoiceNumber })}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmEdit(false)}>{t('common.cancel')}</Button>
            <Button onClick={() => { setConfirmEdit(false); onEdit(); }} data-testid="sale-edit-confirm">{t('cancelOrder.correctGo')}</Button>
          </>
        }
      >
        <p className="text-sm text-ink-700" data-testid="sale-edit-explain">{t('cancelOrder.correctBody', { invoice: sale.invoiceNumber })}</p>
      </Modal>

      {/* Return */}
      <Modal
        open={returning}
        onClose={() => setReturning(false)}
        title={t('sales.returnDialog.title')}
        description={t('sales.returnDialog.description')}
        size="lg"
        dismissible={!submitting}
        footer={
          <>
            <Button variant="outline" onClick={() => setReturning(false)} disabled={submitting}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submitReturn} loading={submitting} disabled={returnTotals.totalH <= 0} data-testid="return-confirm">
              {t('sales.returnDialog.confirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ul className="divide-y divide-ink-200 overflow-hidden rounded-md border border-ink-200">
            {sale.lines.map((line) => {
              const max = remaining[line.id] ?? 0;
              const value = quantities[line.id] ?? 0;

              return (
                <li
                  key={line.id}
                  className={cn(
                    'flex items-center justify-between gap-4 px-3.5 py-2.5',
                    max === 0 && 'opacity-50',
                  )}
                >
                  <div className="min-w-0">
                    <p className="truncate text-base font-medium text-ink-900">{nameOf(line)}</p>
                    <p className="numeric text-xs text-ink-400">
                      {formatQuantity(max, { language })} / {formatQuantity(line.quantity, { language, unit: line.unit })}
                    </p>
                  </div>

                  <input
                    type="number"
                    min="0"
                    max={max}
                    step={isDivisibleUnit(line.unit) || !Number.isInteger(line.quantity) ? '0.001' : '1'}
                    inputMode={isDivisibleUnit(line.unit) || !Number.isInteger(line.quantity) ? 'decimal' : 'numeric'}
                    dir="ltr"
                    disabled={max === 0}
                    value={value === 0 ? '' : value}
                    placeholder="0"
                    onChange={(event) => {
                      /* OPS-P0-06: 0.5 kg back is a real return; whole units stay whole. */
                      /* R-02: a line sold by weight keeps decimals even if it was sold before the unit was recorded. */
                      const unit = line.unit ?? (Number.isInteger(line.quantity) ? undefined : 'kg');
                      const next = Math.min(max, normaliseQuantity(Number(event.target.value.replace(',', '.')) || 0, unit));
                      setQuantities((current) => ({ ...current, [line.id]: next }));
                      setFormError(null);
                    }}
                    className="numeric h-9 w-20 rounded border border-ink-200 bg-surface px-2 text-center text-base text-ink-900 shadow-xs outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-500/25 disabled:bg-ink-50"
                  />
                </li>
              );
            })}
          </ul>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('sales.returnDialog.reason')} required>
              <Select
                value={reason}
                onChange={(value) => setReason(value as ReturnReason)}
                options={REASONS.map((value) => ({
                  value,
                  label: t(`sales.returnDialog.reasons.${value}`),
                }))}
              />
            </FormField>

            {paidMethods.length > 0 ? (
              <FormField label={t('sales.returnDialog.refundMethod')} hint={t('sales.returnDialog.splitHint')}>
                <div className="space-y-1.5" data-testid="refund-split">
                  {paidMethods.map((m) => {
                    const part = refundSplit.find((p) => p.method === m)?.amountH ?? 0;
                    return (
                      <div key={m} className="flex items-center gap-2">
                        <span className="w-20 text-sm text-ink-700">{t(`pos.payment.${m}`)}</span>
                        <input
                          type="number" min="0" step="0.01" dir="ltr" data-testid={`refund-${m}`}
                          value={(part / 100).toFixed(2)}
                          onChange={(event) => {
                            const amountH = Math.max(0, Math.round((Number(event.target.value) || 0) * 100));
                            setSplitEdited(true);
                            setRefundSplit([...refundSplit.filter((p) => p.method !== m), { method: m, amountH }]);
                            setFormError(null);
                          }}
                          className="numeric h-9 w-28 rounded border border-ink-200 bg-surface px-2 text-end text-sm outline-none focus:border-brand-400"
                        />
                        <span className="text-xs text-ink-400">{t('sales.returnDialog.upTo', { max: formatCurrency(refundable[m], { language }) })}</span>
                      </div>
                    );
                  })}
                </div>
              </FormField>
            ) : (
              <FormField label={t('sales.returnDialog.refundMethod')}>
                <Select
                  value={refundMethod}
                  onChange={(value) => setRefundMethod(value as PaymentMethod)}
                  options={[
                    { value: 'cash', label: t('pos.payment.cash') },
                    { value: 'card', label: t('pos.payment.card') },
                    { value: 'credit', label: t('pos.payment.credit') },
                  ]}
                />
              </FormField>
            )}
          </div>

          <FormField
            label={t('sales.returnDialog.note')}
            hint={reason === 'other' ? t('sales.returnDialog.noteRequired') : undefined}
            required={reason === 'other'}
          >
            <Textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>

          {formError && (
            <p role="alert" className="text-sm text-danger-600">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-between rounded-md bg-ink-50 px-4 py-3">
            <span className="text-base font-medium text-ink-700">
              {t('sales.returnDialog.refundTotal')}
            </span>
            <CurrencyDisplay
              amount={returnTotals.totalH}
              className="text-lg font-semibold text-ink-900"
            />
          </div>
        </div>
      </Modal>

      {/* Void */}
      <Modal
        open={voiding}
        onClose={() => setVoiding(false)}
        title={t('sales.voidDialog.title')}
        description={t('sales.voidDialog.description')}
        size="md"
        dismissible={!submitting}
        footer={
          <>
            <Button variant="outline" onClick={() => setVoiding(false)} disabled={submitting}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={submitVoid} loading={submitting}>
              {t('sales.voidDialog.confirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {kitchenStarted && (
            <div className="flex items-start gap-2 rounded-md border border-warning-100 bg-warning-50 px-3 py-2 text-sm text-warning-700">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
              {t('cancelOrder.kitchenWarning')}
            </div>
          )}
          {/* OPS-P0-02: what happens to the goods is a separate choice from the refund. Food that was made, or goods
              that were handed over and not brought back, are recorded as waste — never silently put back on sale. */}
          {hasStock && (
            <div className="rounded-md border border-ink-200 px-3 py-2.5" data-testid="void-disposition">
              <p className="mb-1.5 text-sm font-medium text-ink-800">{t('cancelOrder.disposition.title')}</p>
              <div className="flex flex-col gap-1.5 text-sm">
                <label className="flex items-center gap-2"><input type="radio" checked={restock} onChange={() => setRestock(true)} data-testid="void-restock" /> {t('cancelOrder.disposition.restock')}</label>
                <label className="flex items-center gap-2"><input type="radio" checked={!restock} onChange={() => setRestock(false)} data-testid="void-waste" /> {t('cancelOrder.disposition.waste')}</label>
              </div>
            </div>
          )}
          <FormField label={t('sales.voidDialog.reason')} required error={formError && !voidCode ? formError : undefined}>
            <Select
              value={voidCode}
              placeholder={t('cancelOrder.choose')}
              onChange={(value) => {
                setVoidCode(value as CancelReasonCode);
                setFormError(null);
              }}
              options={CANCEL_REASONS.filter((code) => code !== 'edited').map((code) => ({
                value: code,
                label: t(`cancelOrder.reasons.${code}`),
              }))}
            />
          </FormField>
          <FormField
            label={t('cancelOrder.note')}
            required={voidCode === 'other'}
            showOptional={voidCode !== 'other'}
            error={formError && voidCode ? formError : undefined}
          >
            <Textarea
              rows={2}
              value={voidReason}
              placeholder={t('cancelOrder.notePlaceholder')}
              onChange={(event) => {
                setVoidReason(event.target.value);
                setFormError(null);
              }}
            />
          </FormField>
          {/* OPS-P0-07: money back is only what was paid on this invoice (cash/card); the on-account part comes off the
              customer's account — what they already paid against it stays as credit in their favour. */}
          <div className="space-y-1.5 rounded-md bg-ink-50 px-4 py-3 text-sm" data-testid="void-refund">
            <div className="flex items-center justify-between">
              <span className="text-ink-600">{t('cancelOrder.refund')}</span>
              <CurrencyDisplay amount={paidOnInvoiceH} className="text-lg font-semibold text-ink-900" />
            </div>
            {onAccountH > 0 && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-ink-600">{t('cancelOrder.offAccount')}</span>
                  <CurrencyDisplay amount={onAccountH} className="font-semibold text-ink-900" />
                </div>
                <p className="text-xs text-ink-500">{t('cancelOrder.offAccountHint')}</p>
              </>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
