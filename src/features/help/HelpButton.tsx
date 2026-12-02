import { CircleHelp, Gift } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';
import { useHelp } from './HelpContext';

/**
 * The always-visible Help button: dark blue with a white ?, at the top right on every screen and every size.
 * Until it has been opened once it carries a soft pulse, so a new person notices where help lives.
 */
export function HelpButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { openPanel, fresh } = useHelp();
  return (
    <button
      type="button"
      onClick={() => openPanel('page')}
      aria-label={t('help.button')}
      title={`${t('help.button')} (?)`}
      data-testid="help-button"
      className={cn(
        'relative grid h-9 w-9 shrink-0 place-items-center rounded-md bg-[#1e3a8a] text-white shadow-sm transition-colors hover:bg-[#1b3478] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1e3a8a] focus-visible:ring-offset-2 max-md:h-10 max-md:w-10',
        className,
      )}
    >
      {fresh && <span aria-hidden className="absolute inset-0 animate-ping rounded-md bg-[#1e3a8a]/40 [animation-duration:2s]" />}
      <CircleHelp aria-hidden className="relative h-[18px] w-[18px]" strokeWidth={2.25} />
    </button>
  );
}

/** "Free trial · 12 days left" next to Help, only while the client is on a trial. Opens Help → Everything. */
export function TrialChip({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { plan, openPanel } = useHelp();
  if (!plan?.isTrial) return null;
  const left = Math.max(0, plan.daysLeft ?? 0);
  const urgent = left <= 3;
  return (
    <button
      type="button"
      onClick={() => openPanel('all')}
      data-testid="trial-chip"
      className={cn(
        'hidden h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors lg:inline-flex',
        urgent ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100',
        className,
      )}
    >
      <Gift aria-hidden className="h-3.5 w-3.5" />
      {t('help.trial.badge')} · {left === 0 ? t('help.trial.ended') : left === 1 ? t('help.trial.lastDay') : t('help.trial.daysLeft', { days: left })}
    </button>
  );
}
