import { api } from '@/services/apiClient';
import { HttpError } from '@/services/http';
import { invalidate } from '@/services/dataVersion';
import { captureSlice, patchSlice, registerSlice } from '@/services/mock/db';
import { API_MAJOR } from '@/config/apiContract';
import type { Sale } from '@/types/sales';

/**
 * Orders taken with no connection.
 *
 * Strategy (what is safest for a till that is often offline):
 * - A sale the server cannot be reached for is kept on this device, in order, with the idempotency key it was made
 *   with. The cashier is never blocked: the order completes, prints as "pending", and the next one can start.
 * - When the server answers again (the browser says "online", every 20 s while anything waits, or Sync now), the
 *   queue is sent oldest first. The server gives each its real invoice and order numbers; the same key sent twice
 *   returns the first sale, so a retry after a dropped answer never makes a duplicate.
 * - A sale the server refuses (for example the day was closed meanwhile) is kept and marked "needs attention" with
 *   the server's reason. It is never dropped silently.
 * - If the server speaks a different API major (426), sending stops and the queue is kept until the app or server
 *   is updated.
 * The queue lives in this business's local data (one per business), so it survives a restart and a sign-out.
 */

export interface OutboxItem {
  key: string;
  sale: Sale;
  stockMovements: { itemId: string; quantity: number }[];
  at: string;
  apiMajor: number;
  attempts: number;
  status: 'waiting' | 'failed';
  error?: string;
}

interface OutboxState { items: OutboxItem[] }
type Status = { waiting: number; failed: number; syncing: boolean; blocked: string | null; lastSentAt: string | null };

let items: OutboxItem[] = [];
let syncing = false;
let blocked: string | null = null;
let lastSentAt: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let onlineListener: (() => void) | null = null;
const listeners = new Set<(s: Status) => void>();
let afterSend: (() => Promise<void>) | null = null;

registerSlice<OutboxState>('outbox', {
  capture: () => ({ items }),
  restore: (s) => { items = Array.isArray(s?.items) ? s.items : []; emit(); },
  seed: () => { items = []; },
});

function save(next: OutboxItem[]) {
  patchSlice<OutboxState>('outbox', () => ({ items: next }));
  items = next;
  emit();
}

export function outboxStatus(): Status {
  return { waiting: items.filter((i) => i.status === 'waiting').length, failed: items.filter((i) => i.status === 'failed').length, syncing, blocked, lastSentAt };
}

export function outboxItems(): OutboxItem[] {
  return items;
}

