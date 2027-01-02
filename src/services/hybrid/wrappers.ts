import { ledgerService } from '@/services/ledgerService';
import { commissionService } from '@/services/payrollService';
import { api } from '@/services/apiClient';
import type { CatalogItem, Category } from '@/types/catalog';
import type { RestaurantSession, CashMovement } from '@/types/restaurantSession';
import type { Sale } from '@/types/sales';
import {
  pushChangedTickets,
  saveCatalogItem,
  removeCatalogItem,
  saveCategory,
  serverBacked,
  stockMoves,
  syncCatalog,
  syncKitchen,
  syncSales,
  syncSessions,
} from './serverCore';
import { enqueue, isUnreachable, outboxStatus, setAfterSend } from './outbox';
import { invalidate } from '@/services/dataVersion';
import { deviceSource } from '@/lib/deviceInfo';
import { patchSlice } from '@/services/mock/db';

/* The service types are taken from the objects passed in, so this file never imports the services themselves. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyService = Record<string, any>;

function refreshingReads<T extends AnyService>(base: T, names: (keyof T)[], refresh: () => Promise<unknown>): Partial<T> {
  const out: Partial<T> = {};
  for (const name of names) {
    const original = base[name];
    if (typeof original !== 'function') continue;
    out[name] = (async (...args: unknown[]) => {
      /* No connection: show what this device has instead of an error (an offline till still lists its sales). */
      try {
        await refresh();
      } catch (error) {
        if (!isUnreachable(error)) throw error;
      }
      return original.apply(base, args);
    }) as T[keyof T];
  }
  return out;
}

/* ------------------------------------------------------- restaurant sessions */

export function hybridSessions<T extends AnyService>(base: T): T {
  const both = () => Promise.all([syncSessions(), syncSales()]);
  return {
    ...base,
    ...refreshingReads(base, ['status', 'current', 'latest', 'get', 'summary', 'movements', 'auditLog', 'closingPreview', 'history'], both),

    async open(input: any, actor: any): Promise<RestaurantSession> {
      await syncSessions(true);
      return serverBacked(
        () => base.open(input, actor),
        () => api.post<RestaurantSession>('/api/restaurant-sessions/open', {
          branchId: input.branchId, registerId: input.registerId, openingBalanceH: input.openingBalanceH,
          openingNotes: input.notes ?? '', businessDate: input.businessDate, openedBy: actor?.name, idempotencyKey: input.idempotencyKey,
        }),
        () => syncSessions(true),
      );
    },

    async addMovement(input: any, actor: any): Promise<CashMovement> {
      await syncSessions(true);
      return serverBacked(
        () => base.addMovement(input, actor),
        () => api.post<CashMovement>(`/api/restaurant-sessions/${encodeURIComponent(input.sessionId)}/cash-movements`, {
          type: input.type, amountH: input.amountH, description: input.description, createdBy: actor?.name,
        }),
        () => syncSessions(true),
      );
    },

    async customerCash(input: any, actorName: string): Promise<CashMovement> {
      await syncSessions(true);
      return serverBacked(
        () => base.customerCash(input, actorName),
        () => api.post<CashMovement>(`/api/restaurant-sessions/${encodeURIComponent(input.sessionId)}/customer-cash`, {
          receipt: input.receipt, amountH: input.amountH, direction: input.direction, customer: input.customer, createdBy: actorName,
        }),
        () => syncSessions(true),
      );
    },

    /* One source of truth for the drawer: the server's own expected cash (sales, returns, cancels, movements). */
    async summary(id: string): Promise<any> {
      await both();
      const local: any = await base.summary(id);
      if (!local || local.cash === undefined || !/^\d+$/.test(String(id))) return local;
      try {
        const server = await api.get<Record<string, number>>(`/api/restaurant-sessions/${encodeURIComponent(id)}/closing-preview`);
        return { ...local, cash: { ...local.cash, ...server } };
      } catch {
        return local;
      }
    },

    async closingPreview(id: string): Promise<any> {
      await both();
      const local: any = await base.closingPreview(id);
      if (!local?.summary?.cash || !/^\d+$/.test(String(id))) return local;
      try {
        const server = await api.get<Record<string, number>>(`/api/restaurant-sessions/${encodeURIComponent(id)}/closing-preview`);
        return { ...local, summary: { ...local.summary, cash: { ...local.summary.cash, ...server } } };
      } catch {
        return local;
      }
    },

    async close(input: any, actor: any): Promise<RestaurantSession> {
      await Promise.all([syncSessions(true), syncSales(true)]);
      return serverBacked(
        () => base.close(input, actor) as Promise<RestaurantSession>,
        (closed) => api.post<RestaurantSession>(`/api/restaurant-sessions/${encodeURIComponent(input.sessionId)}/close`, {
          actualClosingH: input.actualClosingH, closingNotes: input.closingNotes, discrepancyReason: input.discrepancyReason,
          closedBy: actor?.name, summary: closed.summary ?? null,
        }),
        () => syncSessions(true),
      );
    },

    async reopen(id: string, reason: string, actor: any): Promise<RestaurantSession> {
      await syncSessions(true);
      return serverBacked(
        () => base.reopen(id, reason, actor),
        () => api.post<RestaurantSession>(`/api/restaurant-sessions/${encodeURIComponent(id)}/reopen`, { reason, reopenedBy: actor?.name }),
        () => syncSessions(true),
      );
    },
  } as T;
}

