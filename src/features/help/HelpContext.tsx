import { useTermsPending } from '@/features/legal/termsPending';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { clientCode } from '@/services/clientCode';
import { useSession } from '@/contexts/SessionContext';

export type HelpTab = 'page' | 'all';

export interface PlanInfo {
  plan: string | null;
  /** Sign-up business type (restaurant, laundry, barber…), lower case. */
  businessType?: string | null;
  isTrial: boolean;
  trialDays: number | null;
  endsUtc: string | null;
  daysLeft: number | null;
}

interface HelpState {
  panelOpen: boolean;
  tab: HelpTab;
  /** A guide picked from "Everything" or search (null = the list). */
  topic: string | null;
  welcomeOpen: boolean;
  /** True until the person has opened Help once: the button gently pulses. */
  fresh: boolean;
  plan: PlanInfo | null;
  openPanel: (tab?: HelpTab, topic?: string | null) => void;
  closePanel: () => void;
  setTab: (tab: HelpTab) => void;
  setTopic: (topic: string | null) => void;
  openWelcome: () => void;
  closeWelcome: () => void;
}

const HelpContext = createContext<HelpState | null>(null);

/** First welcome after this long on the first visit (long enough to look around first). */
export const WELCOME_DELAY_MS = 10_000;

const read = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* private mode: shown again next time, which is harmless */ }
};

/**
 * Help for the whole shell: the panel (this page / everything), the welcome tour and the plan (trial days).
 *
 * The welcome tour opens once per person per business, 10 seconds after their first visit, then only from Help.
 * Automated browsers (navigator.webdriver) do not get it unless `help.forceWelcome` is set, so it never covers a
 * screen in the middle of an end-to-end test.
 */
export function HelpProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  /* One business, one person: a new client's owner gets the tour even if they used another business on this device. */
  const owner = user ? `${clientCode() ?? 'local'}:${user.id}` : null;
  const seenKey = owner ? `help.welcome.seen.${owner}` : null;
  const openedKey = owner ? `help.opened.${owner}` : null;

  const [panelOpen, setPanelOpen] = useState(false);
  const [tab, setTab] = useState<HelpTab>('page');
  const [topic, setTopic] = useState<string | null>(null);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [plan, setPlan] = useState<PlanInfo | null>(null);

  useEffect(() => {
    setFresh(Boolean(openedKey) && read(openedKey!) !== '1');
  }, [openedKey]);

  /* The client's plan: only on the server, where a trial exists. */
  useEffect(() => {
    if (!owner || DATA_SOURCE === 'mock') return;
    let alive = true;
    api.get<PlanInfo>('/api/business/plan').then((p) => alive && setPlan(p)).catch(() => undefined);
    return () => { alive = false; };
  }, [owner]);

  /* The first visit: the welcome tour 10 seconds after the required terms are out of the way, once. */
  const termsWaiting = useTermsPending();
  useEffect(() => {
    if (!seenKey || read(seenKey) === '1' || termsWaiting) return;
    const automated = typeof navigator !== 'undefined' && navigator.webdriver && read('help.forceWelcome') !== '1';
    if (automated) return;
    const delay = Number(read('help.welcomeDelayMs') ?? WELCOME_DELAY_MS);
    const timer = window.setTimeout(() => setWelcomeOpen(true), Number.isFinite(delay) ? delay : WELCOME_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [seenKey, termsWaiting]);
  /* A terms panel that appears later (a new version) closes the tour; it comes back from Help. */
  useEffect(() => { if (termsWaiting) setWelcomeOpen(false); }, [termsWaiting]);

  const markOpened = useCallback(() => {
    if (openedKey) write(openedKey, '1');
    setFresh(false);
  }, [openedKey]);

  const openPanel = useCallback((next: HelpTab = 'page', nextTopic: string | null = null) => {
    setTab(next);
    setTopic(nextTopic);
    setPanelOpen(true);
    markOpened();
  }, [markOpened]);

  const closeWelcome = useCallback(() => {
    if (seenKey) write(seenKey, '1');
    setWelcomeOpen(false);
  }, [seenKey]);

  /* "?" opens help from anywhere, except while typing. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      event.preventDefault();
      setPanelOpen((open) => {
        if (!open) markOpened();
        return !open;
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [markOpened]);

  const value = useMemo<HelpState>(() => ({
    panelOpen, tab, topic, welcomeOpen, fresh, plan,
    openPanel,
    closePanel: () => setPanelOpen(false),
    setTab: (next) => { setTab(next); setTopic(null); },
    setTopic,
    openWelcome: () => { setPanelOpen(false); setWelcomeOpen(true); },
    closeWelcome,
  }), [panelOpen, tab, topic, welcomeOpen, fresh, plan, openPanel, closeWelcome]);

  return <HelpContext.Provider value={value}>{children}</HelpContext.Provider>;
}

export function useHelp(): HelpState {
  const ctx = useContext(HelpContext);
  if (!ctx) throw new Error('useHelp must be used inside HelpProvider');
  return ctx;
}
