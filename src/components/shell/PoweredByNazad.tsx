import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';

/** Where "Powered by Nazad" leads. */
export const NAZAD_URL = 'https://nazadapp.com';

/**
 * The platform's mark (always Nazad, separate from the business's own logo).
 * - `large`: sign-in page on desktop, 180 px with the captions centred under it.
 * - `small`: sign-in page on phones and tablets.
 * - `inline`: the app shell footer, a 45 px mark beside the words, as a link.
 */
export function PoweredByNazad({ variant, className }: { variant: 'large' | 'small' | 'inline'; className?: string }) {
  const { t } = useTranslation();

  if (variant === 'inline') {
    return (
      <a
        href={NAZAD_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cn('inline-flex items-center gap-2 rounded-md text-xs text-ink-500 transition-colors hover:text-ink-800', className)}
      >
        <img src="/nazad-mark.svg" alt="" aria-hidden className="h-[45px] w-[45px] rounded-[10px]" />
        <span>{t('brand.poweredBy')}</span>
      </a>
    );
  }

  const large = variant === 'large';
  return (
    <a
      href={NAZAD_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={cn('flex w-fit flex-col items-center text-center', className)}
    >
      <img
        src="/nazad-mark.svg"
        alt="Nazad"
        className={large ? 'h-auto w-[120px] rounded-[22px]' : 'h-auto w-[72px] rounded-[14px] sm:w-[96px] sm:rounded-[18px]'}
      />
      <span className={cn('mt-2 font-medium text-ink-500', large ? 'text-sm' : 'text-xs')}>{t('brand.poweredBy')}</span>
      <span className="mt-0.5 text-2xs text-ink-400">{t('brand.madeIn')}</span>
    </a>
  );
}

/** "Proudly made in KSA · Riyadh" on its own (shell footer, right side). */
export function MadeInKsa({ className }: { className?: string }) {
  const { t } = useTranslation();
  return <span className={cn('text-xs text-ink-400', className)}>{t('brand.madeIn')}</span>;
}
