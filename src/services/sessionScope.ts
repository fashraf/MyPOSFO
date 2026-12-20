import { useEffect, useState } from 'react';
import { invalidate } from './dataVersion';

/**
 * "This session" scope.
 *
 * When on (the default), the Dashboard, Sales, Kitchen, Collection and every Finance page show only the current
 * restaurant session: a new session starts from zero, and nothing from the last one (sales, cash differences, card
 * money, credit) carries over. When the restaurant is closed they show the session that was just closed. Switched off,
 * they show all history as before.
 *
 * Membership is decided by the session number the server stamped on each record (sale, cancel, credit note), never by
 * comparing clocks. Records without a stamp (expenses, payroll) fall inside the session's time window.
 */

export interface ScopeWindow {
  sessionId: string;
  number: string;
  status: 'open' | 'closed';
  /** ISO times; `end` is far in the future while the session is open. */
  start: string;
  end: string;
}

type Provider = (branchId: string | null | undefined) => ScopeWindow | null;

const KEY = 'pos.scope';
let provider: Provider | null = null;
let enabled = readEnabled();
const listeners = new Set<() => void>();

function readEnabled(): boolean {
  try {
    return typeof window === 'undefined' || window.localStorage.getItem(KEY) !== 'all';
  } catch {
    return true;
  }
}

type ReferenceProvider = (sessionId: string) => Set<string>;
let references: ReferenceProvider | null = null;

/** Set by the sales service: invoice and credit-note numbers that belong to a session (for ledger entries). */
export function setReferenceProvider(next: ReferenceProvider): void {
  references = next;
}

/** A ledger entry is in scope when its document belongs to the session, or (no document) its time does. */
export function entryInScope(sourceReference: string | undefined, postedAt: string, window: ScopeWindow | null): boolean {
  if (!window) return true;
  const refs = references?.(window.sessionId);
  if (sourceReference && refs?.has(sourceReference)) return true;
  if (sourceReference && /^\d+$/.test(sourceReference)) return false; // a numbered document of another session
  return inScopeTime(postedAt, window);
}

/** Set once by the restaurant session service, which owns the sessions. */
export function setScopeProvider(next: Provider): void {
  provider = next;
}

export function scopeEnabled(): boolean {
  return enabled;
}

export function setScopeEnabled(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  try {
    window.localStorage.setItem(KEY, on ? 'session' : 'all');
  } catch {
    /* Private mode: the choice lasts for this visit only. */
  }
  listeners.forEach((listener) => listener());
  invalidate('sales', 'expenses', 'ledger', 'customers');
}

/* Device QA 2.3.3 retest, issue 01: on a fresh install the sessions were not loaded yet, the provider found none,
   and "This session" fell back to all history (125 invoices instead of session 1002's 24). The window is now
   unknown until the sessions have been read from the server once: the pages show "loading" and filter to nothing
   rather than to everything. Offline with no copy at all → "unavailable". */
let loader: (() => Promise<void>) | null = null;
let state: 'ready' | 'loading' | 'unavailable' = 'ready';
let tried = 0;

/** Hybrid/API: how to read the sessions from the server. Until it has worked once, the window is unknown. */
export function setScopeLoader(next: () => Promise<void>): void {
  loader = next;
  state = 'loading';
  tried = 0;
}

function load(): void {
  if (!loader || Date.now() - tried < 5_000) return;
  tried = Date.now();
  void loader().then(
    () => { state = 'ready'; },
    () => { state = 'unavailable'; },
  ).finally(() => {
    listeners.forEach((listener) => listener());
    invalidate('sales', 'expenses', 'ledger', 'customers');
  });
}

/** Matches no record: used while the current session is not known yet. */
export const PENDING_SESSION = '\u0000pending';
const PENDING: ScopeWindow = { sessionId: PENDING_SESSION, number: '', status: 'open', start: '9999-12-31T23:59:59.999Z', end: '0000-01-01T00:00:00.000Z' };

/** 'off' = All history; 'loading' / 'unavailable' = This session, but which session is not known yet. */
export function scopeStatus(branchId?: string | null): 'off' | 'ready' | 'loading' | 'unavailable' {
  if (!enabled) return 'off';
  if (state === 'ready') return 'ready';
  /* Offline, a copy of the sessions on this device is better than nothing. */
  if (state === 'unavailable' && provider?.(branchId)) return 'ready';
  return state;
}

/** The window to filter by, or null for "all history" (scope off, or no session at all yet). */
export function scopeWindow(branchId?: string | null): ScopeWindow | null {
  if (!enabled || !provider) return null;
  if (state !== 'ready') {
    load();
    const status = scopeStatus(branchId);
    if (status !== 'ready') return PENDING;
  }
  return provider(branchId);
}

/** Try again now (the Refresh button). */
export function reloadScope(): void {
  if (!loader) return;
  tried = 0;
  if (state !== 'ready') state = 'loading';
  load();
}

/** Records stamped with a session, e.g. a sale (sessionId) or a credit note. */
export function inScope(sessionId: string | undefined | null, window: ScopeWindow | null): boolean {
  return !window || sessionId === window.sessionId;
}

/** Records with only a time (expenses, ledger lines without a stamped document). */
export function inScopeTime(at: string | undefined | null, window: ScopeWindow | null): boolean {
  if (!window) return true;
  if (!at) return false;
  const t = Date.parse(at);
  return t >= Date.parse(window.start) && t <= Date.parse(window.end);
}

/** React: re-render when the scope is switched. */
export function useScopeStatus(branchId?: string | null): ReturnType<typeof scopeStatus> {
  const [, tick] = useState(0);
  useEffect(() => {
    const listener = () => tick((n) => n + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  const status = scopeStatus(branchId);
  if (status === 'loading') load();
  return status;
}

export function useScopeEnabled(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(enabled);
  useEffect(() => {
    const listener = () => setOn(enabled);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return [on, setScopeEnabled];
}

/**
 * Kitchen tickets: in scope when their order (invoice) belongs to the session. Tickets for an order this device has
 * not seen yet fall back to time.
 */
export function ticketInScope(
  ticket: { orderNumber: string; createdAt: string },
  window: ScopeWindow | null,
  sessionInvoices: Set<string>,
  knownInvoices: Set<string>,
): boolean {
  if (!window) return true;
  if (sessionInvoices.has(ticket.orderNumber)) return true;
  if (knownInvoices.has(ticket.orderNumber)) return false;
  return inScopeTime(ticket.createdAt, window);
}
