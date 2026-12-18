import { DATA_SOURCE } from '@/config/env';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Alert, Button } from '@/components/ui';
import { AuthLayout } from '../components/AuthLayout';
import { OtpInput } from '../components/OtpInput';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from '@/i18n';

/**
 * One OTP screen serves both flows.
 *
 * `purpose` on the pending verification decides what happens on success:
 * a login establishes a session, a registration hands the person to a first
 * sign-in. The screen itself is identical, so it is one component.
 */
export default function OtpPage({ purpose }: { purpose: 'login' | 'register' }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pending, verifyOtp, resendOtp } = useAuth();

  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);

  /* "Resend code" waits 30 seconds after each code (the server refuses sooner, so a double tap or a script cannot
     fill the inbox). The count starts from when the code was asked for, so a refresh does not reset it. */
  const waitFor = (p: typeof pending) => (p ? Math.max(0, Math.ceil(((p.issuedAt ?? Date.now()) + (p.resendAfterSeconds ?? 30) * 1000 - Date.now()) / 1000)) : 0);
  const [left, setLeft] = useState(() => waitFor(pending));
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  useEffect(() => {
    setLeft(waitFor(pending));
    const timer = window.setInterval(() => setLeft(waitFor(pending)), 500);
    return () => window.clearInterval(timer);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Landing here without a pending verification means a refresh or a deep
     link. Send them back to the start rather than showing an empty screen. */
  useEffect(() => {
    if (!pending && !verified) {
      navigate(purpose === 'login' ? '/login' : '/register', { replace: true });
    }
  }, [pending, verified, purpose, navigate]);

  async function verify(value: string) {
    if (value.length < 4 || verifying) return;

    setVerifying(true);
    setError(null);

    try {
      const session = await verifyOtp(value);
      setVerified(true);

      /* On the server a verified sign-up is already signed in to its new business: straight in, where the
         welcome tour takes over. */
      if (purpose === 'login' || DATA_SOURCE !== 'mock') {
        /* Land wherever the role belongs — a cashier goes to the till. */
        window.setTimeout(() => navigate(session.landingPath, { replace: true }), 600);
        return;
      }

      window.setTimeout(
        () =>
          navigate('/register/success', {
            replace: true,
            state: { name: session.displayName },
          }),
        700,
      );
    } catch (caught) {
      setError((caught as { message?: string }).message ?? t('auth.otp.invalid'));
      setCode('');
      setVerified(false);
    } finally {
      setVerifying(false);
    }
  }

  async function resend() {
    if (left > 0 || resending) return;
    setResending(true);
    try {
      await resendOtp();
      setCode('');
      setError(null);
      setResent(true);
    } catch (caught) {
      /* The server's own wait (another tab, another device): show its message; the countdown carries on. */
      const e = caught as { message?: string; details?: { retryAfterSeconds?: number } };
      setError(e.message ?? t('auth.otp.invalid'));
    } finally {
      setResending(false);
    }
  }

  return (
    <AuthLayout
      title={t('auth.otp.title')}
      subtitle={
        <>
          {t('auth.otp.subtitle')}{' '}
          <span dir="ltr" className="font-medium text-ink-700">
            {pending?.maskedDestination ?? '—'}
          </span>
        </>
      }
      footer={
        <button
          type="button"
          onClick={() => navigate(purpose === 'login' ? '/login' : '/register')}
          className="font-medium text-brand-600 hover:text-brand-700"
        >
          {t('auth.otp.changeIdentifier')}
        </button>
      }
    >
      <div className="space-y-5">
        {/* What happened to the email: sent, or why it could not be sent (so nobody waits for a code that is not coming). */}
        {!verified && pending?.delivery?.status === 'failed' && (
          <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-sm text-danger-800" data-testid="otp-delivery-failed">
            {t('auth.otp.emailFailed')} <span className="block text-xs opacity-80">{pending.delivery.error}</span>
          </p>
        )}
        {!verified && pending?.delivery?.status === 'sent' && (
          <p className="rounded-md border border-success-200 bg-success-50 px-3 py-2 text-sm text-success-800" data-testid="otp-delivery-sent">{t('auth.otp.emailSent')}</p>
        )}
        {verified ? (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <span
              aria-hidden
              className="flex h-12 w-12 items-center justify-center rounded-full bg-success-50 text-success-500"
            >
              <CheckCircle2 className="h-6 w-6" />
            </span>
            <p className="text-md font-semibold text-ink-900">{t('auth.otp.verified')}</p>
          </div>
        ) : (
          <>
            <OtpInput
              value={code}
              onChange={(value) => {
                setCode(value);
                setError(null);
              }}
              onComplete={verify}
              disabled={verifying}
              invalid={Boolean(error)}
              autoFocus
              aria-label={t('auth.otp.title')}
            />

            {error && (
              <Alert tone="danger" compact>
                {error}
              </Alert>
            )}

            <Button
              size="lg"
              fullWidth
              loading={verifying}
              disabled={code.length < 4}
              onClick={() => verify(code)}
            >
              {verifying ? t(purpose === 'register' ? 'auth.otp.settingUp' : 'auth.otp.verifying') : t('auth.otp.verify')}
            </Button>

            <div className="flex flex-wrap items-center justify-center gap-1.5 text-sm text-ink-500" data-testid="otp-resend-row">
              {t('auth.otp.notReceived')}
              {left > 0 ? (
                <span className="numeric font-medium text-ink-400" data-testid="otp-resend-wait" data-left={left} aria-live="polite">
                  {t('auth.otp.resendIn', { time: `0:${String(left).padStart(2, '0')}` })}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void resend()}
                  disabled={resending}
                  data-testid="otp-resend"
                  className="font-medium text-brand-600 hover:text-brand-700 disabled:opacity-50"
                >
                  {t('auth.otp.resend')}
                </button>
              )}
            </div>
            {resent && left > 0 && <p className="text-center text-xs text-success-700" data-testid="otp-resent">{t('auth.otp.resent')}</p>}

            {/* Only the offline demo uses 1234 (APP-MAJ-04: the hint showed while real emailed codes were required). */}
            {DATA_SOURCE === 'mock' && (
              <Alert tone="tip" compact>
                {t('auth.otp.devHint')}
              </Alert>
            )}
          </>
        )}
      </div>
    </AuthLayout>
  );
}
