import { useState } from 'react';
import { friendlyError } from '@/lib/friendlyError';
import { Link, useNavigate } from 'react-router-dom';
import { AtSign } from 'lucide-react';
import { Alert, Button, FormField, Input } from '@/components/ui';
import { AuthLayout } from '@/features/auth/components/AuthLayout';
import { OtpInput } from '@/features/auth/components/OtpInput';
import { PasswordInput, isPasswordValid } from '@/features/auth/components/PasswordInput';
import { useTranslation } from '@/i18n';
import { USE_MOCKS, SERVER_CORE } from '@/config/env';
import { api } from '@/services/apiClient';

/**
 * Forgot password: 1) email or mobile → a code is emailed to the person's own address; 2) the code + a new password.
 * The first step answers the same way whether or not the account exists.
 */
export default function ForgotPassword() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hasServer = !USE_MOCKS || SERVER_CORE;
  const [step, setStep] = useState<'ask' | 'reset' | 'done'>('ask');
  const [identifier, setIdentifier] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<{ status: string; error?: string | null } | null>(null);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ challengeId: string; delivery?: { status: string; error?: string | null } }>('/api/auth/forgot-password', { identifier: identifier.trim() }, { anonymous: true });
      setChallengeId(r.challengeId);
      setDelivery(r.delivery ?? null);
      setStep('reset');
    } catch (e) {
      setError(friendlyError(e, t('auth.genericError')));
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!isPasswordValid(password)) {
      setError(t('forgot.weak'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/reset-password', { challengeId, code, newPassword: password }, { anonymous: true });
      setStep('done');
    } catch (e) {
      setError(friendlyError(e, t('auth.genericError')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title={t('forgot.title')}
      subtitle={step === 'ask' ? t('forgot.subtitle') : step === 'reset' ? t('forgot.codeSent') : t('forgot.doneTitle')}
      footer={<Link to="/login" className="font-medium text-ink-900 underline-offset-4 hover:underline">{t('forgot.back')}</Link>}
    >
      {!hasServer ? (
        <Alert tone="info">{t('forgot.demo')}</Alert>
      ) : step === 'ask' ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <FormField label={t('auth.identifier')} required error={error ?? undefined}>
            <Input dir="ltr" inputSize="lg" autoComplete="username" value={identifier} autoFocus
                   onChange={(e) => setIdentifier(e.target.value)} placeholder="name@company.sa" leadingAddon={<AtSign aria-hidden />} />
          </FormField>
          <Button type="submit" size="lg" fullWidth loading={busy} disabled={!identifier.trim()}>{t('forgot.send')}</Button>
        </form>
      ) : step === 'reset' ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void reset(); }}>
          {delivery?.status === 'failed' && (
            <Alert tone="danger" data-testid="forgot-delivery-failed">{t('auth.otp.emailFailed')}</Alert>
          )}
          <FormField label={t('forgot.code')} required>
            <OtpInput value={code} onChange={setCode} autoFocus aria-label={t('forgot.code')} />
          </FormField>
          <FormField label={t('forgot.newPassword')} required error={error ?? undefined}>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} showRules />
          </FormField>
          <Button type="submit" size="lg" fullWidth loading={busy} disabled={code.length < 4 || !password}>{t('forgot.save')}</Button>
          <button type="button" className="w-full text-center text-sm text-ink-500 hover:underline" onClick={() => void ask()}>{t('forgot.resend')}</button>
        </form>
      ) : (
        <div className="space-y-4 text-center">
          <Alert tone="success">{t('forgot.done')}</Alert>
          <Button size="lg" fullWidth onClick={() => navigate('/login')}>{t('forgot.signIn')}</Button>
        </div>
      )}
    </AuthLayout>
  );
}
