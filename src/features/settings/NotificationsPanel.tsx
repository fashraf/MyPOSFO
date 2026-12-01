import { useCallback, useEffect, useState } from 'react';
import { usePaged } from '@/hooks/usePaged';
import { Lock, Mail, MessageSquare, RefreshCw, Save } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, FormField, Textarea } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { USE_MOCKS, SERVER_CORE } from '@/config/env';
import { api } from '@/services/apiClient';
import { formatDate } from '@/lib/format';

interface NotificationSettings {
  otpEmail: boolean;
  otpSms: boolean;
  forgotPasswordEmail: boolean;
  newOrderEmail: boolean;
  newOrderReceipt: boolean;
  newOrderSms: boolean;
  orderEditedEmail: boolean;
  orderCancelledEmail: boolean;
  orderDeliveredEmail: boolean;
  refundEmail: boolean;
  orderEventsSms: boolean;
  alertEmails: string;
  alertMobiles: string;
}

interface LogRow {
  id: number;
  channel: 'email' | 'sms';
  event: string;
  recipient: string;
  status: 'sent' | 'failed' | 'skipped';
  error: string | null;
  reference: string | null;
  at: string | null;
}

/**
 * Settings → Notifications: the business only chooses WHAT it receives and WHO gets order alerts. The email and SMS
 * accounts are set up for each business in Ayn. The sign-in code is always sent and cannot be switched off.
 */
