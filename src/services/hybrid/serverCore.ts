import { pendingSales } from './outbox';
import { hybridSpace } from './clientSpace';
import { api } from '@/services/apiClient';
import { HttpError } from '@/services/http';
import { invalidate } from '@/services/dataVersion';
import { activateTenant, patchSlice, restoreSlices, snapshotSlices } from '@/services/mock/db';
import type { CatalogItem, Category } from '@/types/catalog';
import type { CashMovement, RestaurantSession, SessionAuditEntry } from '@/types/restaurantSession';
import type { Sale, SaleLine } from '@/types/sales';

/**
 * Hybrid mode: the server is the source of truth for the catalog, restaurant sessions and sales.
 *
 * Each of these keeps its full business logic in the front end (totals, combos, options, rule checks). An operation
 * runs locally first as a pre-check, is then committed by the server (which applies its own rules, assigns the real
 * numbers and the ZATCA stamp inside one transaction), and the local copy is replaced with what the server holds. If
 * the server refuses, the local change is rolled back. Reads refresh from the server first, so every device (web,
 * phone, a second till) sees the same day, the same orders and the same numbers.
 */

const FRESH_MS = { catalog: 30_000, sessions: 2_000, sales: 3_000, kitchen: 2_000 } as const;
const lastSync: Record<keyof typeof FRESH_MS, number> = { catalog: 0, sessions: 0, sales: 0, kitchen: 0 };
const inFlight: Partial<Record<keyof typeof FRESH_MS, Promise<void>>> = {};

function fresh(kind: keyof typeof FRESH_MS, force: boolean): boolean {
  return !force && Date.now() - lastSync[kind] < FRESH_MS[kind];
}

/** The next read of every area goes to the server, whatever the cache age (the Refresh button). */
export function forceNextSync(): void {
  lastSync.catalog = 0;
  lastSync.sessions = 0;
  lastSync.sales = 0;
  lastSync.kitchen = 0;
  lastFullSales = 0;
}

/** One request at a time per area; concurrent callers share it. */
function once(kind: keyof typeof FRESH_MS, work: () => Promise<void>): Promise<void> {
  const running = inFlight[kind];
  if (running) return running;
  const next = work()
    .then(() => {
      lastSync[kind] = Date.now();
    })
    .finally(() => {
      delete inFlight[kind];
    });
  inFlight[kind] = next;
  return next;
}

/** Make sure the browser database of the hybrid business is the one loaded. */
export function ensureHybridTenant(): void {
  activateTenant(hybridSpace());
}

/* -------------------------------------------------------------------- catalog */

interface Page<T> {
  items: T[];
  totalCount: number;
}

/**
 * Every page of a list, up to `maxPages`. The server caps each page (200 rows before v1.19, 2000 for sales and catalog
 * since); asking once for 2000 and taking the answer as the whole list silently dropped everything past the cap — a
 * shop with more than 200 sales in 90 days (or 200 products) had an incomplete list on every device.
 */
async function allPages<T>(path: string, query: Record<string, string | number | boolean | undefined>, maxPages = 25): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let total = Infinity;
  for (let page = 1; page <= maxPages && items.length < total; page++) {
    const res = await api.get<Page<T>>(path, { query: { ...query, page, pageSize: 2000 } });
    total = res.totalCount ?? res.items.length;
    items.push(...res.items);
    if (res.items.length === 0) break;
  }
  return { items, complete: items.length >= total };
}

export function syncCatalog(force = false): Promise<void> {
  if (fresh('catalog', force)) return Promise.resolve();
  return once('catalog', async () => {
    const [items, categories] = await Promise.all([
      allPages<CatalogItem>('/api/catalog/items', { activeOnly: false }),
      api.get<Category[]>('/api/catalog/categories', { query: { activeOnly: false } }),
    ]);
    patchSlice<{ items: CatalogItem[]; categories: Category[]; branchStock: Record<string, Record<string, number>> }>(
      'catalog',
      (current) => ({
        ...current,
        items: items.items,
        categories: categories.length > 0 ? categories : current.categories,
        /* Stock now comes from the server, as one figure per item. */
        branchStock: {},
      }),
    );
  });
}

/** A record the server already has: its id is the server's number. A new one still has this device's text id. */
const onServer = (id: string) => /^\d+$/.test(id);

/* New items and categories are created with POST (the server gives the number); only existing ones are PUT. Every new
   product used to be PUT to /items/itm_… and the server, whose ids are numbers, answered 404: no product could be
   added from POS main in hybrid mode. */
