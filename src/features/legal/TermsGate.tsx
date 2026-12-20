import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button, Checkbox, Modal } from '@/components/ui';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/context/AuthContext';
import { legalService, type LegalDoc, type LegalStatus } from '@/services/legalService';
import { HttpError } from '@/services/http';
import { SummaryGrid } from './SummaryGrid';
import { TermsDialog, type LegalTab } from './TermsDialog';
import { setTermsPending } from './termsPending';

/**
 * After signing in: when the current terms ask to be accepted and this user has not accepted them yet, the summary is
 * shown first with "Read the full terms", a tick box and Accept (or sign out). Every new version published in Ayn
 * with "everyone accepts again" asks once more. The acceptance (time, address, device) is kept on the server.
 */
export function TermsGate() {
  const { t, language } = useTranslation();
  const { signOut } = useAuth();
  const [status, setStatus] = useState<LegalStatus | null>(null);
  const [terms, setTerms] = useState<LegalDoc | null>(null);
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState<LegalTab | null>(null);

  const check = useCallback(async (fresh = false) => {
    try {
      const s = await legalService.status();
      setStatus(s);
      if (s.mustAccept) setTerms(await legalService.terms(fresh));
    } catch { /* offline: ask next time */ }
  }, []);
  useEffect(() => { void check(); }, [check]);
  /* Other first-visit panels wait while the terms are unknown or must be accepted. If the check cannot answer
     (offline) they wait at most 8 s, so the tour is not lost; the terms then ask on the next visit. */
  useEffect(() => {
    const must = status === null ? true : Boolean(status.mustAccept && status.terms);
    setTermsPending(must);
    if (status !== null) return;
    const h = window.setTimeout(() => setTermsPending(false), 8000);
    return () => window.clearTimeout(h);
  }, [status]);
  useEffect(() => () => setTermsPending(false), []);

  if (!status?.mustAccept || !terms || !status.terms) return null;
  const ar = language === 'ar';

  const accept = async () => {
    setBusy(true);
    try {
      await legalService.accept(status.terms!.docId);
      setStatus({ ...status, mustAccept: false, accepted: true });
    } catch (e) {
      /* A newer version was published while this one was on screen: show that one. */
      if (e instanceof HttpError && e.status === 409) { setTicked(false); await check(true); }
    } finally { setBusy(false); }
  };

  return (
    <>
      <Modal open dismissible={false} onClose={() => undefined} size="lg" title={t('legal.gateTitle')}
        description={t('legal.gateBody', { v: terms.version })}
        footer={(
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" onClick={() => void signOut()}>{t('legal.signOut')}</Button>
            <Button disabled={!ticked || busy} onClick={() => void accept()} data-testid="terms-accept" leadingIcon={<ShieldCheck aria-hidden />}>{t('legal.acceptBtn')}</Button>
          </div>
        )}>
        <div data-testid="terms-gate">
          {status.terms.changeNote && <p className="mb-3 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800">{t('legal.changed', { note: status.terms.changeNote })}</p>}
          <div className="max-h-[45svh] overflow-y-auto pe-1"><SummaryGrid points={terms.summary} ar={ar} /></div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setRead('terms')}>{t('legal.readFull')}</button>
            <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setRead('cancellation')}>{t('legal.cancellation')}</button>
          </div>
          <div className="mt-3 rounded-lg border border-ink-200 p-3">
            <Checkbox checked={ticked} onChange={(e) => setTicked(e.target.checked)} label={t('legal.accept')} data-testid="terms-tick" />
          </div>
        </div>
      </Modal>
      <TermsDialog open={read !== null} tab={read ?? 'terms'} onClose={() => setRead(null)} />
    </>
  );
}
