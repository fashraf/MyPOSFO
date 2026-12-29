import { logActivity } from '@/lib/appActivity';
import { notifyPlanBlock } from './planBlock';
import { clientHeaders, rememberClient } from './clientCode';
import { API_MAJOR } from '@/config/apiContract';
import { deviceId } from '@/lib/deviceInfo';
import { recordApiCall } from '@/services/telemetry/apiStats';
import { API_BASE_URL } from '@/config/env';
import { tokenStore } from './tokenStore';
import { HttpError } from './http';
import { assertNetworkAllowed } from './networkGuard';
import type { Language } from '@/i18n';

/**
 * The real network layer.
 *
 * Adds the bearer token, asks for the right language, and refreshes the session
 * once when a token has expired. Everything above this file works in terms of
 * services and never sees a status code.
 */

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  signal?: AbortSignal;
  /** Skip the bearer token — only the auth endpoints need this. */
  anonymous?: boolean;
}

/** The error shape the API returns, carrying both languages. */
interface ApiErrorBody {
  code: string;
  messageEn: string;
  messageAr: string;
  fieldErrors?: Record<string, string[]>;
  fieldErrorsAr?: Record<string, string[]>;
  traceId?: string;
}

let currentLanguage: Language = 'ar';

/** The route the user was on before this one. Set by the router. */
let previousPagePath: string | null = null;

export function setPreviousPage(path: string | null): void {
  previousPagePath = path;
}

/** Kept in step with the UI so responses come back in the right language. */
export function setApiLanguage(language: Language): void {
  currentLanguage = language;
}