export function onOutbox(f: (s: Status) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function emit() {
  const s = outboxStatus();
  listeners.forEach((f) => f(s));
}

/** No network, or the server/proxy is down: keep and retry. Anything else is the server's answer. */
export function isUnreachable(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  return status === 0 || status === 502 || status === 503 || status === 504;
}

/** Keep a sale for later. The caller has already saved it locally (it shows in lists as pending). */
export function enqueue(sale: Sale, key: string, stockMovements: OutboxItem['stockMovements']): void {
  const current = (captureSlice('outbox') as OutboxState | undefined)?.items ?? items;
  if (current.some((i) => i.key === key)) return;
  save([...current, { key, sale, stockMovements, at: new Date().toISOString(), apiMajor: API_MAJOR, attempts: 0, status: 'waiting' }]);
}

/** Sales still on this device, for lists (they disappear once the server has them). */
export function pendingSales(): Sale[] {
  return items.map((i) => ({ ...i.sale, pendingSync: true }));
}

/** Send what waits, oldest first. Stops at the first "no connection"; a refused sale is marked and skipped. */
export async function flushOutbox(): Promise<void> {
  if (syncing || blocked || !items.some((i) => i.status === 'waiting')) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  syncing = true;
  emit();
  let sent = 0;
  try {
    for (const item of [...items]) {
      if (item.status !== 'waiting') continue;
      try {
        /* The pending marker and the temporary number stay on this device; the server gives the real ones. */
        const { pendingSync: _p, ...sale } = item.sale;
        void _p;
        const saved = await api.post<Sale>('/api/sales', { sale, idempotencyKey: item.key, stockMovements: item.stockMovements });
        save(items.filter((i) => i.key !== item.key));
        /* The offline sale now has the server's id and number: its journal entry and commission follow (before, they
           kept the temporary P- number, so a later return found nothing to reverse). */
        const { ledgerService } = await import('@/services/ledgerService');
        const { commissionService } = await import('@/services/payrollService');
        ledgerService.relabel('sale', item.sale.invoiceNumber, saved?.invoiceNumber, item.sale.id, saved?.id);
        commissionService.relabelSale(item.sale.id, saved?.id, saved?.invoiceNumber);
        /* The kitchen ticket was made under the temporary number: give it the server's number and send it, so the
           kitchen and the order's status follow the real order (not "completed" by default). */
        await moveTicket(item.sale.invoiceNumber, saved?.invoiceNumber, saved?.orderNo).catch(() => undefined);
        sent++;
        lastSentAt = new Date().toISOString();
      } catch (error) {
        if (isUnreachable(error)) break;
        if (error instanceof HttpError && error.status === 426) { blocked = error.message; break; }
        if (error instanceof HttpError && error.status === 401) break; /* signed out: try after the next sign-in */
        save(items.map((i) => (i.key === item.key ? { ...i, attempts: i.attempts + 1, status: 'failed', error: (error as Error).message } : i)));
      }
    }
  } finally {
    syncing = false;
    emit();
  }
  if (sent > 0) {
    await afterSend?.().catch(() => undefined);
    invalidate('sales', 'sessions', 'catalog');
  }
}

async function moveTicket(temp: string, real: string | undefined, orderNo: number | undefined): Promise<void> {
  if (!real || !temp.startsWith('P-')) return;
  type T = { orderNumber: string; ticketNo?: number | null };
  const kitchen = captureSlice('kitchen') as { orders?: T[] } | undefined;
  const ticket = kitchen?.orders?.find((t) => t.orderNumber === temp);
  if (!ticket) return;
  const moved = { ...ticket, orderNumber: real, ticketNo: orderNo ?? ticket.ticketNo };
  patchSlice<{ orders: T[] }>('kitchen', (current) => ({ ...current, orders: (current.orders ?? []).map((t) => (t.orderNumber === temp ? moved : t)) }));
  await api.put(`/api/kitchen/tickets/${encodeURIComponent(real)}`, moved);
}

/** Try a refused sale again (after the reason was fixed, e.g. the day was reopened). */
export function retryFailed(): void {
  save(items.map((i) => (i.status === 'failed' ? { ...i, status: 'waiting' } : i)));
  void flushOutbox();
}

/** Remove a refused sale on purpose (the owner decided it should not be recorded). */
export function discardFailed(key: string): void {
  save(items.filter((i) => !(i.key === key && i.status === 'failed')));
}

export function setAfterSend(f: () => Promise<void>): void {
  afterSend = f;
}

export function startOutbox(): void {
  stopOutbox();
  blocked = null;
  onlineListener = () => void flushOutbox();
  window.addEventListener('online', onlineListener);
  window.addEventListener('nazad:api-mismatch', onMismatch as EventListener);
  /* Background sending only while something waits; nothing on screen reloads. */
  timer = setInterval(() => { if (items.some((i) => i.status === 'waiting')) void flushOutbox(); }, 20_000);
  void flushOutbox();
}

function onMismatch(event: CustomEvent<{ message?: string }>) {
  blocked = event.detail?.message ?? 'The app and the server need updating.';
  emit();
}

export function stopOutbox(): void {
  if (timer) clearInterval(timer);
  timer = null;
  if (onlineListener) window.removeEventListener('online', onlineListener);
  window.removeEventListener('nazad:api-mismatch', onMismatch as EventListener);
  onlineListener = null;
}