export async function saveCatalogItem(item: CatalogItem): Promise<CatalogItem> {
  const saved = onServer(item.id)
    ? await api.put<CatalogItem>(`/api/catalog/items/${encodeURIComponent(item.id)}`, item)
    : await api.post<CatalogItem>('/api/catalog/items', item);
  await syncCatalog(true);
  return saved;
}

/** Remove a never-used item on the server (it refuses, with the reason, anything that is history). */
export async function removeCatalogItem(id: string): Promise<void> {
  await api.delete(`/api/catalog/items/${encodeURIComponent(id)}`);
}

export async function saveCategory(category: Category): Promise<Category> {
  const saved = onServer(category.id)
    ? await api.put<Category>(`/api/catalog/categories/${encodeURIComponent(category.id)}`, category)
    : await api.post<Category>('/api/catalog/categories', category);
  await syncCatalog(true);
  return saved ?? category;
}

/* -------------------------------------------------------------- sessions */

interface SessionState {
  sessions: RestaurantSession[];
  movements: CashMovement[];
  audit: SessionAuditEntry[];
}

export function syncSessions(force = false): Promise<void> {
  if (fresh('sessions', force)) return Promise.resolve();
  return once('sessions', async () => {
    const state = await api.get<SessionState>('/api/restaurant-sessions/state', { query: { days: 60 } });
    patchSlice<SessionState & { sequence: number }>('restaurantSessions', (current) => ({
      ...current,
      sessions: state.sessions,
      movements: state.movements,
      audit: state.audit,
    }));
  });
}

/* ------------------------------------------------------------------ sales */

/** V119 (found in testing): a return stored with only its total gets its net and VAT from its own VAT, else from the
    sale's own ratio. Read-side only — the stored return is not changed. */
export function completeNote<N extends Record<string, unknown>>(n: N, sale?: { totalH: number; taxH: number } | null): N {
  if (n.subtotalH != null && Number.isFinite(Number(n.subtotalH))) return n;
  const total = Number(n.totalH) || 0;
  const tax = n.taxH != null && Number.isFinite(Number(n.taxH)) ? Number(n.taxH)
    : sale && sale.totalH ? Math.round(total * (sale.taxH / sale.totalH)) : 0;
  return { ...n, subtotalH: total - tax, taxH: tax, lines: (n.lines as unknown[]) ?? [] };
}

/* The full 90 days is loaded when the app starts, on Refresh and every 5 minutes; in between (every few seconds) only
   the newest page is fetched and merged by id, so a busy shop is not re-downloaded all day. */
const FULL_SALES_MS = 5 * 60_000;
let lastFullSales = 0;

export function syncSales(force = false): Promise<void> {
  if (fresh('sales', force)) return Promise.resolve();
  return once('sales', async () => {
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const full = force || Date.now() - lastFullSales > FULL_SALES_MS;
    const [fetched, notes] = await Promise.all([
      full
        ? allPages<Sale>('/api/sales', { from: since })
        : api.get<Page<Sale>>('/api/sales', { query: { page: 1, pageSize: 2000, from: since } }).then((res) => ({ items: res.items, complete: false })),
      api.get<unknown[]>('/api/sales/credit-notes', { query: { from: since } }),
    ]);
    if (full) lastFullSales = Date.now();
    /* A sale whose stored document is incomplete (an imported or hand-made row) must not take a whole screen down:
       every screen reads lines, payments and totals, so those always exist. */
    const fresh_ = fetched.items.filter((x) => x && typeof x === 'object' && (x as Partial<Sale>).id).map((x) => ({
      ...x, lines: x.lines ?? [], payments: x.payments ?? [],
    }));
    patchSlice<{ sales: Sale[]; creditNotes: unknown[] }>('sales', (current) => {
      /* Between full loads, keep the older sales already here and replace only what came back. */
      const got = new Set(fresh_.map((y) => String(y.id)));
      const onServerBefore = full ? [] : (current.sales ?? []).filter((x) => /^\d+$/.test(String(x.id)) && !got.has(String(x.id)));
      const sales = [...fresh_, ...onServerBefore].sort((a, b) => String(b.soldAt).localeCompare(String(a.soldAt)));
      /* Orders still waiting on this device stay in the list (marked pending) until the server has them. */
      const keys = new Set(sales.map((x) => (x as Sale & { idempotencyKey?: string }).idempotencyKey).filter(Boolean));
      const waiting = pendingSales().filter((p) => !keys.has((p as Sale & { idempotencyKey?: string }).idempotencyKey));
      /* A return made outside this screen (the app, the API) may be stored with only its total. Work out the net and
         the VAT from its own VAT, else from the sale's own ratio, so no screen ever sums a missing value (it turned
         the dashboard's gross profit into NaN). Read-side only: the stored return is not changed. */
      const byId = new Map(sales.map((x) => [String(x.id), x]));
      const creditNotes = (notes as Record<string, unknown>[]).map((n) => completeNote(n, byId.get(String(n.saleId))));
      return { ...current, sales: [...waiting, ...sales], creditNotes };
    });
  });
}

