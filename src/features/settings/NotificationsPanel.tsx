import { useCallback, useEffect, useState } from 'react';
import { Mail, MessageSquare, RefreshCw, Save, Send } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, FormField, Input, Textarea } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { USE_MOCKS, SERVER_CORE } from '@/config/env';
import { api } from '@/services/apiClient';
import { formatDate } from '@/lib/format';

interface NotificationSettings {
  emailEnabled: boolean;
  smsEnabled: boolean;
  otpEmail: boolean;
  otpSms: boolean;
  forgotPasswordEmail: boolean;
  newOrderEmail: boolean;
  newOrderSms: boolean;
  newOrderEmails: string;
  newOrderMobiles: string;
  senderName: string;
  replyTo: string;
}

interface LogRow {
  id: number;
  channel: 'email' | 'sms';
  event: string;
  recipient: string;
  subject: string | null;
  status: 'sent' | 'failed' | 'skipped';
  error: string | null;
  reference: string | null;
  at: string | null;
  durationMs: number | null;
}

/** Settings → Notifications: which emails and SMS this business sends, to whom, and a log of every message. */
export function NotificationsPanel() {
  const { t, language } = useTranslation();
  const tk = (k: string, v?: Record<string, string | number>) => t(`notifySettings.${k}` as TranslationKey, v);
  const toast = useToast();
  const hasServer = !USE_MOCKS || SERVER_CORE;
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [emailReady, setEmailReady] = useState(false);
  const [log, setLog] = useState<LogRow[]>([]);
  const [filter, setFilter] = useState<'' | 'failed'>('');
  const [saving, setSaving] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    if (!hasServer) return;
    try {
      const r = await api.get<{ settings: NotificationSettings; emailConfigured: boolean }>('/api/notifications/settings');
      setS(r.settings);
      setEmailReady(r.emailConfigured);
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

  async function save() {
    setSaving(true);
    try {
      await api.put('/api/notifications/settings', s);
      toast.success(tk('saved'));
    } catch (e) {
      toast.error(tk('saveFailed'), (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    try {
      const isEmail = testTo.includes('@');
      const r = await api.post<{ channel: string; ok: boolean; status: string; error: string | null }[]>('/api/notifications/test', isEmail ? { email: testTo } : { mobile: testTo });
      const first = r[0];
      if (first?.ok) toast.success(tk('testSent', { to: testTo }));
      else toast.error(tk('testFailed'), first?.error ?? '');
      await load();
    } catch (e) {
      toast.error(tk('testFailed'), (e as Error).message);
    } finally {
      setTesting(false);
    }
  }

  const tone = (st: LogRow['status']) => (st === 'sent' ? 'success' : st === 'failed' ? 'danger' : 'neutral');

  return (
    <div className="space-y-3">
      {!emailReady && <Alert tone="warning">{tk('emailNotReady')}</Alert>}

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardBody className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900"><Mail className="h-4 w-4" /> {tk('email')}</h2>
            <Checkbox checked={s.emailEnabled} onChange={(e) => set('emailEnabled', e.target.checked)} label={tk('emailEnabled')} />
            <div className="space-y-2 ps-6">
              <Checkbox disabled={!s.emailEnabled} checked={s.otpEmail} onChange={(e) => set('otpEmail', e.target.checked)} label={tk('otp')} description={tk('otpHint')} />
              <Checkbox disabled={!s.emailEnabled} checked={s.forgotPasswordEmail} onChange={(e) => set('forgotPasswordEmail', e.target.checked)} label={tk('forgot')} />
              <Checkbox disabled={!s.emailEnabled} checked={s.newOrderEmail} onChange={(e) => set('newOrderEmail', e.target.checked)} label={tk('newOrder')} />
              {s.newOrderEmail && s.emailEnabled && (
                <FormField label={tk('newOrderEmails')} hint={tk('listHint')}>
                  <Textarea rows={2} dir="ltr" value={s.newOrderEmails} onChange={(e) => set('newOrderEmails', e.target.value)} placeholder="owner@restaurant.sa" />
                </FormField>
              )}
            </div>
            <FormField label={tk('senderName')} hint={tk('senderNameHint')} showOptional>
              <Input value={s.senderName} onChange={(e) => set('senderName', e.target.value)} />
            </FormField>
          </CardBody>
        </Card>

        <Card>
          <CardBody className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900"><MessageSquare className="h-4 w-4" /> {tk('sms')}</h2>
            <Alert tone="info" compact>{tk('smsNotReady')}</Alert>
            <Checkbox checked={s.smsEnabled} onChange={(e) => set('smsEnabled', e.target.checked)} label={tk('smsEnabled')} />
            <div className="space-y-2 ps-6">
              <Checkbox disabled={!s.smsEnabled} checked={s.otpSms} onChange={(e) => set('otpSms', e.target.checked)} label={tk('otp')} />
              <Checkbox disabled={!s.smsEnabled} checked={s.newOrderSms} onChange={(e) => set('newOrderSms', e.target.checked)} label={tk('newOrder')} />
              {s.newOrderSms && s.smsEnabled && (
                <FormField label={tk('newOrderMobiles')} hint={tk('listHint')}>
                  <Textarea rows={2} dir="ltr" value={s.newOrderMobiles} onChange={(e) => set('newOrderMobiles', e.target.value)} placeholder="05xxxxxxxx" />
                </FormField>
              )}
            </div>
            <div className="flex items-end gap-2 border-t border-ink-100 pt-3">
              <FormField label={tk('testLabel')} className="flex-1">
                <Input dir="ltr" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@restaurant.sa" />
              </FormField>
              <Button variant="outline" leadingIcon={<Send />} loading={testing} disabled={!testTo.trim()} onClick={() => void test()}>{tk('sendTest')}</Button>
            </div>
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
                <thead className="text-start text-ink-400">
                  <tr>
                    <th className="px-2 py-1.5 text-start">{tk('when')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('what')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('to')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('result')}</th>
                    <th className="px-2 py-1.5 text-start">{tk('why')}</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((r) => (
                    <tr key={r.id} className="border-t border-ink-100 align-top">
                      <td className="whitespace-nowrap px-2 py-1.5 text-ink-500">{r.at ? formatDate(r.at, { language, withTime: true }) : '—'}</td>
                      <td className="px-2 py-1.5">{r.channel === 'email' ? '✉' : '💬'} {tk(`event_${r.event}`)}{r.reference ? <span className="text-ink-400"> · {r.reference}</span> : null}</td>
                      <td className="px-2 py-1.5 font-mono" dir="ltr">{r.recipient}</td>
                      <td className="px-2 py-1.5"><Badge tone={tone(r.status)}>{tk(`status_${r.status}`)}</Badge></td>
                      <td className="max-w-[28rem] px-2 py-1.5 text-ink-600">{r.error ?? (r.status === 'sent' ? tk('delivered') : '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
