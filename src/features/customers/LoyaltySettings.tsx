import { useState } from 'react';
import { Gift } from 'lucide-react';
import { Button, FormField, Input, Modal, Switch } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation } from '@/i18n';
import { loyaltyService } from '@/services/loyaltyService';

/** K-04: turn loyalty points on and set how many points one riyal earns (earn only for now). */
export function LoyaltySettings() {
  const { t } = useTranslation();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [rate, setRate] = useState('1');
  const [busy, setBusy] = useState(false);
  function start() {
    const s = loyaltyService.settings();
    setEnabled(s.enabled); setRate(String(s.pointsPerSar)); setOpen(true);
  }
  async function save() {
    setBusy(true);
    try {
      await loyaltyService.save({ enabled, pointsPerSar: Number(rate) });
      toast.success(t('loyalty.saved'));
      setOpen(false);
    } catch {
      toast.error(t('loyalty.rateInvalid'));
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button variant="outline" leadingIcon={<Gift />} onClick={start} data-testid="loyalty-settings">{t('loyalty.settings')}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('loyalty.settings')} description={t('loyalty.settingsHint')}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>{t('common.cancel')}</Button><Button onClick={save} loading={busy} data-testid="loyalty-save">{t('common.save')}</Button></>}>
        <div className="space-y-4">
          <Switch checked={enabled} onCheckedChange={setEnabled} label={t('loyalty.enable')} data-testid="loyalty-enabled" />
          <FormField label={t('loyalty.rate')} hint={t('loyalty.rateHint', { n: Math.floor(100 * (Number(rate) || 0)) })}>
            <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ''))} data-testid="loyalty-rate" disabled={!enabled} />
          </FormField>
        </div>
      </Modal>
    </>
  );
}
