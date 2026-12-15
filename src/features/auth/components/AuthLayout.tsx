import type { ReactNode } from 'react';
import { NAZAD_URL } from '@/components/shell/PoweredByNazad';
import { IndustryTiles } from '@/features/help/industries';
import { LanguageSwitcher } from '@/components/layout/LanguageSwitcher';
import { useTranslation } from '@/i18n';
import { APP_VERSION } from '@/lib/version';
import { IN_APP } from '@/config/appMode';
import { DriftingDots } from './DriftingDots';
import { Typewriter } from './Typewriter';

export interface AuthLayoutProps {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  /** Rendered under the card — a link to the other flow. */
  footer?: ReactNode;
  /** Wider card for the registration wizard. */
  wide?: boolean;
}

/**
 * Shared chrome for every unauthenticated screen.
 *
 * A quiet left panel on desktop, a centred card on mobile. The language
 * switcher sits here rather than inside each page, because someone whose
 * Arabic is stronger needs it before they can read the form.
 */
export function AuthLayout({ title, subtitle, children, footer, wide = false }: AuthLayoutProps) {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-svh bg-ink-50">
      {/* Brand panel — desktop only. The sign-in page belongs to the platform, not to one business: the Nazad mark
          sits on top (the size it had at the bottom), and the business's own logo only appears once signed in. */}
      <aside className={`relative hidden w-2/5 max-w-lg flex-col justify-between overflow-hidden border-e border-dashed border-ink-200 bg-gradient-to-br from-white via-[#f5f7ff] to-[#eef6ff] p-10 ${IN_APP ? "" : "lg:flex"}`}>
        {/* Alive, quietly: drifting dots behind everything. */}
        <DriftingDots className="pointer-events-none absolute inset-0 h-full w-full" />
        {/* A soft brand glow behind the copy; decorative only. */}
        <div aria-hidden className="pointer-events-none absolute -top-24 -end-24 h-72 w-72 rounded-full bg-[#1e3a8a]/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -start-20 h-80 w-80 rounded-full bg-brand-500/10 blur-3xl" />

        <a href={NAZAD_URL} target="_blank" rel="noopener noreferrer" className="relative flex w-fit items-center gap-3" data-testid="auth-nazad">
          <span className="flex flex-col items-center gap-2.5">
            <img src="/nazad-mark.svg" alt="" className="h-auto w-[120px] rounded-[22px] shadow-sm" />
            {/* The name under the mark: letter-spaced, with the Arabic beside it. */}
            <span className="flex items-baseline gap-2 text-[#0f2030]">
              <span className="text-lg font-bold uppercase tracking-[0.32em]">Nazad</span>
              <span className="text-sm font-medium text-ink-400">نزاد</span>
            </span>
          </span>
        </a>

        <div className="relative space-y-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#1e3a8a] px-3 py-1 text-xs font-semibold tracking-wide text-white" data-testid="more-than-pos">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300" />
            {t('auth.moreThanPos')}
          </span>
          <h2 className="text-4xl font-semibold leading-tight tracking-tight text-ink-900">
            {t('auth.brandHeadline2')}
          </h2>
          {/* One quiet line that types what the platform does. */}
          <p className="-mt-3 min-h-[1.25rem] text-sm text-ink-400">
            <Typewriter
              phrases={[
                t('login.typing.branches'), t('login.typing.inventory'), t('login.typing.kitchen'), t('login.typing.users'),
                t('login.typing.vendors'), t('login.typing.discounts'), t('login.typing.finance'), t('login.typing.reports'),
              ]}
            />
          </p>

          {/* Not only restaurants: every kind of business, each with a 3–4 word line. */}
          <div className="max-w-sm space-y-2 border-t border-dotted border-ink-300 pt-4">
            <p className="text-2xs font-semibold uppercase tracking-wider text-ink-400">{t('auth.forEvery')}</p>
            <IndustryTiles columns={2} />
          </div>
        </div>

        <div className="relative space-y-0.5 text-xs text-ink-400">
          <p className="font-medium text-ink-500" data-testid="made-in-ksa">{t('auth.madeInKsa')}</p>
          <p>{t('common.version')} <span className="numeric">{APP_VERSION}</span></p>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {/* A long business name shortens with "…"; the language button always stays whole (APP-MIN-01). */}
        <header className="flex items-center justify-between gap-3 px-5 py-3 sm:px-8">
          {/* Phones and tablets: the Nazad mark and "More than a POS" up here; nothing at the bottom. */}
          {IN_APP ? <span className="flex-1" /> : <span className="flex min-w-0 flex-1 items-center gap-2.5 lg:hidden">
            <img src="/nazad-mark.svg" alt="" className="h-10 w-10 shrink-0 rounded-[10px]" />
            <span className="text-sm font-bold uppercase tracking-[0.25em] text-[#0f2030]">Nazad</span>
            <span className="truncate rounded-full bg-[#1e3a8a] px-2.5 py-0.5 text-2xs font-semibold text-white">{t('auth.moreThanPos')}</span>
          </span>}
          <span className="ms-auto shrink-0">
            <LanguageSwitcher />
          </span>
        </header>

        {/* Phones: full-bleed, no card frame — every pixel goes to the form.
            Tablets: a centred card, wider in portrait so two columns fit. */}
        <div className="flex flex-1 items-start justify-center pb-safe sm:items-center sm:px-8 sm:pb-8">
          <div className={wide ? 'w-full max-w-3xl' : 'w-full max-w-md'}>
            {/* The app: the Nazad mark large and alone above the form. */}
            {IN_APP && (
              <div className="mb-5 flex flex-col items-center gap-2" data-testid="app-brand">
                <img src="/nazad-mark.svg" alt="Nazad" className="h-20 w-20 rounded-2xl shadow-sm" />
                <span className="text-base font-bold uppercase tracking-[0.3em] text-[#0f2030] dark:text-white">Nazad POS</span>
              </div>
            )}
            <div className="mb-4 space-y-1 px-5 text-center sm:px-0">
              <h1 className="text-2xl font-semibold tracking-tight text-ink-900 sm:text-xl">{title}</h1>
              {subtitle && <p className="text-sm text-ink-500">{subtitle}</p>}
            </div>

            <div className="border-y border-ink-200 bg-surface px-5 py-5 sm:rounded-xl sm:border sm:p-6 sm:shadow-sm">
              {children}
            </div>

            {footer && <div className="mt-5 text-center text-sm text-ink-500">{footer}</div>}

            {/* Phones and tablets: the same "every business" tiles, under the form (the brand panel is desktop only). */}
            {IN_APP ? (
              <p className="mt-6 pb-6 text-center text-2xs text-ink-400" data-testid="app-version">{t('common.version')} <span className="numeric">{APP_VERSION}</span></p>
            ) : <div className="mt-6 space-y-2 px-5 pb-6 sm:px-0 lg:hidden" data-testid="auth-industries-mobile">
              <p className="text-center text-2xs font-semibold uppercase tracking-wider text-ink-400">{t('auth.forEvery')}</p>
              <IndustryTiles columns={3} dense />
              <p className="pt-3 text-center text-2xs text-ink-400">{t('auth.madeInKsa')} · {t('common.version')} <span className="numeric">{APP_VERSION}</span></p>
            </div>}
          </div>
        </div>

      </main>
    </div>
  );
}