export function NotificationsPanel() {
  const { t, language } = useTranslation();
  const tk = (k: string, v?: Record<string, string | number>) => t(`notifySettings.${k}` as TranslationKey, v);
  const toast = useToast();
  const hasServer = !USE_MOCKS || SERVER_CORE;
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [ready, setReady] = useState({ email: false, sms: false });
  const [log, setLog] = useState<LogRow[]>([]);
  const logPage = usePaged(log);
  const [filter, setFilter] = useState<'' | 'failed'>('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!hasServer) return;
    try {
      const r = await api.get<{ settings: NotificationSettings; emailConfigured: boolean; smsConfigured: boolean }>('/api/notifications/settings');
      setS(r.settings);
      setReady({ email: r.emailConfigured, sms: r.smsConfigured });
      setLog(await api.get<LogRow[]>('/api/notifications/log', { query: filter ? { status: filter } : {} }));
    } catch (e) {
      toast.error(tk('loadFailed'), (e as Error).message);
    }
  }, [hasServer, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
  }, [load]);

  if (!hasServer) return <Alert tone="info">{tk('needsServer')}</Alert>;
  if (!s) return null;

  const set = <K extends keyof NotificationSettings>(k: K, v: NotificationSettings[K]) => setS((c) => (c ? { ...c, [k]: v } : c));
  const anyOrderEmail = s.newOrderEmail || s.orderEditedEmail || s.orderCancelledEmail || s.orderDeliveredEmail || s.refundEmail;
  const anyOrderSms = s.newOrderSms || s.orderEventsSms;

  async function save() {
    setSaving(true);
    try {
      await api.put('/api/notifications/settings', { ...s, otpEmail: true });
      toast.success(tk('saved'));
    } catch (e) {
      toast.error(tk('saveFailed'), (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const tone = (st: LogRow['status']) => (st === 'sent' ? 'success' : st === 'failed' ? 'danger' : 'neutral');
  const Status = ({ on }: { on: boolean }) => <Badge tone={on ? 'success' : 'warning'}>{on ? tk('accountReady') : tk('accountMissing')}</Badge>;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardBody className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <Mail className="h-4 w-4" /> {tk('email')} <span className="flex-1" /> <Status on={ready.email} />
            </h2>
            <div className="flex items-start gap-2 rounded-md bg-ink-50 px-3 py-2 text-sm">
              <Lock className="mt-0.5 h-4 w-4 text-ink-400" />
              <span><b>{tk('otp')}</b> — {tk('otpAlways')}</span>
            </div>
            <Checkbox checked={s.forgotPasswordEmail} onChange={(e) => set('forgotPasswordEmail', e.target.checked)} label={tk('forgot')} />
            <Checkbox checked={s.newOrderEmail} onChange={(e) => set('newOrderEmail', e.target.checked)} label={tk('newOrder')} />
            {s.newOrderEmail && (
              <div className="ps-6">
                <Checkbox checked={s.newOrderReceipt} onChange={(e) => set('newOrderReceipt', e.target.checked)} label={tk('withReceipt')} description={tk('withReceiptHint')} />
              </div>
            )}
            <Checkbox checked={s.orderEditedEmail} onChange={(e) => set('orderEditedEmail', e.target.checked)} label={tk('edited')} />
            <Checkbox checked={s.orderCancelledEmail} onChange={(e) => set('orderCancelledEmail', e.target.checked)} label={tk('cancelled')} />
            <Checkbox checked={s.orderDeliveredEmail} onChange={(e) => set('orderDeliveredEmail', e.target.checked)} label={tk('delivered')} />
            <Checkbox checked={s.refundEmail} onChange={(e) => set('refundEmail', e.target.checked)} label={tk('refund')} />
            {anyOrderEmail && (
              <FormField label={tk('alertEmails')} hint={tk('listHint')}>
                <Textarea rows={2} dir="ltr" value={s.alertEmails} onChange={(e) => set('alertEmails', e.target.value)} placeholder="owner@restaurant.sa" />
              </FormField>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardBody className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <MessageSquare className="h-4 w-4" /> {tk('sms')} <span className="flex-1" /> <Status on={ready.sms} />
            </h2>
            <Checkbox checked={s.otpSms} onChange={(e) => set('otpSms', e.target.checked)} label={tk('otpSms')} />
            <Checkbox checked={s.newOrderSms} onChange={(e) => set('newOrderSms', e.target.checked)} label={tk('newOrder')} />
            <Checkbox checked={s.orderEventsSms} onChange={(e) => set('orderEventsSms', e.target.checked)} label={tk('orderEventsSms')} />
            {anyOrderSms && (
              <FormField label={tk('alertMobiles')} hint={tk('listHint')}>
                <Textarea rows={2} dir="ltr" value={s.alertMobiles} onChange={(e) => set('alertMobiles', e.target.value)} placeholder="05xxxxxxxx" />
              </FormField>
            )}
            {(!ready.email || !ready.sms) && <Alert tone="info" compact>{tk('setUpInAyn')}</Alert>}
          </CardBody>
        </Card>
      </div>

      <div className="flex justify-end">
        <Button leadingIcon={<Save />} loading={saving} onClick={() => void save()}>{t('common.saveChanges')}</Button>
      </div>

      <Card>
        <CardBody className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-900">{tk('log')}</h2>
            <span className="text-xs text-ink-400">{tk('logHint')}</span>
            <span className="flex-1" />
            <Button size="sm" variant={filter === '' ? 'primary' : 'outline'} onClick={() => setFilter('')}>{tk('all')}</Button>
            <Button size="sm" variant={filter === 'failed' ? 'primary' : 'outline'} onClick={() => setFilter('failed')}>{tk('failedOnly')}</Button>
            <Button size="sm" variant="outline" leadingIcon={<RefreshCw />} onClick={() => void load()}>{t('common.refresh')}</Button>
          </div>
          {log.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-400">{tk('logEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-ink-400">
                  <tr>
                    <th className="px-2 py-1.5 text-start">{tk('when')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('what')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('to')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('result')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('why')}</th>
                  </tr>
                </thead>
                <tbody>
                  {logPage.rows.map((r) => (
                    <tr key={r.id} className="border-t border-ink-100 align-top">
                      <td className="whitespace-nowrap px-2 py-1.5 text-ink-500">{r.at ? formatDate(r.at, { language, withTime: true }) : '—'}</td>
                      <td className="px-2 py-1.5">{r.channel === 'email' ? '✉' : '💬'} {tk(`event_${r.event}`)}{r.reference ? <span className="text-ink-400"> · {r.reference}</span> : null}</td>
                      <td className="px-2 py-1.5 font-mono" dir="ltr">{r.recipient}</td>
                      <td className="px-2 py-1.5"><Badge tone={tone(r.status)}>{tk(`status_${r.status}`)}</Badge></td>
                      <td className="max-w-[28rem] px-2 py-1.5 text-ink-600">{r.error ?? (r.status === 'sent' ? tk('delivered_ok') : '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {logPage.pager}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
