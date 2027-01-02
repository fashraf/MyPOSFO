import { FormField, Select } from '@/components/ui';
import { useBranchSession } from '@/features/restaurant/shared';
import { useTranslation } from '@/i18n';

export type CashTo = 'drawer' | 'cash_box';

/**
 * R-06: where cash collected from a customer goes. With a day open in this branch the default is its drawer (the
 * drawer's expected cash rises by exactly this amount, once); "Cash box" keeps it apart (safe / back office), shown
 * separately on the receipt and the ledger line. Without an open day, cash can only go to the cash box.
 */
export function CashDestination({ value, onChange }: { value: CashTo; onChange: (next: CashTo) => void }) {
  const { t } = useTranslation();
  const { open } = useBranchSession();
  return (
    <FormField label={t('customers.payment.cashTo.label')} help={open ? t('customers.payment.cashTo.help') : t('customers.payment.cashTo.noDay')}>
      <Select
        value={open ? value : 'cash_box'}
        onChange={(next) => onChange(next as CashTo)}
        data-testid="collect-cash-to"
        options={[
          ...(open ? [{ value: 'drawer', label: t('customers.payment.cashTo.drawer', { day: String(open.number) }) }] : []),
          { value: 'cash_box', label: t('customers.payment.cashTo.box') },
        ]}
      />
    </FormField>
  );
}
