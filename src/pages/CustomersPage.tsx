import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSession, useActorName } from '@/contexts/SessionContext';
import { LoyaltySettings } from '@/features/customers/LoyaltySettings';
import { AlertTriangle, HandCoins, UserPlus, Users, Wallet } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  CurrencyDisplay,
  EmptyState,
  ErrorState,
  InfoHint,
  KpiCard,
  PageHeader,
  SearchInput,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableEmptyRow,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  Tooltip,
} from '@/components/ui';
import { CustomerDetail } from '@/features/customers/CustomerDetail';
import { CustomerWizard } from '@/features/customers/CustomerWizard';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useToast } from '@/contexts/ToastContext';
import { useI18n, useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatNumber, fromMinorUnits } from '@/lib/format';
import { customerService, safeCall, type CustomerInput } from '@/services';
import { useDataVersion } from '@/services/dataVersion';
import { availableCreditH, creditUtilisation } from '@/types/sales';
import type { Customer, StatementEntry } from '@/types/sales';

type FilterValue = 'all' | 'owing' | 'settled' | 'overLimit';

export default function CustomersPage() {
  const { can, activeBranch } = useSession();
  const { t } = useTranslation();
  const { language } = useI18n();
  const actorName = useActorName();
  const toast = useToast();

  const wizard = useDisclosure();
  const detail = useDisclosure();

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [summary, setSummary] = useState({
    outstandingH: 0,
    withBalance: 0,
    overLimit: 0,
    collectedH: 0,
  });
  const [loading, setLoading] = useState(true);

  /* Reloads when a save elsewhere changes what this page shows.
     Search, filters and paging are separate state, so the user keeps
     their place. */
  const dataVersion = useDataVersion('customers');
  const [error, setError] = useState<string | null>(null);

  /* `?q=` lets the global search land here already filtered. */
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [filter, setFilter] = useState<FilterValue>('all');
  const debouncedSearch = useDebouncedValue(search, 300);

  const [selected, setSelected] = useState<Customer | null>(null);
  const [statement, setStatement] = useState<StatementEntry[]>([]);
  const [statementLoading, setStatementLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const [listResult, summaryResult] = await Promise.all([
      safeCall(() => customerService.list()),
      safeCall(() => customerService.receivablesSummary()),
    ]);

    if (listResult.ok) {
      setCustomers(listResult.data);
    } else {
      setError(listResult.error.message);
    }

    if (summaryResult.ok) setSummary(summaryResult.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const nameOf = (customer: Customer) =>
    language === 'ar' ? customer.nameAr : customer.nameEn;

  const visible = useMemo(() => {
    const needle = debouncedSearch.trim().toLocaleLowerCase();

    return customers.filter((customer) => {
      if (needle) {
        const haystack = `${customer.nameAr} ${customer.nameEn} ${customer.phone} ${customer.email}`;
        if (!haystack.toLocaleLowerCase().includes(needle)) return false;
      }

      if (filter === 'owing') return customer.balanceH > 0;
      if (filter === 'settled') return customer.balanceH === 0;
      if (filter === 'overLimit') return customer.balanceH > customer.creditLimitH;
      return true;
    });
  }, [customers, debouncedSearch, filter]);

  const counts = useMemo(
    () => ({
      all: customers.length,
      owing: customers.filter((customer) => customer.balanceH > 0).length,
      settled: customers.filter((customer) => customer.balanceH === 0).length,
      overLimit: customers.filter((customer) => customer.balanceH > customer.creditLimitH).length,
    }),
    [customers],
  );

  async function openCustomer(customer: Customer) {
    setSelected(customer);
    detail.open();
    setStatementLoading(true);

    const result = await safeCall(() => customerService.statement(customer.id));
    setStatement(result.ok ? result.data : []);
    setStatementLoading(false);
  }

  async function handleCreate(input: CustomerInput): Promise<boolean> {
    try {
      await customerService.create(input);
      toast.success(t('customers.toast.created'));
      await load();
      return true;
    } catch (caught) {
      const failure = caught as { fieldErrors?: Record<string, string[]>; message?: string };
      if (failure.fieldErrors) throw caught;
      toast.error(t('customers.toast.failed'), failure.message);
      return false;
    }
  }

  /* R-10: authorised refund of credit the customer holds — its own receipt, explicit tender, once through the drawer. */
  async function handleRefund(input: { amountH: number; method: 'cash' | 'card'; note: string; cashTo?: 'drawer' | 'cash_box' }): Promise<boolean> {
    if (!selected) return false;
    const result = await safeCall(() => customerService.refundCredit({ ...input, customerId: selected.id, receivedBy: actorName, branchId: activeBranch?.id ?? null }));
    if (!result.ok) { toast.error(t('customers.toast.failed'), result.error.message); return false; }
    toast.success(t('customers.refund.done', { receipt: result.data.receiptNumber }));
    await load();
    const [refreshed, statementResult] = await Promise.all([safeCall(() => customerService.get(selected.id)), safeCall(() => customerService.statement(selected.id))]);
    if (refreshed.ok) setSelected(refreshed.data);
    if (statementResult.ok) setStatement(statementResult.data);
    return true;
  }

  async function handlePayment(input: {
    amountH: number;
    method: 'cash' | 'card';
    note: string;
    cashTo?: 'drawer' | 'cash_box';
  }): Promise<boolean> {
    if (!selected) return false;

    const result = await safeCall(() =>
      customerService.recordPayment({
        ...input,
        customerId: selected.id,
        receivedBy: actorName,
        branchId: activeBranch?.id ?? null,
      }),
    );

    if (!result.ok) {
      toast.error(t('customers.toast.failed'), result.error.message);
      return false;
    }

    toast.success(t('customers.toast.paymentRecorded', { receipt: result.data.receiptNumber }));
    await load();

    const [refreshed, statementResult] = await Promise.all([
      safeCall(() => customerService.get(selected.id)),
      safeCall(() => customerService.statement(selected.id)),
    ]);

    if (refreshed.ok) setSelected(refreshed.data);
    if (statementResult.ok) setStatement(statementResult.data);

    return true;
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('customers.title')}
        description={t('customers.description')}
        actions={
          <div className="flex flex-wrap gap-2">
            {can('settings.edit') && <LoyaltySettings />}
            <Button leadingIcon={<UserPlus />} onClick={wizard.open}>
              {t('customers.addCustomer')}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        <KpiCard
          label={
            <span className="flex items-center gap-1.5">
              {t('customers.summary.outstanding')}
              <InfoHint content={t('customers.summary.outstandingHelp')} />
            </span>
          }
          value={<CurrencyDisplay amount={summary.outstandingH} />}
          icon={<Wallet />}
        />
        <KpiCard
          label={t('customers.summary.withBalance')}
          value={<span className="numeric">{formatNumber(summary.withBalance, { language })}</span>}
          icon={<Users />}
        />
        <KpiCard
          label={
            <span className="flex items-center gap-1.5">
              {t('customers.summary.overLimit')}
              <InfoHint content={t('customers.summary.overLimitHelp')} />
            </span>
          }
          value={<span className="numeric">{formatNumber(summary.overLimit, { language })}</span>}
          icon={<AlertTriangle />}
        />
        <KpiCard
          label={
            <span className="flex items-center gap-1.5">
              {t('customers.summary.collected')}
              <InfoHint content={t('customers.summary.collectedHelp')} />
            </span>
          }
          value={<CurrencyDisplay amount={summary.collectedH} />}
          icon={<HandCoins />}
        />
      </div>

      {summary.overLimit > 0 && (
        <Alert tone="warning" title={t('customers.filters.overLimit')}>
          {t('dashboard.insight.overLimitCount', { count: summary.overLimit })}{' '}
          {t('customers.summary.overLimitHelp')}
        </Alert>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          variant="pill"
          value={filter}
          onChange={(value) => setFilter(value as FilterValue)}
          aria-label={t('customers.title')}
          items={[
            { value: 'all', label: t('customers.filters.all'), count: counts.all },
            { value: 'owing', label: t('customers.filters.owing'), count: counts.owing },
            { value: 'settled', label: t('customers.filters.settled'), count: counts.settled },
            {
              value: 'overLimit',
              label: t('customers.filters.overLimit'),
              count: counts.overLimit,
            },
          ]}
        />

        <SearchInput
          className="sm:max-w-xs"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch('')}
        />
      </div>

      {loading ? (
        <div className="overflow-hidden rounded-lg border border-ink-200 bg-surface">
          <SkeletonTable rows={5} columns={5} />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-ink-200 bg-surface">
          <ErrorState description={error} onRetry={() => void load()} />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-ink-200 bg-surface">
          {/* Phones: a card per customer — name, phone, balance and how much
              of the credit limit is used — instead of a sideways table. */}
          <ul className="divide-y divide-ink-200 sm:hidden" aria-label={t('customers.title')}>
            {visible.length === 0 ? (
              <li className="px-4 py-10">
                <EmptyState
                  icon={<Users />}
                  title={t('customers.empty.title')}
                  description={t('customers.empty.description')}
                  action={<Button onClick={wizard.open}>{t('customers.addCustomer')}</Button>}
                />
              </li>
            ) : (
              visible.map((customer) => {
                const ratio = creditUtilisation(customer);
                const overLimit = customer.balanceH > customer.creditLimitH;
                const cashOnly = customer.creditLimitH === 0;
                return (
                  <li key={customer.id}>
                    <button
                      type="button"
                      onClick={() => void openCustomer(customer)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-start transition-colors active:bg-ink-50"
                    >
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="block truncate text-md font-semibold text-ink-900">{nameOf(customer)}</span>
                        <span className="block truncate text-sm text-ink-500" dir="ltr">
                          <span className="numeric">{customer.phone || '—'}</span>
                        </span>
                        {!cashOnly && (
                          <span className="flex items-center gap-2 pt-1">
                            <span className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-100">
                              <span
                                className={cn(
                                  'block h-full rounded-full',
                                  overLimit ? 'bg-danger-500' : ratio >= 0.9 ? 'bg-warning-500' : 'bg-brand-500',
                                )}
                                style={{ width: `${Math.min(100, ratio * 100)}%` }}
                              />
                            </span>
                            <span className="numeric text-xs text-ink-500">{Math.round(ratio * 100)}%</span>
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 space-y-0.5 text-end">
                        <CurrencyDisplay
                          amount={customer.balanceH}
                          className={cn('block text-md font-semibold', overLimit ? 'text-danger-600' : 'text-ink-900')}
                        />
                        <span className="block text-2xs text-ink-500">
                          {cashOnly ? (
                            <Badge tone="neutral">{t('pos.payment.cash')}</Badge>
                          ) : (
                            <>
                              {t('customers.columns.creditLimit')} <CurrencyDisplay amount={customer.creditLimitH} />
                            </>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <Table className="max-sm:hidden">
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('customers.columns.customer')}</TableHeaderCell>
                <TableHeaderCell>{t('customers.columns.phone')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('customers.columns.balance')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('customers.columns.creditLimit')}</TableHeaderCell>
                <TableHeaderCell>{t('customers.credit.utilisation')}</TableHeaderCell>
              </TableRow>
            </TableHead>

            <TableBody>
              {visible.length === 0 ? (
                <TableEmptyRow colSpan={5}>
                  <EmptyState
                    icon={<Users />}
                    title={t('customers.empty.title')}
                    description={t('customers.empty.description')}
                    action={<Button onClick={wizard.open}>{t('customers.addCustomer')}</Button>}
                  />
                </TableEmptyRow>
              ) : (
                visible.map((customer) => {
                  const ratio = creditUtilisation(customer);
                  const overLimit = customer.balanceH > customer.creditLimitH;
                  const cashOnly = customer.creditLimitH === 0;

                  return (
                    <TableRow
                      key={customer.id}
                      interactive
                      onClick={() => void openCustomer(customer)}
                    >
                      <TableCell className="font-medium text-ink-900">
                        {nameOf(customer)}
                      </TableCell>

                      <TableCell className="text-ink-600" dir="ltr">
                        {customer.phone || '—'}
                      </TableCell>

                      <TableCell numeric>
                        <CurrencyDisplay
                          amount={customer.balanceH}
                          className={cn(
                            'font-medium',
                            overLimit ? 'text-danger-600' : 'text-ink-900',
                          )}
                        />
                      </TableCell>

                      <TableCell numeric className="text-ink-500">
                        {cashOnly ? (
                          <Badge tone="neutral">{t('pos.payment.cash')}</Badge>
                        ) : (
                          <CurrencyDisplay amount={customer.creditLimitH} />
                        )}
                      </TableCell>

                      <TableCell>
                        {cashOnly ? (
                          <span className="text-sm text-ink-400">—</span>
                        ) : (
                          <Tooltip
                            content={
                              overLimit
                                ? t('customers.credit.overLimit', {
                                    amount: fromMinorUnits(
                                      customer.balanceH - customer.creditLimitH,
                                    ),
                                  })
                                : t('customers.credit.available', {
                                    amount: fromMinorUnits(availableCreditH(customer)),
                                  })
                            }
                          >
                            <span className="flex w-28 items-center gap-2">
                              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-100">
                                <span
                                  className={cn(
                                    'block h-full rounded-full',
                                    overLimit
                                      ? 'bg-danger-500'
                                      : ratio >= 0.9
                                        ? 'bg-warning-500'
                                        : 'bg-brand-500',
                                  )}
                                  style={{ width: `${Math.min(100, ratio * 100)}%` }}
                                />
                              </span>
                              <span className="numeric text-xs text-ink-500">
                                {Math.round(ratio * 100)}%
                              </span>
                            </span>
                          </Tooltip>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <CustomerWizard open={wizard.isOpen} onClose={wizard.close} onSubmit={handleCreate} />

      <CustomerDetail
        customer={selected}
        open={detail.isOpen}
        onClose={detail.close}
        statement={statement}
        loading={statementLoading}
        onRecordPayment={handlePayment}
          onRefundCredit={can('customers.credit') ? handleRefund : undefined}
      />
    </div>
  );
}
