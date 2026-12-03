import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, QrCode, ShieldCheck } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { ROUTES } from '@/routes/paths';
import { useZatcaStatus, zatcaNeedsAction } from './shared';

/**
 * The dashboard's ZATCA card: "set up ZATCA" until every branch is connected, "ZATCA needs attention" when something
 * is rejected, stuck or about to miss the 24-hour rule, a quiet "connected" line when all is well — and nothing for
 * a business that said it is not registered with ZATCA.
 */
export function ZatcaPrompt() {
  const { t } = useTranslation();
  const status = useZatcaStatus();
  const need = zatcaNeedsAction(status);
  if (!status || status.optedOut) return null;

  if (!need) {
    return (
      <Link to={ROUTES.zatcaLog} className="flex items-center gap-2 rounded-xl border border-success-200 bg-success-50/60 px-3 py-2 text-xs text-success-800 hover:bg-success-50" data-testid="zatca-prompt-live">
        <ShieldCheck className="h-4 w-4" />
        <span className="font-semibold">{t('zatca2.prompt.liveTitle')}</span>
        <span className="text-success-700">{t('zatca2.prompt.liveBody', { live: status.branchesLive, reported: status.reported })}</span>
        <ArrowRight className="ms-auto h-3.5 w-3.5 rtl:rotate-180" />
      </Link>
    );
  }

  const attention = need === 'attention';
  const problems = status.rejected + status.blocked + status.unsigned;
  return (
    <Link
      to={attention ? ROUTES.zatcaLog : ROUTES.zatca}
      className={cn('flex items-center gap-3 rounded-2xl border p-4 shadow-xs transition-colors',
        attention ? 'border-danger-200 bg-danger-50/70 hover:bg-danger-50' : 'border-brand-200 bg-gradient-to-r from-brand-50 to-surface hover:from-brand-100')}
      data-testid={attention ? 'zatca-prompt-attention' : 'zatca-prompt-setup'}
    >
      <span className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', attention ? 'bg-danger-500 text-white' : 'bg-brand-600 text-white')}>
        {attention ? <AlertTriangle className="h-6 w-6" /> : <QrCode className="h-6 w-6" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink-900">{attention ? t('zatca2.prompt.attentionTitle') : t('zatca2.prompt.setupTitle')}</span>
        <span className="block text-xs text-ink-600">
          {attention
            ? [problems > 0 && t('zatca2.prompt.problems', { n: problems }), status.failedSteps > 0 && t('zatca2.prompt.failedSteps', { n: status.failedSteps }),
               status.expiringCertificates > 0 && t('zatca2.setup.expiring', { n: status.expiringCertificates }),
               status.oldestPendingHours != null && status.oldestPendingHours >= 20 && t('zatca2.prompt.overdue')].filter(Boolean).join(' · ') || t('zatca2.prompt.attentionBody')
            : status.branchesLive > 0 ? t('zatca2.prompt.partial', { live: status.branchesLive, total: status.branchesTotal }) : t('zatca2.prompt.setupBody')}
        </span>
      </span>
      <span className={cn('hidden shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold sm:inline-flex', attention ? 'bg-danger-600 text-white' : 'bg-brand-600 text-white')}>
        {attention ? t('zatca2.prompt.attentionCta') : t('zatca2.prompt.setupCta')}
      </span>
    </Link>
  );
}
