import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CircleHelp, Gift, Keyboard, Lightbulb, PlayCircle, Search, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { formatDate } from '@/lib/format';
import { useHelp } from './HelpContext';
import { FlowAnimation } from './FlowAnimation';
import { HELP_GROUPS, HELP_PAGES, helpPageFor, type HelpPage } from './helpPages';
import { industryFor, IndustryTiles, MadeForCard } from './industries';

type T = (key: TranslationKey, values?: Record<string, string | number>) => string;
const pk = (page: HelpPage, part: string) => `help.pages.${page.id}.${part}` as TranslationKey;

/** One screen's guide: what it is for, its workflow in slow motion, what you can do, and a tip. */
function PageGuide({ page, t, onOpen, onPick }: { page: HelpPage; t: T; onOpen?: () => void; onPick: (id: string) => void }) {
  const Icon = page.icon;
  const Forward = document.documentElement.dir === 'rtl' ? ArrowLeft : ArrowRight;
  const related = HELP_PAGES.filter((p) => p.group === page.group && p.id !== page.id);
  return (
    <div className="space-y-5 motion-safe:animate-[fadeUp_.4s_ease-out_both]" data-testid={`help-guide-${page.id}`}>
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#1e3a8a]/10 text-[#1e3a8a]">
          <Icon aria-hidden className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h3 className="text-lg font-semibold tracking-tight text-ink-900">{t(pk(page, 'title'))}</h3>
          <p className="text-sm text-ink-500">{t(pk(page, 'purpose'))}</p>
        </div>
      </div>

      <section>
        <h4 className="mb-2 text-2xs font-semibold uppercase tracking-wider text-ink-400">{t('help.workflow')}</h4>
        <FlowAnimation steps={page.flow.map((icon, i) => ({ icon, label: t(pk(page, `f${i + 1}`)) }))} />
      </section>

      <section>
        <h4 className="mb-2 text-2xs font-semibold uppercase tracking-wider text-ink-400">{t('help.whatYouCan')}</h4>
        <ol className="space-y-2">
          {[1, 2, 3].map((n) => (
            <li key={n} className="flex gap-3 rounded-lg border border-ink-200 bg-surface p-3 text-sm text-ink-700">
              <span className="numeric grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink-900 text-2xs font-bold text-white">{n}</span>
              <span>{t(pk(page, `t${n}`))}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="flex gap-2.5 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        <Lightbulb aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <p><span className="font-semibold">{t('help.tip')}: </span>{t(pk(page, 'tip'))}</p>
      </div>

      {onOpen && (
        <button type="button" onClick={onOpen} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1e3a8a] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1b3478]" data-testid="help-open-page">
          {t('help.openPage')} <Forward aria-hidden className="h-4 w-4" />
        </button>
      )}

      {related.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {related.map((p) => (
            <button key={p.id} type="button" onClick={() => onPick(p.id)} className="rounded-full border border-ink-200 px-2.5 py-1 text-xs text-ink-600 transition-colors hover:border-[#1e3a8a]/40 hover:text-[#1e3a8a]">
              {t(pk(p, 'title'))}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Help, from the blue ? at the top right. Slides in beside the page (the page stays visible, so a guide can be read
 * while looking at the screen it describes). Two tabs: this page, or everything; a search that covers every guide.
 */
export function HelpPanel() {
  const { t, isRTL, language } = useTranslation();
  const { panelOpen, closePanel, tab, setTab, topic, setTopic, openWelcome, plan } = useHelp();
  const location = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const here = helpPageFor(location.pathname);
  const chosen = topic ? HELP_PAGES.find((p) => p.id === topic) ?? null : null;
  const Back = isRTL ? ArrowRight : ArrowLeft;

  useEffect(() => {
    if (!panelOpen) { setQuery(''); return; }
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePanel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelOpen, closePanel]);

  /* Search every guide in the language on screen: title, purpose, steps, tasks and tip. */
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return HELP_PAGES.filter((p) =>
      ['title', 'purpose', 'f1', 'f2', 'f3', 'f4', 't1', 't2', 't3', 'tip'].some((part) => t(pk(p, part)).toLowerCase().includes(q)),
    );
  }, [query, t]);

  if (!panelOpen) return null;

  const pick = (id: string) => { setQuery(''); setTab('all'); setTopic(id); };
  const open = (page: HelpPage) => { closePanel(); navigate(page.to); };
  const trialLeft = plan?.isTrial ? Math.max(0, plan.daysLeft ?? 0) : null;

  return createPortal(
    <div className="fixed inset-0 z-modal" data-testid="help-panel">
      <button type="button" aria-label={t('help.close')} tabIndex={-1} onClick={closePanel} className="absolute inset-0 bg-ink-950/20 motion-safe:animate-fade-in" />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        className="absolute inset-y-0 end-0 flex w-full flex-col bg-ink-50 shadow-overlay animate-slide-in-end sm:max-w-[30rem]"
        style={{ ['--slide-from' as string]: isRTL ? '-100%' : '100%' }}
      >
        {/* Header */}
        <div className="shrink-0 bg-gradient-to-br from-[#0f2030] to-[#1e3a8a] px-5 pb-4 pt-safe text-white">
          <div className="flex items-center gap-3 pt-4">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/15"><CircleHelp aria-hidden className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <h2 id="help-title" className="text-base font-semibold text-white">{t('help.title')}</h2>
              <p className="text-xs text-white/70">{t('help.subtitle')}</p>
            </div>
            <button ref={closeRef} type="button" onClick={closePanel} aria-label={t('help.close')} className="grid h-9 w-9 place-items-center rounded-lg text-white/80 hover:bg-white/15 hover:text-white">
              <X aria-hidden className="h-5 w-5" />
            </button>
          </div>
          <label className="mt-4 flex h-10 items-center gap-2 rounded-lg bg-white px-3 text-ink-900 ring-[#60a5fa] focus-within:ring-2">
            <Search aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('help.search')}
              className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-400"
              data-testid="help-search"
            />
            {query && <button type="button" onClick={() => setQuery('')} aria-label={t('common.clear' as TranslationKey)} className="text-ink-400 hover:text-ink-700"><X aria-hidden className="h-4 w-4" /></button>}
          </label>
          {!query && (
            <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-white/10 p-1 text-sm font-medium" role="tablist">
              {(['page', 'all'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={cn('rounded-md py-1.5 transition-colors', tab === key ? 'bg-white text-[#1e3a8a] shadow-sm' : 'text-white/80 hover:text-white')}
                  data-testid={`help-tab-${key}`}
                >
                  {key === 'page' ? t('help.tabPage') : t('help.tabAll')}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">
          {query ? (
            <div className="space-y-2">
              <p className="text-2xs font-semibold uppercase tracking-wider text-ink-400">{t('help.results')}</p>
              {results.length === 0 && <p className="rounded-lg border border-dashed border-ink-300 p-4 text-center text-sm text-ink-500">{t('help.searchEmpty')}</p>}
              {results.map((p) => {
                const Icon = p.icon;
                return (
                  <button key={p.id} type="button" onClick={() => pick(p.id)} className="flex w-full items-start gap-3 rounded-lg border border-ink-200 bg-surface p-3 text-start transition-colors hover:border-[#1e3a8a]/40">
                    <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[#1e3a8a]" />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-ink-900">{t(pk(p, 'title'))}</span>
                      <span className="block text-xs text-ink-500">{t(pk(p, 'purpose'))}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : tab === 'page' ? (
            here ? (
              <PageGuide page={here} t={t} onPick={pick} />
            ) : (
              <div className="space-y-4">
                <p className="rounded-lg border border-dashed border-ink-300 p-4 text-sm text-ink-500">{t('help.noPageHelp')}</p>
                <button type="button" onClick={() => setTab('all')} className="text-sm font-semibold text-[#1e3a8a] hover:underline">{t('help.tabAll')} →</button>
              </div>
            )
          ) : chosen ? (
            <div className="space-y-4">
              <button type="button" onClick={() => setTopic(null)} className="inline-flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-900">
                <Back aria-hidden className="h-4 w-4" /> {t('help.back')}
              </button>
              <PageGuide page={chosen} t={t} onPick={pick} onOpen={chosen.id === here?.id ? undefined : () => open(chosen)} />
            </div>
          ) : (
            <div className="space-y-5">
              {trialLeft !== null && plan && (
                <div className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5" data-testid="help-trial">
                  <Gift aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-900">
                      {t('help.trial.title', { days: plan.trialDays ?? 15 })}
                      <span className="ms-2 rounded-full bg-emerald-600 px-2 py-0.5 text-2xs font-bold text-white">
                        {trialLeft === 0 ? t('help.trial.ended') : trialLeft === 1 ? t('help.trial.lastDay') : t('help.trial.daysLeft', { days: trialLeft })}
                      </span>
                    </p>
                    {plan.endsUtc && <p className="mt-1 text-xs text-emerald-800">{t('help.trial.body', { date: formatDate(plan.endsUtc, { language }) })}</p>}
                  </div>
                </div>
              )}

              <button type="button" onClick={openWelcome} className="flex w-full items-center gap-3 rounded-xl bg-gradient-to-br from-[#0f2030] to-[#1e3a8a] p-4 text-start text-white shadow-sm transition-transform hover:-translate-y-0.5" data-testid="help-replay-tour">
                <PlayCircle aria-hidden className="h-8 w-8 shrink-0 text-sky-300" />
                <span>
                  <span className="block text-sm font-semibold">{t('help.replayTour')}</span>
                  <span className="block text-xs text-white/70">{t('auth.moreThanPos')}</span>
                </span>
              </button>

              {/* Not only restaurants: the person's own kind of business first, then all of them. */}
              <section className="space-y-2.5" data-testid="help-industries">
                {industryFor(plan?.businessType) && <MadeForCard industry={industryFor(plan?.businessType)!} />}
                <div>
                  <h4 className="text-sm font-semibold text-ink-900">{t('help.industriesTitle')}</h4>
                  <p className="mt-0.5 text-xs text-ink-500">{t('help.industriesBody')}</p>
                </div>
                <IndustryTiles current={industryFor(plan?.businessType)?.id} columns={2} />
              </section>

              <p className="text-sm text-ink-500">{t('help.allIntro')}</p>

              {HELP_GROUPS.map((group) => (
                <section key={group}>
                  <h4 className="mb-2 text-2xs font-semibold uppercase tracking-wider text-ink-400">{t(`help.groups.${group}` as TranslationKey)}</h4>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {HELP_PAGES.filter((p) => p.group === group).map((p) => {
                      const Icon = p.icon;
                      return (
                        <button key={p.id} type="button" onClick={() => setTopic(p.id)} className={cn('flex items-start gap-2.5 rounded-lg border bg-surface p-2.5 text-start transition-colors hover:border-[#1e3a8a]/40', p.id === here?.id ? 'border-[#1e3a8a]/50 ring-1 ring-[#1e3a8a]/20' : 'border-ink-200')} data-testid={`help-topic-${p.id}`}>
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[#1e3a8a]/10 text-[#1e3a8a]"><Icon aria-hidden className="h-3.5 w-3.5" /></span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-ink-900">{t(pk(p, 'title'))}</span>
                            <span className="line-clamp-2 block text-2xs text-ink-500">{t(pk(p, 'purpose'))}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        <div className="hidden shrink-0 items-center gap-2 border-t border-ink-200 px-5 py-2.5 text-2xs text-ink-400 sm:flex">
          <Keyboard aria-hidden className="h-3.5 w-3.5" /> {t('help.shortcut')}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
