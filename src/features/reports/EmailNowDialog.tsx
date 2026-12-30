import { useEffect, useMemo, useState } from 'react';
import { Mail } from 'lucide-react';
import { Alert, Button, FormField, Modal, Select, Textarea } from '@/components/ui';
import { useTranslation } from '@/i18n';
import { useToast } from '@/contexts/ToastContext';
import { reportService, type EmailQuota, type ReportFormat, type RunRequest } from '@/services/reportService';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Send the report on screen by email now: same period and filters, PDF or Excel attached. */
export function EmailNowDialog({ open, onClose, request, title }: { open: boolean; onClose: () => void; request: () => RunRequest; title: string }) {
  const { t } = useTranslation();
  const { success } = useToast();
  const [recipients, setRecipients] = useState('');
  const [format, setFormat] = useState<ReportFormat>('pdf');
  const [quota, setQuota] = useState<EmailQuota | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    reportService.emailQuota().then(setQuota).catch(() => setQuota(null));
  }, [open]);

  const list = useMemo(() => recipients.split(/[\s,;]+/).map((r) => r.trim().toLowerCase()).filter(Boolean), [recipients]);
  const invalid = list.find((r) => !EMAIL.test(r));
  const over = quota ? list.length > quota.left : false;

  const send = async () => {
    if (list.length === 0) return setError(t('rpt.sch.needRecipients'));
    if (invalid) return setError(t('rpt.sch.badEmail', { email: invalid }));
    if (quota && quota.left === 0) return setError(t('rpt.mail.noneLeft', { limit: quota.limit }));
    if (over && quota) return setError(t('rpt.mail.tooMany', { left: quota.left, limit: quota.limit }));
    setSending(true);
    setError(null);
    try {
      const r = await reportService.emailNow({ ...request(), format, recipients: list });
      if (r.status === 'sent') {
        success(t('rpt.mail.sent', { n: r.sent }), t('rpt.mail.leftToday', { left: r.left, limit: r.limit }));
        setRecipients('');
        onClose();
      } else {
        setError(t('rpt.mail.partial', { sent: r.sent, total: r.total }) + ' ' + r.detail);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={t('rpt.mail.title')}
      description={title}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button onClick={send} loading={sending} leadingIcon={<Mail className="h-4 w-4" />} disabled={quota?.left === 0} data-testid="email-send">{t('rpt.mail.send')}</Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="email-dialog">
        {error && <Alert tone="danger">{error}</Alert>}
        <p className="text-sm text-ink-600">{t('rpt.mail.about')}</p>
        <FormField label={t('rpt.sch.recipients')} hint={t('rpt.sch.recipientsHint')} error={invalid ? t('rpt.sch.badEmail', { email: invalid }) : undefined}>
          <Textarea rows={3} value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@business.sa" dir="ltr" data-testid="email-recipients" />
        </FormField>
        <FormField label={t('rpt.sch.format')}>
          <Select value={format} onChange={(v) => setFormat(v as ReportFormat)} options={[{ value: 'pdf', label: 'PDF' }, { value: 'xlsx', label: 'Excel (.xlsx)' }, { value: 'csv', label: 'CSV' }]} />
        </FormField>
        {quota && (
          <div className={`rounded-md px-3 py-2 text-sm ${quota.left === 0 || over ? 'bg-danger-50 text-danger-700' : 'bg-ink-50 text-ink-600'}`} data-testid="email-quota">
            {t('rpt.mail.leftToday', { left: quota.left, limit: quota.limit })}
            <span className="block text-xs text-ink-500" dir="ltr">{t('rpt.mail.from')}: {quota.from}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