function buildUrl(path: string, query?: ApiRequestOptions['query']): string {
  const base = API_BASE_URL.replace(/\/$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;

  // With an empty base this resolves against the current origin, which is what
  // the proxy expects. With a base set it targets that host instead.
  const url = new URL(`${base}${suffix}`, window.location.origin);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
}

/**
 * Only one refresh runs at a time.
 *
 * Without this, a page that fires six requests on load would send six refreshes
 * the moment the token expires — and because refresh tokens rotate, five of them
 * would fail and sign the person out.
 */
let refreshInFlight: Promise<boolean> | null = null;

export async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    assertNetworkAllowed('POST', '/api/auth/refresh');
    const refreshToken = tokenStore.getRefreshToken();
    if (!refreshToken) return false;

    try {
      const response = await fetch(buildUrl('/api/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...clientHeaders('/api/auth/refresh') },
        body: JSON.stringify({ refreshToken }),
      });

      if (!response.ok) {
        tokenStore.clear();
        return false;
      }

      const session = (await response.json()) as {
        accessToken: string;
        refreshToken: string;
        expiresAtUtc: string;
      };

      tokenStore.setSession(session.accessToken, session.expiresAtUtc, session.refreshToken);
      return true;
    } catch {
      /* No network (an offline till): keep the session. Only the server saying no (above) signs the person out. */
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function send<T>(path: string, options: ApiRequestOptions, retry: boolean): Promise<T> {
  assertNetworkAllowed(options.method ?? 'GET', path);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': currentLanguage,
    /* The API contract major this build speaks; a server that no longer serves it answers 426 (see ApiContract). */
    'X-Api-Major': String(API_MAJOR),
    /* Which device: orders and health reports are told apart by it. */
    'X-Device-Id': deviceId(),
    ...clientHeaders(path),
  };

  /* Where the user is, and where they came from.
   *
   * The audit trail records both. Referer is not used: browsers strip it on
   * same-origin navigations and it says nothing about client-side routing,
   * which is how this app moves between pages. */
  if (typeof window !== 'undefined') {
    headers['X-Current-Page'] = window.location.pathname;
    if (previousPagePath) headers['X-Previous-Page'] = previousPagePath;
  }

  if (options.body !== undefined && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  if (!options.anonymous) {
    const token = tokenStore.getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;

  try {
    response = await fetch(buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      headers,
      signal: options.signal,
      body:
        options.body === undefined
          ? undefined
          : options.body instanceof FormData
            ? options.body
            : JSON.stringify(options.body),
    });
  } catch (caught) {
    recordApiCall(options.method ?? 'GET', path, 0, elapsed());
    logActivity('api', `${options.method ?? 'GET'} ${path.split('?')[0]}`, { ok: false, detail: 'server not reached', ms: elapsed() });
    /* A failed fetch is the network, not the server. Saying so is more useful
       than a generic error, because the fix is different. */
    throw new HttpError({
      status: 0,
      code: 'network_unreachable',
      message:
        currentLanguage === 'ar'
          ? 'تعذّر الوصول إلى الخادم. تحقّق من الاتصال.'
          : 'Could not reach the server. Check your connection.',
    });
  }

  recordApiCall(options.method ?? 'GET', path, response.status, elapsed());
  rememberClient(path, response);

  /* An expired token is worth one silent retry. A second 401 after a fresh
     token means the session is genuinely gone. */
  if (response.status === 401 && retry && !options.anonymous) {
    const refreshed = await refreshSession();
    if (refreshed) return send<T>(path, options, false);

    tokenStore.clear();
    window.dispatchEvent(new CustomEvent('nazad:session-expired'));
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null; /* a proxy error page, not JSON */
  }

  if (!response.ok) {
    const error = payload as ApiErrorBody | null;

    /* The server and this app no longer speak the same API major: say so everywhere, keep local data. */
    if (response.status === 426 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('nazad:api-mismatch', { detail: { code: error?.code, message: currentLanguage === 'ar' ? error?.messageAr : error?.messageEn } }));
    }

    /* The rate limiter answers with an empty body: say what happened instead of "something went wrong". */
    if (response.status === 429 && !error?.code) {
      throw new HttpError({
        status: 429,
        code: 'too_many_requests',
        message:
          currentLanguage === 'ar'
            ? 'محاولات كثيرة خلال وقت قصير. انتظر دقيقة ثم حاول مرة أخرى.'
            : 'Too many attempts in a short time. Wait a minute and try again.',
      });
    }

    /* The device's activity log: which call failed and why (a 401 here is a session that ended). */
    logActivity('api', `${options.method ?? 'GET'} ${path.split('?')[0]} → ${response.status}`, { ok: false, detail: error?.code ? `${error.code}: ${error.messageEn ?? ''}` : undefined, ms: elapsed() });

    /* The plan does not allow this (402): the shell shows why and where to upgrade. */
    if (response.status === 402) notifyPlanBlock(payload);

    throw new HttpError({
      status: response.status,
      code: error?.code ?? 'unknown_error',
      /* The API sends both languages; pick the one on screen. */
      message:
        (currentLanguage === 'ar' ? error?.messageAr : error?.messageEn) ??
        (currentLanguage === 'ar' ? 'حدث خطأ ما.' : 'Something went wrong.'),
      /* Field messages too, in the language on screen when the API sends both. */
      fieldErrors: (currentLanguage === 'ar' ? error?.fieldErrorsAr : undefined) ?? error?.fieldErrors,
    }, payload);
  }

  return payload as T;
}

/** A file from the API (an Excel report): signed in like any other call, returned as a Blob. */
async function fetchBlob(path: string): Promise<Blob> {
  assertNetworkAllowed('GET', path);
  const headers: Record<string, string> = { Accept: '*/*', 'Accept-Language': currentLanguage, 'X-Api-Major': String(API_MAJOR), 'X-Device-Id': deviceId(), ...clientHeaders(path) };
  const token = tokenStore.getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(buildUrl(path), { headers });
  if (!response.ok) throw new HttpError({ status: response.status, code: 'download_failed', message: currentLanguage === 'ar' ? 'تعذر التنزيل.' : 'The download failed.' });
  return response.blob();
}

/** A POST that answers with a file (a report PDF or Excel): the file and the name the server gave it. */
async function postBlob(path: string, body: unknown): Promise<{ blob: Blob; name: string }> {
  assertNetworkAllowed('POST', path);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: '*/*', 'Accept-Language': currentLanguage, 'X-Api-Major': String(API_MAJOR), 'X-Device-Id': deviceId(), ...clientHeaders(path) };
  const send = () => {
    const token = tokenStore.getAccessToken();
    return fetch(buildUrl(path), { method: 'POST', headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers, body: JSON.stringify(body) });
  };
  let response = await send();
  if (response.status === 401 && (await refreshSession())) response = await send();
  if (!response.ok) {
    let error: ApiErrorBody | null = null;
    try { error = (await response.json()) as ApiErrorBody; } catch { /* not JSON */ }
    throw new HttpError({
      status: response.status,
      code: error?.code ?? 'download_failed',
      message: (currentLanguage === 'ar' ? error?.messageAr : error?.messageEn) ?? (currentLanguage === 'ar' ? 'تعذر إنشاء الملف.' : 'The file could not be made.'),
    }, error);
  }
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const raw = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? 'report';
  return { blob: await response.blob(), name: decodeURIComponent(raw) };
}

export const api = {
  blob: fetchBlob,
  postBlob,

  get: <T>(path: string, options: Omit<ApiRequestOptions, 'method' | 'body'> = {}) =>
    send<T>(path, { ...options, method: 'GET' }, true),

  post: <T>(path: string, body?: unknown, options: ApiRequestOptions = {}) =>
    send<T>(path, { ...options, method: 'POST', body }, true),

  put: <T>(path: string, body?: unknown, options: ApiRequestOptions = {}) =>
    send<T>(path, { ...options, method: 'PUT', body }, true),

  patch: <T>(path: string, body?: unknown, options: ApiRequestOptions = {}) =>
    send<T>(path, { ...options, method: 'PATCH', body }, true),

  delete: <T>(path: string, options: ApiRequestOptions = {}) =>
    send<T>(path, { ...options, method: 'DELETE' }, true),
};
