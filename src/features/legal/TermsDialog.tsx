import { useEffect, useState } from 'react';
import { FileText, Languages, RotateCcw, Sparkles } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useTranslation } from '@/i18n';
import { legalService, type LegalDoc, type PolicyDoc } from '@/services/legalService';
import { LegalText } from './LegalText';
import { SummaryGrid } from './SummaryGrid';
import { formatDate } from '@/lib/format';

export type LegalTab = 'summary' | 'terms' | 'cancellation';

/**
 * The terms of use: a 10-point summary ("Summarise"), the full text and the cancellation policy, in Arabic or
 * English (switchable here, whatever language the app is in).
 */
export function TermsDialog({ open, onClose, tab: initial = 'summary' }: { open: boolean; onClose: () => void; tab?: LegalTab }) {
  const { t, language } = useTranslation();
  const [tab, setTab] = useState<LegalTab>(initial);
  const [lang, setLang] = useState<'ar' | 'en'>(language === 'ar' ? 'ar' : 'en');
  const [terms, setTerms] = useState<LegalDoc | null>(null);
  const [policy, setPolicy] = useState<PolicyDoc | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => { if (open) { setTab(initial); setLang(language === 'ar' ? 'ar' : 'en'); } }, [open, initial, language]);
  const load = () => {
    setFailed(false);
    Promise.all([legalService.terms(), legalService.cancellation()])
      .then(([a, b]) => { setTerms(a); setPolicy(b); })
      .catch(() => setFailed(true));
  };
  useEffect(() => { if (open && !terms) load(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const ar = lang === 'ar';
  const tabs: Array<{ id: LegalTab; label: string; icon: typeof Sparkles }> = [
    { id: 'summary', label: t('legal.summarise'), icon: Sparkles },
    { id: 'terms', label: t('legal.fullText'), icon: FileText },
    { id: 'cancellation', label: t('legal.cancellation'), icon: RotateCcw },
  ];

  return (
    <Modal open={open} onClose={onClose} size="xl" title={terms ? (ar ? terms.titleAr : terms.titleEn) : t('legal.title')}
      description={terms && terms.version !== 'demo'
        ? `${t('legal.version', { v: terms.version })}${terms.publishedAtUtc ? ' · ' + t('legal.updated', { date: formatDate(terms.publishedAtUtc, { language }) }) : ''}` : undefined}
      footer={<Button variant="secondary" onClick={onClose}>{t('legal.close')}</Button>}>
      <div className="flex flex-wrap items-center gap-2" data-testid="legal-dialog">
        <div role="tablist" className="flex flex-1 flex-wrap gap-1.5">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} data-tab={id}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${tab === id ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 bg-surface text-ink-700 hover:bg-ink-50'}`}>
              <Icon aria-hidden className="h-4 w-4" />{label}
            </button>
          ))}
        </div>
        <button onClick={() => setLang(ar ? 'en' : 'ar')} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-sm text-ink-600 hover:bg-ink-100" data-testid="legal-lang">
          <Languages aria-hidden className="h-4 w-4" />{ar ? 'English' : 'العربية'}
        </button>
      </div>
      <div className="mt-3 max-h-[60svh] overflow-y-auto pe-1">
        {failed ? (
          <div className="py-8 text-center text-sm text-ink-600">
            <p>{t('legal.failed')}</p>
            <Button className="mt-3" variant="secondary" onClick={load}>{t('legal.retry')}</Button>
          </div>
        ) : !terms || !policy ? (
          <p className="py-8 text-center text-sm text-ink-500">{t('legal.loading')}</p>
        ) : tab === 'summary' ? (
          <div dir={ar ? 'rtl' : 'ltr'}>
            <p className="mb-3 text-sm text-ink-500">{t('legal.summaryHint')}</p>
            <SummaryGrid points={terms.summary} ar={ar} />
          </div>
        ) : tab === 'terms' ? (
          <LegalText text={ar ? terms.bodyAr : terms.bodyEn} dir={ar ? 'rtl' : 'ltr'} />
        ) : (
          <LegalText text={ar ? policy.bodyAr : policy.bodyEn} dir={ar ? 'rtl' : 'ltr'} />
        )}
      </div>
    </Modal>
  );
}

/** "Terms of use · Cancellation policy", each opening the dialog on its tab. */
export function LegalLinks({ className, sentence = false }: { className?: string; sentence?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<LegalTab | null>(null);
  return (
    <span className={className ?? 'inline-flex flex-wrap items-center gap-x-2 text-xs text-ink-500'} data-testid="legal-links">
      <button type="button" className="underline-offset-2 hover:text-ink-800 hover:underline" onClick={() => setOpen('summary')}>{t('legal.terms')}</button>
      {sentence ? <span>{t('legal.and')}</span> : <span aria-hidden>·</span>}
      <button type="button" className="underline-offset-2 hover:text-ink-800 hover:underline" onClick={() => setOpen('cancellation')}>{t('legal.cancellation')}</button>
      <TermsDialog open={open !== null} tab={open ?? 'summary'} onClose={() => setOpen(null)} />
    </span>
  );
}