/** What each line takes from stock: a combo takes its parts, a plain item takes itself. */
export function stockMoves(lines: SaleLine[]): { itemId: string; quantity: number }[] {
  const moves: { itemId: string; quantity: number }[] = [];
  for (const line of lines) {
    if (line.components && line.components.length > 0) {
      for (const part of line.components) moves.push({ itemId: part.itemId, quantity: part.quantity * line.quantity });
    } else {
      moves.push({ itemId: line.itemId, quantity: line.quantity });
    }
  }
  return moves;
}

/* --------------------------------------------------------- server-backed op */

/** Server error codes as the screens know them. */
const CODE_MAP: Record<string, string> = {
  restaurant_closed: 'RESTAURANT_CLOSED',
  already_open: 'SESSION_ALREADY_OPEN',
  session_closed: 'SESSION_CLOSED',
  reason_required: 'DISCREPANCY_REASON_REQUIRED',
  another_open: 'SESSION_ALREADY_OPEN',
};

function translate(error: unknown): unknown {
  if (error instanceof HttpError && CODE_MAP[error.code]) {
    return new HttpError({ status: error.status, code: CODE_MAP[error.code], message: error.message, fieldErrors: error.fieldErrors });
  }
  return error;
}

/**
 * Run the local operation as a pre-check, commit it on the server, then refresh from the server.
 * Any failure after the local step rolls the browser database back to how it was.
 */
export async function serverBacked<L, S>(
  local: () => Promise<L>,
  server: (localResult: L) => Promise<S>,
  refresh: () => Promise<void>,
  /** false: return as soon as the server confirmed, and refresh in the background (the till must not wait). */
  awaitRefresh = true,
): Promise<S> {
  const before = snapshotSlices();
  let localResult: L;
  try {
    localResult = await local();
  } catch (error) {
    restoreSlices(before);
    throw error;
  }
  try {
    const result = await server(localResult);
    /* Once the server has the real record (its numbers, its id), tell every screen to redraw from it. Without this a
       freshly opened day kept showing the closed day's totals until a page reload. */
    if (awaitRefresh) {
      await refresh();
      invalidate('sessions', 'sales');
    } else {
      void refresh()
        .then(() => invalidate('sessions', 'sales'))
        .catch(() => undefined);
    }
    return result;
  } catch (error) {
    restoreSlices(before);
    /* Every screen redraws from the restored data: a refused close must never leave "CLOSED" on the dashboard. */
    invalidate('sales', 'catalog');
    /* The server may know something this device did not (another till opened the day): show the truth. */
    void refresh()
      .then(() => invalidate('sales', 'catalog'))
      .catch(() => undefined);
    throw translate(error);
  }
}

/* ---------------------------------------------------------------- kitchen */

interface Ticket {
  id: string;
  orderNumber: string;
  status: string;
}

/** Kitchen tickets from the server: the same board on the kitchen screen, the collection screen and every phone. */
export function syncKitchen(force = false): Promise<void> {
  if (fresh('kitchen', force)) return Promise.resolve();
  return once('kitchen', async () => {
    const tickets = await api.get<Ticket[]>('/api/kitchen/tickets', { query: { hours: 48 } });
    /* Tickets of orders taken offline (number P-…) are not on the server yet: keep them until the order is sent. */
    patchSlice<{ orders: Ticket[] }>('kitchen', (current) => ({
      ...current,
      orders: [...(current.orders ?? []).filter((t) => isPendingNumber(t.orderNumber)), ...tickets],
    }));
  });
}

/** The temporary number of an order taken offline (the server gives the real one when it is sent). */
export const isPendingNumber = (n: string | null | undefined) => typeof n === 'string' && n.startsWith('P-');

/** Send every ticket the local operation created or changed. */
export async function pushChangedTickets(before: Ticket[], after: Ticket[]): Promise<void> {
  const old = new Map(before.map((t) => [t.orderNumber, JSON.stringify(t)]));
  const changed = after.filter((t) => old.get(t.orderNumber) !== JSON.stringify(t));
  for (const ticket of changed) {
    if (!/^\d+$/.test(ticket.orderNumber)) continue; // only orders the server numbered
    await api.put(`/api/kitchen/tickets/${ticket.orderNumber}`, ticket);
  }
}
