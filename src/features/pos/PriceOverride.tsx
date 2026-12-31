import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button, CurrencyDisplay, FormField, Input, Modal, Textarea } from '@/components/ui';
import { useTranslation } from '@/i18n';
import type { SaleLine } from '@/types/sales';

/**
 * POS-01: change one line's price before payment. Only with "Override price"; a reason is required; the catalog price
 * is kept on the line (and printed in the audit trail) and the server refuses the sale if the person lacks the right.
 * This changes the price, not the tender: "cash received" stays a payment, and discounts stay rules.
 */
export function PriceOverrideButton({ line, onSave }: { line: SaleLine; onSave: (unitPriceH: number | null, reason: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const original = line.priceOverride?.originalH ?? line.unitPriceH;
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  function start() {
    setValue((line.unitPriceH / 100).toFixed(2));
    setReason(line.priceOverride?.reason ?? '');
    setError(null);
    setOpen(true);
  }
  function save() {
    const sar = Number(value.replace(',', '.'));
    if (!Number.isFinite(sar) || sar < 0) { setError(t('pos.priceOverride.badPrice')); return; }
    const h = Math.round(sar * 100);
    if (h !== original && !reason.trim()) { setError(t('pos.priceOverride.needReason')); return; }
    onSave(h === original ? null : h, reason);
    setOpen(false);
  }
  return (
    <>
      <button type="button" onClick={start} aria-label={t('pos.priceOverride.title')} data-testid={`price-override-${line.itemId}`}
        className="ms-1 inline-flex h-5 w-5 items-center justify-center rounded text-ink-400 hover:bg-ink-100 hover:text-ink-900">
        <Pencil aria-hidden className="h-3 w-3" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} size="sm" title={t('pos.priceOverride.title')} description={t('pos.priceOverride.hint')}
        footer={<>
          {line.priceOverride && <Button variant="outline" onClick={() => { onSave(null, ''); setOpen(false); }}>{t('pos.priceOverride.reset')}</Button>}
          <Button variant="outline" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
          <Button onClick={save} data-testid="price-override-save">{t('common.save')}</Button>
        </>}>
        <div className="space-y-3">
          <p className="text-sm text-ink-600">{t('pos.priceOverride.catalog')} <CurrencyDisplay amount={original} className="font-semibold text-ink-900" /></p>
          <FormField label={t('pos.priceOverride.newPrice')}>
            <Input inputMode="decimal" dir="ltr" value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} data-testid="price-override-value" />
          </FormField>
          <FormField label={t('pos.priceOverride.reason')}>
            <Textarea rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} data-testid="price-override-reason" />
          </FormField>
          {error && <p className="text-xs text-danger-600">{error}</p>}
        </div>
      </Modal>
    </>
  );
}
