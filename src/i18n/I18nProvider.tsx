import { applySeo } from './seo';
import { tellAppLanguage } from '@/lib/nativeApp';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  directionFor,
  isLanguage,
  type Direction,
  type Language,
} from './config';
import { setApiLanguage } from '@/services/apiClient';
import { useFoodService } from '@/services/menuConfigService';
import { ar } from './locales/ar';
import { en, type Dictionary } from './locales/en';

const DICTIONARIES: Record<Language, Dictionary> = { ar, en };

/**
 * Every dot-path that exists in the dictionary, e.g. `"common.save"`.
 * This is what makes `t()` autocomplete and reject typos at compile time.
 */
type Leaves<T> = T extends string
  ? ''
  : {
      [K in Extract<keyof T, string>]: Leaves<T[K]> extends infer R
        ? R extends ''
          ? K
          : `${K}.${R & string}`
        : never;
    }[Extract<keyof T, string>];

export type TranslationKey = Leaves<Dictionary>;

/** Values interpolated into `{placeholder}` slots. */
export type TranslationValues = Record<string, string | number>;

interface I18nContextValue {
  language: Language;
  direction: Direction;
  isRTL: boolean;
  setLanguage: (language: Language) => void;
  toggleLanguage: () => void;
  t: (key: TranslationKey, values?: TranslationValues) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLanguage(): Language {
  if (typeof window === 'undefined') return DEFAULT_LANGUAGE;
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

function lookup(dictionary: Dictionary, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (acc, part) =>
        acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined,
      dictionary,
    );
}

/**
 * R2-01 root fix: one vocabulary switch for the whole app. Outside food service the `nonFood.<key>` text, when there
 * is one, replaces `<key>` everywhere — POS, wizards, timelines, print dialogs — so no screen has to remember to
 * swap "meal" or "kitchen" itself (each screen forgetting was the root of NQA-05/21 and R2-01).
 */
export function resolveFor(dictionary: Dictionary, key: string, food: boolean): string {
  if (!food) {
    const alt = lookup(dictionary, `nonFood.${key}`);
    if (typeof alt === 'string') return alt;
  }
  return resolve(dictionary, key);
}

function resolve(dictionary: Dictionary, key: string): string {
  const value = key
    .split('.')
    .reduce<unknown>(
      (acc, part) =>
        acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined,
      dictionary,
    );

  /* A missing key renders its own path. Loud in development, harmless in production. */
  return typeof value === 'string' ? value : key;
}

function interpolate(template: string, values?: TranslationValues): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, token: string) =>
    Object.prototype.hasOwnProperty.call(values, token) ? String(values[token]) : match,
  );
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(readStoredLanguage);

  const direction = directionFor(language);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = language;
    root.dir = direction;
    applySeo(language);
    /* Server messages come in both languages; the API client picks the one on screen. */
    setApiLanguage(language);
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      /* Storage unavailable — the language still applies for this session. */
    }
    /* Inside the Nazad POS app, its own screens (offline page, admin PIN) follow. */
    tellAppLanguage(language);
  }, [language, direction]);

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguageState((current) => (current === 'ar' ? 'en' : 'ar'));
  }, []);

  const food = useFoodService();
  const t = useCallback(
    (key: TranslationKey, values?: TranslationValues) => {
      /* QA vocabulary sweep: when a test sets window.__i18nTrace (a Set), every key a screen shows is recorded, so the
         sanity run can check what the UI says in each business type — never the business's own data. */
      const trace = (globalThis as { __i18nTrace?: Set<string> }).__i18nTrace;
      if (trace) trace.add(key);
      return interpolate(resolveFor(DICTIONARIES[language], key, food), values);
    },
    [language, food],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      direction,
      isRTL: direction === 'rtl',
      setLanguage,
      toggleLanguage,
      t,
    }),
    [language, direction, setLanguage, toggleLanguage, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used inside <I18nProvider>.');
  }
  return context;
}

/** Shorthand for components that only need the translate function. */
export function useTranslation() {
  const { t, language, direction, isRTL } = useI18n();
  return { t, language, direction, isRTL };
}
