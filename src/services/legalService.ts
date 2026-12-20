import { DATA_SOURCE } from '@/config/env';
import { api } from './apiClient';

/**
 * The terms of use and the cancellation policy. The server keeps them (edited and published in Ayn) and remembers
 * which version each user accepted. Demo mode (no server) shows the 10-point summary only.
 */
export interface SummaryPoint { icon: string; titleEn: string; titleAr: string; en: string; ar: string }
export interface LegalDoc {
  docId: number; kind: 'terms'; version: string; titleEn: string; titleAr: string; bodyEn: string; bodyAr: string;
  summary: SummaryPoint[]; changeNote?: string | null; publishedAtUtc?: string | null;
}
export interface PolicyDoc { kind: 'cancellation'; titleEn: string; titleAr: string; bodyEn: string; bodyAr: string }
export interface LegalStatus { terms: Omit<LegalDoc, 'bodyEn' | 'bodyAr'> | null; accepted: boolean; acceptedAtUtc?: string | null; mustAccept: boolean }

const MOCK = DATA_SOURCE === 'mock';

const DEMO_SUMMARY: SummaryPoint[] = [
  { icon: 'contract', titleEn: 'A binding agreement', titleAr: 'اتفاقية ملزمة', en: 'Using Nazad means you accept these terms.', ar: 'استخدام نزاد يعني موافقتك على هذه الشروط.' },
  { icon: 'card', titleEn: 'Subscription and fees', titleAr: 'الاشتراك والرسوم', en: 'Fees and VAT are due on their dates.', ar: 'الرسوم والضريبة مستحقة في مواعيدها.' },
  { icon: 'refund', titleEn: 'Cancelling', titleAr: 'الإلغاء', en: 'Cancel at any time from the Subscription page.', ar: 'يمكنك الإلغاء في أي وقت من صفحة الاشتراك.' },
  { icon: 'database', titleEn: 'Your data is yours', titleAr: 'بياناتك ملكك', en: 'Business data you enter stays yours.', ar: 'البيانات التي تدخلها تبقى ملكك.' },
];
const DEMO_TERMS: LegalDoc = {
  docId: 0, kind: 'terms', version: 'demo', titleEn: 'Nazad Terms of Use', titleAr: 'اتفاقية استخدام نزاد', summary: DEMO_SUMMARY,
  bodyEn: '## Demo\n\nThe full terms are shown when the app is connected to the Nazad server.\n', bodyAr: '## نسخة تجريبية\n\nيظهر النص الكامل عند الاتصال بخادم نزاد.\n',
};

let termsCache: Promise<LegalDoc> | null = null;

export const legalService = {
  /** The published terms (anyone, also before signing in). */
  terms(fresh = false): Promise<LegalDoc> {
    if (MOCK) return Promise.resolve(DEMO_TERMS);
    if (fresh || !termsCache) termsCache = api.get<LegalDoc>('/api/legal/terms', { anonymous: true }).catch((e) => { termsCache = null; throw e; });
    return termsCache;
  },
  cancellation: (): Promise<PolicyDoc> =>
    MOCK ? Promise.resolve({ kind: 'cancellation', titleEn: 'Cancellation policy', titleAr: 'سياسة الإلغاء', bodyEn: DEMO_TERMS.bodyEn, bodyAr: DEMO_TERMS.bodyAr })
      : api.get<PolicyDoc>('/api/legal/cancellation', { anonymous: true }),
  /** Whether the signed-in user has accepted the current version. */
  status: (): Promise<LegalStatus> =>
    MOCK ? Promise.resolve(mockStatus()) : api.get<LegalStatus>('/api/business/legal'),
  accept: (docId: number) =>
    MOCK ? Promise.resolve(mockAccept()) : api.post<{ accepted: boolean; acceptedAtUtc?: string }>('/api/business/legal/accept', { docId }),
};

/* Demo: `localStorage['mock.mustAcceptTerms'] = '1'` makes the demo ask for the terms once after signing in, as a real
   first sign-in does (used by the tests for the panel order; device QA 2.3.3, issue 03). */
function mockStatus(): LegalStatus {
  let ask = false;
  try { ask = localStorage.getItem('mock.mustAcceptTerms') === '1'; } catch { /* private mode */ }
  if (!ask) return { terms: null, accepted: true, mustAccept: false };
  const { bodyEn: _en, bodyAr: _ar, ...meta } = DEMO_TERMS;
  return { terms: meta, accepted: false, mustAccept: true };
}

function mockAccept(): { accepted: boolean; acceptedAtUtc: string } {
  try { localStorage.removeItem('mock.mustAcceptTerms'); } catch { /* private mode */ }
  return { accepted: true, acceptedAtUtc: new Date().toISOString() };
}
