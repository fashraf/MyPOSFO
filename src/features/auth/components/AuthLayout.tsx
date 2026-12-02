import type { ReactNode } from 'react';
import { BarChart3, Boxes, Landmark, ShoppingCart, Truck, Users } from 'lucide-react';
import { NAZAD_URL } from '@/components/shell/PoweredByNazad';
import { LanguageSwitcher } from '@/components/layout/LanguageSwitcher';
import { useTranslation } from '@/i18n';
import { Typewriter } from './Typewriter';
import { APP_VERSION } from '@/lib/version';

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
      <aside className="relative hidden w-2/5 max-w-lg flex-col justify-between overflow-hidden border-e border-ink-200 bg-surface p-10 lg:flex">
        {/* A soft brand glow behind the copy; decorative only. */}
        <div aria-hidden className="pointer-events-none absolute -top-24 -end-24 h-72 w-72 rounded-full bg-[#1e3a8a]/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -start-20 h-80 w-80 rounded-full bg-brand-500/10 blur-3xl" />

        <a href={NAZAD_URL} target="_blank" rel="noopener noreferrer" className="relative flex w-fit items-center gap-3" data-testid="auth-nazad">
          <img src="/nazad-mark.svg" alt="Nazad" className="h-auto w-[120px] rounded-[22px] shadow-sm" />
        </a>

        <div className="relative space-y-4">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#1e3a8a] px-3 py-1 text-xs font-semibold tracking-wide text-white" data-testid="more-than-pos">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300" />
            {t('auth.moreThanPos')}
          </span>
          <h2 className="text-3xl font-semibold leading-tight tracking-tight text-ink-900">
            {t('auth.brandHeadline2')}
          </h2>

          {/* The feature list types itself out rather than sitting as a static
              block — it says what the product does without a wall of bullets. */}
          <p className="min-h-[1.75rem] text-lg font-medium text-brand-600">
            <Typewriter
              phrases={[
                t('login.typing.branches'),
                t('login.typing.inventory'),
                t('login.typing.kitchen'),
                t('login.typing.users'),
                t('login.typing.vendors'),
                t('login.typing.discounts'),
                t('login.typing.finance'),
                t('login.typing.reports'),
              ]}
            />
          </p>

          <p className="max-w-sm text-md text-ink-500">{t('auth.brandBody2')}</p>

          {/* What "more than a POS" means, at a glance. */}
          <ul className="grid max-w-sm grid-cols-2 gap-2 pt-1">
            {([
              [ShoppingCart, 'pos'], [Truck, 'logistics'], [Boxes, 'inventory'],
              [Users, 'team'], [BarChart3, 'finance'], [Landmark, 'zatca'],
            ] as const).map(([Icon, key], i) => (
              <li
                key={key}
                className="flex items-center gap-2 rounded-lg border border-ink-200 bg-white/70 px-2.5 py-2 text-xs font-medium text-ink-700 motion-safe:animate-[fadeUp_.6s_ease-out_both]"
                style={{ animationDelay: `${150 + i * 90}ms` }}
              >
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-[#1e3a8a]/10 text-[#1e3a8a]">
                  <Icon aria-hidden className="h-3.5 w-3.5" />
                </span>
                {t(`auth.pillars.${key}` as 'auth.pillars.pos')}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-ink-400">
          {t('auth.trusted')} · {t('common.version')} <span className="numeric">{APP_VERSION}</span>
        </p>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {/* A long business name shortens with "…"; the language button always stays whole (APP-MIN-01). */}
        <header className="flex items-center justify-between gap-3 px-5 py-3 sm:px-8">
          {/* Phones and tablets: the Nazad mark and "More than a POS" up here; nothing at the bottom. */}
          <span className="flex min-w-0 flex-1 items-center gap-2.5 lg:hidden">
            <img src="/nazad-mark.svg" alt="Nazad" className="h-10 w-10 shrink-0 rounded-[10px]" />
            <span className="truncate rounded-full bg-[#1e3a8a] px-2.5 py-0.5 text-2xs font-semibold text-white">{t('auth.moreThanPos')}</span>
          </span>
          <span className="ms-auto shrink-0">
            <LanguageSwitcher />
          </span>
        </header>

        {/* Phones: full-bleed, no card frame — every pixel goes to the form.
            Tablets: a centred card, wider in portrait so two columns fit. */}
        <div className="flex flex-1 items-start justify-center pb-safe sm:items-center sm:px-8 sm:pb-8">
          <div className={wide ? 'w-full max-w-3xl' : 'w-full max-w-md'}>
            <div className="mb-4 space-y-1 px-5 text-center sm:px-0">
              <h1 className="text-2xl font-semibold tracking-tight text-ink-900 sm:text-xl">{title}</h1>
              {subtitle && <p className="text-sm text-ink-500">{subtitle}</p>}
            </div>

            <div className="border-y border-ink-200 bg-surface px-5 py-5 sm:rounded-xl sm:border sm:p-6 sm:shadow-sm">
              {children}
            </div>

            {footer && <div className="mt-5 text-center text-sm text-ink-500">{footer}</div>}
          </div>
        </div>

      </main>
    </div>
  );
}