/* ------------------------------------------------------------------- sales */

export function hybridSales<T extends AnyService>(base: T): T {
  setAfterSend(async () => { await Promise.all([syncSales(true), syncSessions(true)]); void syncCatalog(true).catch(() => undefined); });
  return {
    ...base,
    ...refreshingReads(base, ['list', 'get', 'recent', 'todaySummary', 'analytics'], () => syncSales()),

    async commit(input: any): Promise<Sale> {
      const key = input.idempotencyKey ?? globalThis.crypto?.randomUUID?.() ?? `sal-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      /* Offline: keep the sale on this device and send it when the server answers (see outbox.ts). */
      const offline = async (): Promise<Sale> => {
        const local = (await base.commit({ ...input, idempotencyKey: key })) as Sale;
        /* A temporary number that can never look like a server invoice number (P-…): the kitchen ticket and the
           lists use it until the server gives the real number. */
        const temp = `P-${String(Date.now()).slice(-6)}`;
        const pending: Sale = { ...local, invoiceNumber: temp, pendingSync: true, offlineAt: new Date().toISOString(), source: deviceSource() };
        patchSlice<{ sales: Sale[] }>('sales', (current) => ({ ...current, sales: (current.sales ?? []).map((x) => (x.id === local.id ? pending : x)) }));
        enqueue(pending, key, stockMoves(local.lines));
        invalidate('sales');
        return pending;
      };
      /* Already known to be offline, or older orders still waiting: queue behind them, so orders reach the server in
         the order they were taken. */
      if ((typeof navigator !== 'undefined' && navigator.onLine === false) || outboxStatus().waiting > 0 || outboxStatus().blocked) return offline();
      try {
        await syncSessions(true);
      } catch (error) {
        if (isUnreachable(error)) return offline();
        throw error;
      }
      try {
        return await serverBacked(
          () => base.commit({ ...input, idempotencyKey: key }) as Promise<Sale>,
          /* Where the order was taken (web or app, which device and versions) travels with it. */
          (local) => api.post<Sale>('/api/sales', { sale: { ...local, source: deviceSource() }, idempotencyKey: key, stockMovements: stockMoves(local.lines) })
            .then((server) => {
              ledgerService.relabel('sale', local.invoiceNumber, server?.invoiceNumber, local.id, server?.id);
              commissionService.relabelSale(local.id, server?.id, server?.invoiceNumber);
              return server;
            }),
          async () => {
            await Promise.all([syncSales(true), syncSessions(true)]);
            void syncCatalog(true).catch(() => undefined);
          },
          /* The sale is committed: show the done screen now, lists catch up in the background. */
          false,
        );
      } catch (error) {
        /* The connection dropped during the sale: the server never saw it (or saw it once: the same key is sent
           again, and the server returns the first sale instead of a second one). */
        if (isUnreachable(error)) return offline();
        throw error;
      }
    },

    async voidSale(id: string, reason: string, actor: string, code?: string, replacedByInvoice?: string, options?: { restock?: boolean }): Promise<Sale> {
      await syncSales(true);
      return serverBacked(
        () => base.voidSale(id, reason, actor, code, replacedByInvoice, options) as Promise<Sale>,
        () => api.post<Sale>(`/api/sales/${encodeURIComponent(id)}/void`, { reason, code, voidedBy: actor, replacedByInvoice, restock: options?.restock !== false }),
        async () => {
          await syncSales(true);
          void syncCatalog(true).catch(() => undefined);
        },
      );
    },

  } as T;
}

/* ----------------------------------------------------------------- returns */

/** Returns (credit notes) are committed by the server: number 500001+, cash refund in the open day, stock back. */
export function hybridReturns<T extends AnyService>(base: T): T {
  return {
    ...base,
    ...refreshingReads(base, ['notesFor', 'remaining'], () => syncSales()),
    async issue(input: any): Promise<any> {
      await syncSales(true);
      const key = globalThis.crypto?.randomUUID?.() ?? `crn-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return serverBacked(
        () => base.issue(input),
        (local: any) => api.post<any>(`/api/sales/${encodeURIComponent(input.saleId)}/returns`, { note: local, idempotencyKey: key })
          .then((server: any) => { ledgerService.relabel('return', local?.noteNumber, server?.noteNumber ?? server?.note?.noteNumber, local?.id, server?.id ?? server?.note?.id); return server; }),
        async () => {
          await syncSales(true);
          void syncCatalog(true).catch(() => undefined);
        },
      );
    },
  } as T;
}

