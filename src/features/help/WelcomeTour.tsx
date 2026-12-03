import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Gift, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { businessName } from '@/services/logoService';
import { formatDate } from '@/lib/format';
import { useHelp } from './HelpContext';
import { TOUR_SCENES, TOUR_STEPS } from './TourScenes';
import { INDUSTRIES, industryFor, MadeForCard } from './industries';

/**
 * The welcome tour: seven short steps, an animated scene on the navy side and the words on the other.
 * Arrow keys move, Escape skips. Closing it any way counts as seen; it can be replayed from Help → Everything.
 */
export function WelcomeTour() {
  const { t, language, isRTL } = useTranslation();
  const { welcomeOpen, closeWelcome, openPanel, plan } = useHelp();
  const [index, setIndex] = useState(0);
  const [business, setBusiness] = useState('');
  const nextRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!welcomeOpen) return;
    setIndex(0);
    void businessName().then((n) => setBusiness(n ? (language === 'ar' ? n.nameAr || n.nameEn : n.nameEn || n.nameAr) : ''));
  }, [welcomeOpen, language]);

  useEffect(() => {
    if (!welcomeOpen) return;
    nextRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeWelcome();
      const forward = isRTL ? 'ArrowLeft' : 'ArrowRight';
      const backward = isRTL ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === forward) setIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1));
      if (e.key === backward) setIndex((i) => Math.max(i - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [welcomeOpen, closeWelcome, isRTL]);

  if (!welcomeOpen) return null;

  const step = TOUR_STEPS[index]!;
  const Scene = TOUR_SCENES[step];
  const last = index === TOUR_STEPS.length - 1;
  const k = (part: string) => `help.tour.steps.${step}.${part}` as TranslationKey;
  const Next = isRTL ? ArrowLeft : ArrowRight;
  const Prev = isRTL ? ArrowRight : ArrowLeft;
  const trialDays = plan?.isTrial ? plan.trialDays ?? 15 : null;

  function finish() {
    closeWelcome();
    /* The last step is about Help: end on it, so the person sees where it lives. */
    if (last) window.setTimeout(() => openPanel('page'), 250);
  }

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-end justify-center bg-ink-950/50 backdrop-blur-sm motion-safe:animate-fade-in sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby="welcome-title" data-testid="welcome-tour">
      <div className="relative flex max-h-[100svh] w-full max-w-4xl flex-col overflow-hidden bg-surface shadow-2xl motion-safe:animate-scale-in sm:max-h-[90vh] sm:flex-row sm:rounded-2xl">
        <button
          type="button"
          onClick={closeWelcome}
          aria-label={t('help.tour.skip')}
          className="absolute end-3 top-3 z-[2] grid h-8 w-8 place-items-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 sm:bg-ink-100 sm:text-ink-500 sm:hover:bg-ink-200"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>

        {/* The scene. */}
        <div className="relative h-56 shrink-0 overflow-hidden bg-gradient-to-br from-[#0f2030] via-[#1e3a8a] to-[#2563eb] sm:h-auto sm:min-h-[26rem] sm:w-[46%]">
          <div aria-hidden className="absolute -end-16 -top-16 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
          <div aria-hidden className="absolute -bottom-20 -start-10 h-64 w-64 rounded-full bg-sky-400/20 blur-3xl" />
          <div key={step} className="absolute inset-0 p-4 motion-safe:animate-[fadeUp_.6s_ease-out_both]">
            <Scene />
          </div>
        </div>

        {/* The words. */}
        <div className="flex min-h-0 flex-1 flex-col p-5 sm:p-8">
          <p className="text-2xs font-semibold uppercase tracking-wider text-[#1e3a8a]">
            {t('help.tour.stepOf', { n: index + 1, total: TOUR_STEPS.length })}
          </p>
          <div key={step} className="mt-2 flex-1 overflow-y-auto motion-safe:animate-[fadeUp_.5s_ease-out_both]">
            <h2 id="welcome-title" className="text-2xl font-semibold tracking-tight text-ink-900">
              {t(k('title'), { business: business || t('common.appName') })}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-600">{t(k('body'))}</p>
            {step === 'industries' ? (
              /* The owner's own kind of business, then a reminder that it is one system for all of them. */
              <MadeForCard className="mt-4" industry={industryFor(plan?.businessType) ?? INDUSTRIES.find((i) => i.id === 'more')!} />
            ) : (
            <ul className="mt-4 space-y-2.5">
              {(['p1', 'p2', 'p3'] as const).map((p, i) => (
                <li key={p} className="flex items-start gap-2.5 text-sm text-ink-800 motion-safe:animate-[fadeUp_.5s_ease-out_both]" style={{ animationDelay: `${200 + i * 160}ms` }}>
                  <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                  {t(k(p))}
                </li>
              ))}
            </ul>
            )}
            {index === 0 && trialDays && (
              <div className="mt-5 flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3" data-testid="welcome-trial">
                <Gift aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div>
                  <p className="text-sm font-semibold text-emerald-900">{t('help.trial.title', { days: trialDays })}</p>
                  {plan?.endsUtc && (
                    <p className="mt-0.5 text-xs text-emerald-800">{t('help.trial.body', { date: formatDate(plan.endsUtc, { language }) })}</p>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="mt-5 flex items-center gap-3">
            <div className="flex flex-1 items-center gap-1.5" aria-hidden>
              {TOUR_STEPS.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIndex(i)}
                  className={cn('h-1.5 rounded-full transition-all duration-500', i === index ? 'w-6 bg-[#1e3a8a]' : i < index ? 'w-1.5 bg-[#1e3a8a]/50' : 'w-1.5 bg-ink-200')}
                />
              ))}
            </div>
            {index === 0 ? (
              <button type="button" onClick={closeWelcome} className="rounded-md px-3 py-2 text-sm font-medium text-ink-500 hover:bg-ink-100" data-testid="welcome-skip">
                {t('help.tour.skip')}
              </button>
            ) : (
              <button type="button" onClick={() => setIndex((i) => i - 1)} className="inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm font-medium text-ink-600 hover:bg-ink-100">
                <Prev aria-hidden className="h-4 w-4" /> {t('help.tour.back')}
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              onClick={() => (last ? finish() : setIndex((i) => i + 1))}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1e3a8a] px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#1b3478]"
              data-testid="welcome-next"
            >
              {last ? t('help.tour.done') : t('help.tour.next')}
              {!last && <Next aria-hidden className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