/* ----------------------------------------------------------------- catalog */

export function hybridCatalog<T extends AnyService>(base: T): T {
  const pushItem = (local: CatalogItem) => saveCatalogItem(local);
  const write = (name: string) => async (...args: unknown[]) => {
    await syncCatalog();
    return serverBacked(() => base[name](...args) as Promise<CatalogItem>, pushItem, () => syncCatalog(true));
  };
  return {
    ...base,
    ...refreshingReads(base, ['list', 'get', 'posItems', 'lowStock', 'summary'], () => syncCatalog()),
    create: write('create'),
    update: write('update'),
    activate: write('activate'),
    deactivate: write('deactivate'),
    /* NQA-07: the server decides (it knows every invoice and stock movement), then the local copy follows. */
    async remove(id: string): Promise<void> {
      await syncCatalog();
      if (/^\d+$/.test(id)) await removeCatalogItem(id);
      await (base.remove as (x: string) => Promise<void>)(id).catch(() => undefined);
      await syncCatalog(true);
    },
    setCost: write('setCost'),
    /* adjustStock is NOT pushed: during a sale the local inventory step calls it, and pushing that local figure
       overwrote the server's stock (60 became -1). Sales move stock on the server, inside the sale transaction; the
       next catalog sync shows the server's figure. Stock-screen adjustments move to the server with the inventory slice. */
  } as T;
}

export function hybridCategories<T extends AnyService>(base: T): T {
  return {
    ...base,
    ...refreshingReads(base, ['list', 'usage'], () => syncCatalog()),
    async create(input: unknown): Promise<Category> {
      await syncCatalog();
      return serverBacked(() => base.create(input) as Promise<Category>, (local) => saveCategory(local), () => syncCatalog(true));
    },
  } as T;
}

/* ----------------------------------------------------------------- kitchen */

/** Kitchen and collection boards shared through the server; the ticket logic itself stays here. */
export function hybridKitchen<T extends AnyService>(base: T, tickets: () => { orderNumber: string; id: string; status: string }[]): T {
  /* A new ticket needs no fresh download first, and nobody needs to wait for the board to refresh after it. */
  const write = (name: string, fresh = true) => async (...args: unknown[]) => {
    if (fresh) await syncKitchen(true);
    const before = structuredClone(tickets());
    return serverBacked(
      () => base[name](...args),
      async (result) => {
        await pushChangedTickets(before, tickets());
        return result;
      },
      () => syncKitchen(true),
      fresh,
    );
  };
  return {
    ...base,
    ...refreshingReads(base, ['list', 'forOrder', 'hasStarted'], () => syncKitchen()),
    setStatus: write('setStatus'),
    restore: write('restore'),
    setItemProgress: write('setItemProgress'),
    cancelForOrder: write('cancelForOrder'),
    createFromSale: write('createFromSale', false),
  } as T;
}
