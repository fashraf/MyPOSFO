import { allocateByWeight } from '@/lib/combo';
import { activeTax } from '@/types/tax';
import { USE_MOCKS } from '@/config/env';
import { newestInvoiceFirst } from '@/lib/orderSort';
import { inScope, scopeWindow, setReferenceProvider } from './sessionScope';
import { customerApi, salesApi } from './api';
import { invalidate } from './dataVersion';
import { num, toCustomer, toSale } from './mappers/saleMappers';
import type { SaleOrderType } from '@/types/sales';
import type { ListQuery, Paginated } from '@/types';
import type {
  CancelReasonCode,
  CreditNote,
  CustomerPayment,
  StatementEntry,
  CreditNoteLine,
  Customer,
  PaymentMethod,
  ReturnReason,
  Sale,
  SaleLine,
  SalePayment,
  RefundPart,
} from '@/types/sales';
import {
  refundAccount,
  refundableByMethod,
  refundParts,
  buildStatement,
  computeReturnTotals,
  computeTotals,
  taxSnapshot,
  remainingQuantities,
} from '@/types/sales';
import { HttpError } from './http';
import { inventoryService } from './inventoryService';
import { kitchenService } from './kitchenService';
import { ingredientService } from './ingredientService';
import { catalogService, registerItemUse } from './catalogService';
import { pointsFor } from './loyaltyService';
import { phoneOk } from '@/lib/validation';
import { credit, debit, ledgerService, wasteCostH } from './ledgerService';
import { reverseLines, type JournalLine } from '@/types/finance';
import { commissionService } from './payrollService';
import { seedFor } from './mock/seed';
import { registerSlice } from './mock/db';
import { generateHistory, type ZatcaChain } from './mock/history';
import { SAMPLE_ACTIVITY, SERVER_CORE } from '@/config/env';
import { hybridReturns, hybridSales } from './hybrid/wrappers';
import { companyService } from './companyService';
import { openSessionSync, requireOpenSession, takeOrderNumber } from './restaurantSessionService';
import { GENESIS_PIH, stampInvoice, uuidV4 } from '@/lib/zatca';
import type { ZatcaLogEntry } from '@/types/zatca';
import {
  compareBy,
  inBranch,
  delay,
  matches,
  nextId,
  notFound,
  paginate,
  timestamp,
  validationFailed,
} from './mock/store';

/**
 * Sales service.
 *
 * `commit` is the one write in the application that changes several things at
 * once: it creates the sale, moves stock, and bills a credit customer. In the
 * real backend that becomes a single transaction; here it is one method for the
 * same reason — no caller should be able to do half of it.
 */

let sales: Sale[] = [];
let customers: Customer[] = [];
let invoiceSequence = 100000;
let creditNotes: CreditNote[] = [];
let creditNoteSequence = 500000;
let paymentsStore: CustomerPayment[] = [];
let receiptSequence = 700000;
/** The ZATCA counter and hash chain. Never reset except by a full demo reset. */
let zatcaChain: ZatcaChain = { icv: 0, lastHash: GENESIS_PIH };

/** Read-only view for the restaurant session totals. Never mutate. */
/* Ledger entries carry the invoice or credit-note number; these say which session each number belongs to. */
setReferenceProvider((sessionId) => {
  const refs = new Set<string>();
  for (const sale of sales) {
    if (sale.sessionId === sessionId || sale.voidSessionId === sessionId) refs.add(sale.invoiceNumber);
  }
  for (const note of creditNotes) if (note.sessionId === sessionId) refs.add(note.noteNumber);
  return refs;
});

/** A sale counts in the scoped session when it was sold there (a cancel in a later session is that session's refund). */
function saleInScope(sale: Sale, branchId?: string | null): boolean {
  return inScope(sale.sessionId, scopeWindow(branchId ?? sale.branchId));
}

export function salesSnapshot(): { sales: Sale[]; creditNotes: CreditNote[] } {
  return { sales, creditNotes };
}

/* R3-05: sold on its own or inside a bundle (a part of a sold bundle is on the invoice too). */
registerItemUse((id) => (sales.some((s) => s.lines.some((l) => l.itemId === id || (l.components ?? []).some((c) => c.itemId === id))) ? 'sold' : null));

registerSlice('sales', {
  capture: () => ({
    sales, customers, invoiceSequence, creditNotes, creditNoteSequence, paymentsStore, receiptSequence, zatcaChain,
  }),
  restore: (snapshot: {
    sales: Sale[]; customers: Customer[]; invoiceSequence: number; creditNotes: CreditNote[];
    creditNoteSequence: number; paymentsStore: CustomerPayment[]; receiptSequence: number; zatcaChain: ZatcaChain;
  }) => {
    if (!Array.isArray(snapshot.sales) || !Array.isArray(snapshot.customers)) {
      throw new Error('sales snapshot is malformed');
    }
    sales = snapshot.sales;
    customers = snapshot.customers;
    invoiceSequence = snapshot.invoiceSequence ?? 100000;
    creditNotes = snapshot.creditNotes ?? [];
    creditNoteSequence = snapshot.creditNoteSequence ?? 500000;
    paymentsStore = snapshot.paymentsStore ?? [];
    receiptSequence = snapshot.receiptSequence ?? 700000;
    zatcaChain = snapshot.zatcaChain ?? { icv: 0, lastHash: GENESIS_PIH };
  },
  seed: (tenantId) => {
    const seed = seedFor(tenantId);
    const history = SAMPLE_ACTIVITY
      ? generateHistory(tenantId, seed)
      : { sales: [], invoiceSequence: 0, chain: { icv: 0, lastHash: GENESIS_PIH } };
    sales = history.sales;
    customers = seed.customers;
    invoiceSequence = history.invoiceSequence;
    creditNotes = [];
    creditNoteSequence = 500000;
    paymentsStore = [];
    receiptSequence = 700000;
    zatcaChain = history.chain;
  },
});

export interface CommitSaleInput {
  /** Branch the sale is made at. Scopes the sale, its stock, and its ledger. */
  branchId?: string | null;
  /** Who performed the work, when the branch records it. Earns commission. */
  servedByUserId?: string | null;
  servedByName?: string | null;
  lines: SaleLine[];
  payments: SalePayment[];
  customerId: string | null;
  discountH: number;
  /** DIS-01: the discount rule chosen, and the manager's approval token when the rule needs one. */
  discountId?: string | null;
  discountApprovalToken?: string | null;
  /** Set by an edit: the invoice this order replaces. */
  replacesInvoice?: string;
  /** A VAT-registered customer: printed on a standard tax invoice and sent to ZATCA. */
  buyer?: import('@/types/sales').SaleBuyer;
  /** Cash handed over. Null when nothing was tendered in cash. */
  tenderedH: number | null;
  cashierName: string;
  /** Dine-in, takeaway, delivery… */
  orderType?: SaleOrderType;
  /** Where the order was routed at checkout (WEB-07): the invoice shows the same. */
  kitchenRoute?: 'kitchen' | 'collection' | 'none';
  /**
   * Generated once per checkout attempt. A retry with the same key — a double
   * tap on Pay, or a request resent after a dropped connection — returns the
   * sale already committed instead of charging twice. Mirrors
   * 20-sale-idempotency.sql on the server.
   */
  idempotencyKey?: string;
}

/**
 * What physically leaves the shelf for these lines.
 *
 * A combo is not a shelf item; its components are. One "Classic Burger Meal"
 * with a Fanta takes one Fanta can and one portion of fries out of stock —
 * which is what makes a drink swap show up correctly in the stock count.
 */
/**
 * The ledger lines of a sale, from the sale itself: cash, card and credit in, sales and output VAT out, and the cost
 * of goods sold out of inventory. Used to post the sale and, reversed, to cancel it (WEB-01).
 */
export function saleLedgerLines(sale: Sale): JournalLine[] {
  const by = (method: string) => sale.payments.filter((payment) => payment.method === method).reduce((sum, payment) => sum + payment.amountH, 0);
  const cogsH = sale.lines.reduce((sum, line) => sum + (line.unitCostH ?? 0) * line.quantity, 0);
  return [
    debit('1000', Math.min(by('cash'), sale.totalH), 'Cash'),
    debit('1150', by('card'), 'Card clearing'),
    debit('1400', by('credit'), 'Customer credit'),
    credit('4100', sale.subtotalH, 'Sales'),
    credit('2100', sale.taxH, 'Output VAT'),
    debit('5100', cogsH, 'Cost of goods sold'),
    credit('1200', cogsH, 'Inventory'),
  ].filter((line) => line.debitH > 0 || line.creditH > 0);
}

export function stockMovementsFor(lines: SaleLine[]): { itemId: string; quantity: number; unitCostH: number }[] {
  return lines.flatMap((line) =>
    line.components && line.components.length > 0
      ? line.components.map((component) => ({
          itemId: component.itemId,
          quantity: component.quantity * line.quantity,
          unitCostH: component.unitCostH,
        }))
      : line.kind === 'product'
        ? [{ itemId: line.itemId, quantity: line.quantity, unitCostH: line.unitCostH }]
        : [],
  );
}

/** Original payments, trimmed from the cash end first, so they never exceed the new total. */
function carryPayments(payments: SalePayment[], totalH: number): SalePayment[] {
  const order: Record<string, number> = { credit: 0, card: 1, cash: 2 };
  let remaining = totalH;
  return [...payments]
    .sort((a, b) => order[a.method] - order[b.method])
    .map((payment) => {
      const amountH = Math.min(payment.amountH, remaining);
      remaining -= amountH;
      return { ...payment, amountH };
    })
    .filter((payment) => payment.amountH > 0);
}

function mergePayments(payments: SalePayment[]): SalePayment[] {
  const byMethod = new Map<string, number>();
  for (const payment of payments) byMethod.set(payment.method, (byMethod.get(payment.method) ?? 0) + payment.amountH);
  return [...byMethod].map(([method, amountH]) => ({ method: method as SalePayment['method'], amountH }));
}

function nextInvoiceNumber(): string {
  invoiceSequence += 1;
  return String(invoiceSequence);
}

const baseSalesService = {
  async commit(input: CommitSaleInput): Promise<Sale> {
    /* Against the real backend this is a single call: the server runs the
       sale, the stock movement, the commission and the ledger entry inside one
       transaction. Doing those as separate calls from here would let a dropped
       connection leave stock reduced for a sale that never existed. */
    if (!USE_MOCKS) {
      /*
       * One key for this attempt, generated before the first call.
       *
       * If the request times out, the retry below sends the SAME key and the
       * server returns the original sale rather than creating a second one.
       * Generating it per call would defeat the purpose entirely.
       */
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ??
        `sal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const result = await salesApi.commit({
        idempotencyKey,
        branchId: input.branchId ?? '',
        customerId: input.customerId,
        servedByUserId: input.servedByUserId,
        discountId: null,
        discountH: input.discountH ?? 0,
        tenderedH: input.tenderedH,
        lines: input.lines.map((line) => ({
          itemId: line.itemId,
          quantity: line.quantity,
          unitPriceH: line.unitPriceH,
          lineDiscountH: line.discountH ?? 0,
          note: null,
        })),
        payments: input.payments.map((payment) => ({
          method: payment.method,
          amountH: payment.amountH,
          reference: null,
        })),
      });

      /* Fetch the committed sale in full.
       *
       * The commit call returns only ids, and the caller needs a whole Sale —
       * the receipt reads its lines. Returning the header alone left `lines`
       * undefined, which surfaced as "Cannot read properties of undefined
       * (reading '0')" on the confirmation screen rather than as a clear error. */
      const committed = await salesApi.get(result.saleId);

      /* One mapper for both paths, so the commit result and the detail view
         cannot disagree about a sale's shape. Values just posted are passed as
         fallbacks for anything the view does not carry. */
      /* A sale moved stock, may have taken credit, and posted to the ledger.
         The cascade in dataVersion.ts turns this one call into all of them. */
      invalidate('sales');

      return toSale(
        {
          ...(committed.sale as Record<string, unknown>),
          saleId: result.saleId,
          invoiceNumber: result.invoiceNumber,
          cashierName: input.cashierName,
          tenderedH: input.tenderedH ?? null,
        },
        committed.lines,
        committed.payments,
      );
    }

    await delay(420);

    if (input.idempotencyKey) {
      const replay = sales.find((sale) => sale.idempotencyKey === input.idempotencyKey);
      if (replay) return replay;
    }

    /* No business session, no order. Checked first so a closed till fails fast,
       and again immediately before the write below. */
    requireOpenSession(input.branchId);

    if (input.lines.length === 0) {
      throw new HttpError({
        status: 422,
        code: 'empty_cart',
        message: 'Add at least one item before taking payment.',
      });
    }

    const totals = computeTotals(input.lines, input.discountH);
    const paidH = input.payments.reduce((sum, payment) => sum + payment.amountH, 0);

    if (paidH < totals.totalH) {
      throw new HttpError({
        status: 422,
        code: 'insufficient_payment',
        message: 'The amount paid is less than the total due.',
      });
    }

    const creditH = input.payments
      .filter((payment) => payment.method === 'credit')
      .reduce((sum, payment) => sum + payment.amountH, 0);

    const takesCredit = input.payments.some((payment) => payment.method === 'credit');
    if (takesCredit && !input.customerId) {
      throw new HttpError({
        status: 422,
        code: 'customer_required',
        message: 'A credit sale needs a customer on the invoice.',
      });
    }

    const now = timestamp();
    const cashPaidH = input.payments
      .filter((payment) => payment.method === 'cash')
      .reduce((sum, payment) => sum + payment.amountH, 0);

    const sale: Sale = {
      id: nextId('sal'),
      invoiceNumber: nextInvoiceNumber(),
      lines: input.lines,
      payments: input.payments,
      customerId: input.customerId,
      cashierName: input.cashierName,
      servedByName: input.servedByName ?? null,
      branchId: input.branchId ?? null,
      discountH: totals.discountH,
      subtotalH: totals.subtotalH,
      taxH: totals.taxH,
      totalH: totals.totalH,
      tenderedH: input.tenderedH,
      changeH: input.tenderedH === null ? 0 : Math.max(0, input.tenderedH - cashPaidH),
      status: 'completed',
      soldAt: now,
      createdAt: now,
      updatedAt: now,
      idempotencyKey: input.idempotencyKey,
      tax: taxSnapshot(totals),
      orderType: input.orderType,
      ...(input.kitchenRoute ? { kitchenRoute: input.kitchenRoute } : {}),
      ...(input.replacesInvoice ? { replacesInvoice: input.replacesInvoice } : {}),
      ...(input.buyer ? { buyer: input.buyer } : {}),
      ...(totals.discountH > 0 && input.discountId ? { discountId: input.discountId } : {}),
      ...(totals.discountH > 0 && input.discountApprovalToken ? { discountApprovalToken: input.discountApprovalToken } : {}),
    };
    /* K-04: points earned on this sale, fixed now (the server works them out again in the sale's transaction). */
    {
      const points = pointsFor(sale);
      if (points > 0) sale.loyaltyPoints = points;
    }

    /* ZATCA: stamp the invoice into the chain before it is visible anywhere — only when the business charges tax
       and has Phase 2 on (WEB-06: no ICV, QR or "reported within 24 hours" for a business that is not registered). */
    if (activeTax().enabled && activeTax().zatca) {
      const company = await companyService.get();
      const egsUnitId = `EGS-${(input.branchId ?? 'brn_001').toUpperCase()}-01`;
      zatcaChain = { ...zatcaChain, icv: zatcaChain.icv + 1 };
      const uuid = uuidV4();
      const stamp = stampInvoice({
        sellerName: company.nameAr || company.nameEn,
        vatNumber: company.vatNumber,
        invoiceNumber: sale.invoiceNumber,
        issuedAt: now,
        totalH: sale.totalH,
        vatH: sale.taxH,
        lines: sale.lines.map((line) => ({
          itemId: line.itemId, quantity: line.quantity, unitPriceH: line.unitPriceH, discountH: line.discountH,
        })),
        previousInvoiceHash: zatcaChain.lastHash,
        icv: zatcaChain.icv,
        egsUnitId,
        uuid,
      });
      sale.zatca = {
        uuid,
        icv: zatcaChain.icv,
        invoiceHash: stamp.invoiceHash,
        previousInvoiceHash: zatcaChain.lastHash,
        qrBase64: stamp.qrBase64,
        invoiceType: input.buyer?.vatNumber ? 'standard' : 'simplified',
        egsUnitId,
        /* Phase 1 QR on this device; with a server, its signed phase 2 stamp replaces this one. */
        phase: 1,
        reportingStatus: 'not_connected',
        reportedAt: null,
        messages: [],
      };
      zatcaChain = { ...zatcaChain, lastHash: stamp.invoiceHash };
    }

    /* Final check with no await before the write: an order racing a close
       is refused rather than landing in a session that has been counted. */
    sale.sessionId = requireOpenSession(input.branchId).id;
    sale.orderNo = takeOrderNumber(sale.sessionId);
    sales = [sale, ...sales];

    /* Post the sale to the ledger.
     *
     * Cash and card land in different asset accounts because card takings are
     * not spendable until the bank settles them; credit becomes a receivable.
     * COGS is posted alongside, so gross profit is a ledger figure rather than
     * something recomputed differently by each report. */
    const cogsH = input.lines.reduce((sum, line) => sum + (line.unitCostH ?? 0) * line.quantity, 0);

    const cashH = input.payments
      .filter((payment) => payment.method === 'cash')
      .reduce((sum, payment) => sum + payment.amountH, 0);
    const cardH = input.payments
      .filter((payment) => payment.method === 'card')
      .reduce((sum, payment) => sum + payment.amountH, 0);

    await ledgerService.post({
      kind: 'sale',
      sourceReference: sale.invoiceNumber,
      sourceId: sale.id,
      description: `Sale ${sale.invoiceNumber}`,
      actor: input.cashierName,
      branchId: input.branchId ?? null,
      lines: [
        debit('1000', Math.min(cashH, totals.totalH), 'Cash'),
        debit('1150', cardH, 'Card clearing'),
        debit('1400', creditH, 'Customer credit'),
        credit('4100', totals.subtotalH, 'Sales'),
        credit('2100', totals.taxH, 'Output VAT'),
        debit('5100', cogsH, 'Cost of goods sold'),
        credit('1200', cogsH, 'Inventory'),
      ],
    });

    /* Commission is computed and stored now, from the rules as they stand at
       this moment. A later rule change must not rewrite what was earned. */
    /* HR-P0-04: each line earns for its own provider; the order's "Served by" covers the rest. */
    if (input.servedByUserId || sale.lines.some((line) => line.servedByUserId)) {
      await commissionService.recordForSale({
        saleId: sale.id,
        invoiceNumber: sale.invoiceNumber,
        userId: input.servedByUserId ?? null,
        lines: commissionLines(sale.lines),
      });
    }

    /* Move stock for anything that tracks it. Services never reach this.
       Routing through the inventory service means the sale also lands in the
       item's movement history. */
    for (const movement of stockMovementsFor(input.lines)) {
      await inventoryService.record({
        itemId: movement.itemId,
        kind: 'sale',
        quantity: -movement.quantity,
        reference: sale.invoiceNumber,
        unitCostH: movement.unitCostH,
        actor: input.cashierName,
        branchId: input.branchId ?? null,
      });
    }

    /* Ingredients: the bun, patty and cheese behind every burger sold. */
    {
      const catalog = await catalogService.posItems();
      ingredientService.consume(input.lines, catalog, input.branchId ?? null, sale.invoiceNumber, input.cashierName, -1);
    }

    /* A credit sale increases what the customer owes. */
    if (creditH > 0 && input.customerId) {
      customers = customers.map((customer) =>
        customer.id === input.customerId
          ? { ...customer, balanceH: customer.balanceH + creditH, updatedAt: now }
          : customer,
      );
    }

    return sale;
  },

  /**
   * Replace an order with an edited version.
   *
   * A stamped ZATCA invoice cannot be changed, so an edit is what an auditor
   * expects: the original is cancelled (reason "edited") and a new invoice is
   * issued that names it. What the customer already paid is carried across;
   * `topUp` is whatever extra was taken now. If the new order is cheaper, the
   * difference is recorded as a refund to hand back.
   *
   * Refused once the kitchen has started — at that point food exists and the
   * right action is cancel-and-reorder, which records the waste.
   */
  async replaceOrder(
    originalId: string,
    input: Omit<CommitSaleInput, 'payments'> & { topUp: SalePayment[] },
    actor: string,
  ): Promise<Sale> {
    const original = await salesService.get(originalId);
    if (original.status === 'voided') {
      throw new HttpError({ status: 409, code: 'already_cancelled', message: 'This order was already cancelled.' });
    }
    if (await kitchenService.hasStarted(original.invoiceNumber)) {
      throw new HttpError({
        status: 409,
        code: 'kitchen_started',
        message: 'The kitchen has already started this order, so it can no longer be edited. Cancel it instead.',
      });
    }

    const newTotalH = computeTotals(input.lines, input.discountH).totalH;
    const carried = carryPayments(original.payments, newTotalH);
    const paidBeforeH = original.payments.reduce((sum, payment) => sum + payment.amountH, 0);
    const refundH = Math.max(0, paidBeforeH - newTotalH);

    const replacement = await salesService.commit({
      ...input,
      replacesInvoice: original.invoiceNumber,
      payments: mergePayments([...carried, ...input.topUp]),
    });

    await salesService.voidSale(original.id, `Edited — replaced by ${replacement.invoiceNumber}`, actor, 'edited', replacement.invoiceNumber);

    if (USE_MOCKS) {
      sales = sales.map((sale) => {
        if (sale.id === replacement.id) return { ...sale, replacesInvoice: original.invoiceNumber, refundH };
        if (sale.id === original.id) return { ...sale, replacedByInvoice: replacement.invoiceNumber };
        return sale;
      });
      invalidate('sales');
      return sales.find((sale) => sale.id === replacement.id)!;
    }

    return { ...replacement, replacesInvoice: original.invoiceNumber, refundH };
  },

  async list(query?: ListQuery & { branchId?: string | null }): Promise<Paginated<Sale>> {
    if (!USE_MOCKS) {
      const page = await salesApi.list({
        branchId: query?.branchId ?? undefined,
        search: query?.search,
        page: query?.page ?? 1,
        pageSize: query?.pageSize ?? 25,
      });

      /* Headers only. Fetching lines for every row of every page would be an
         N+1 the list does not need — the detail view fetches them. */
      return {
        items: page.items.map((row) => toSale(row)),
        page: page.page,
        pageSize: page.pageSize,
        total: page.totalCount,
      } as Paginated<Sale>;
    }

    await delay(200);

    /* Branch first: a cashier in Jeddah should never page through Riyadh's
       invoices looking for their own. */
    const scoped = sales.filter((sale) => inBranch(sale.branchId, query?.branchId) && saleInScope(sale, query?.branchId));

    const filtered = query?.search
      ? scoped.filter((sale) => matches(sale.invoiceNumber, query.search ?? ''))
      : scoped;

    return paginate([...filtered].sort(newestInvoiceFirst), query);
  },

  /**
   * WEB-04: the headline figures for everything the list is showing across all its pages (same branch and search),
   * never just the current page.
   */
  /** `keep` narrows the invoices exactly as the list does (status, payment method), so the totals match what is shown. */
  async summary(query?: { search?: string; branchId?: string | null; keep?: (sale: Sale) => boolean }): Promise<{ netH: number; invoices: number; averageH: number; returned: number }> {
    let all: Sale[];
    if (!USE_MOCKS) {
      const page = await salesApi.list({ branchId: query?.branchId ?? undefined, search: query?.search, page: 1, pageSize: 5000 });
      all = page.items.map((row) => toSale(row));
    } else {
      const scoped = sales.filter((sale) => inBranch(sale.branchId, query?.branchId) && saleInScope(sale, query?.branchId));
      all = query?.search ? scoped.filter((sale) => matches(sale.invoiceNumber, query.search ?? '')) : scoped;
    }
    if (query?.keep) all = all.filter(query.keep);
    const live = all.filter((sale) => sale.status !== 'voided');
    /* Net = what was sold minus what was refunded on those sales (credit notes); cancelled sales count for nothing. */
    const ids = new Set(live.map((sale) => sale.id));
    const refundsH = creditNotes.filter((note) => ids.has(note.saleId)).reduce((sum, note) => sum + note.totalH, 0);
    const netH = live.reduce((sum, sale) => sum + sale.totalH, 0) - refundsH;
    return {
      netH,
      invoices: live.length,
      averageH: live.length === 0 ? 0 : Math.round(netH / live.length),
      returned: all.filter((sale) => sale.status === 'returned' || sale.status === 'partially_returned').length,
    };
  },

  async get(id: string): Promise<Sale> {
    if (!USE_MOCKS) {
      /* The detail view needs lines and payments, so this is the one place
         they are fetched. */
      const detail = await salesApi.get(id);
      return toSale(detail.sale, detail.lines, detail.payments);
    }

    await delay(120);
    const sale = sales.find((candidate) => candidate.id === id);
    if (!sale) throw notFound('Sale', id);
    return sale;
  },

  /**
   * Void a sale outright. Unlike a return this is a reversal: the invoice
   * should never have existed, so stock and balances go back in full and the
   * sale is excluded from revenue entirely.
   */
  async voidSale(id: string, reason: string, actor: string, code?: CancelReasonCode, replacedByInvoice?: string, options?: { restock?: boolean }): Promise<Sale> {
    /* OPS-P0-02: false = the goods were made, used or not brought back — recorded as waste, not put back on sale. */
    const restock = options?.restock !== false;
    await delay(400);

    const sale = sales.find((candidate) => candidate.id === id);
    if (!sale) throw notFound('Sale', id);

    if (sale.status === 'voided') {
      throw new HttpError({
        status: 409,
        code: 'already_voided',
        message: 'This sale is already voided.',
      });
    }

    /* Cash handed back must come out of an open drawer. */
    if (sale.payments.some((payment) => payment.method === 'cash')) requireOpenSession(sale.branchId);

    if (creditNotes.some((note) => note.saleId === id)) {
      throw new HttpError({
        status: 409,
        code: 'has_credit_notes',
        message:
          'This sale already has a return against it. Voiding would double-count the reversal.',
      });
    }

    if (!reason.trim()) {
      throw new HttpError({
        status: 422,
        code: 'reason_required',
        message: 'A void needs a reason on the record.',
        fieldErrors: { reason: ['Explain why this sale is being voided.'] },
      });
    }

    const now = timestamp();

    for (const movement of restock ? stockMovementsFor(sale.lines) : []) {
      await inventoryService.record({
        itemId: movement.itemId,
        kind: 'return',
        quantity: movement.quantity,
        reference: `CANCEL ${sale.invoiceNumber}`,
        note: reason.trim(),
        actor,
        branchId: sale.branchId,
      });
    }

    if (restock) {
      const catalog = await catalogService.posItems();
      ingredientService.consume(sale.lines, catalog, sale.branchId, `CANCEL ${sale.invoiceNumber}`, actor, 1);
    }

    const creditH = sale.payments
      .filter((payment) => payment.method === 'credit')
      .reduce((sum, payment) => sum + payment.amountH, 0);

    if (creditH > 0 && sale.customerId) {
      customers = customers.map((customer) =>
        customer.id === sale.customerId
          ? { ...customer, balanceH: customer.balanceH - creditH, updatedAt: now }
          : customer,
      );
    }

    const voided: Sale = {
      ...sale,
      voidSessionId: openSessionSync(sale.branchId)?.id,
      status: 'voided',
      voidReason: reason.trim(),
      cancelReasonCode: code,
      voidedBy: actor,
      voidedAt: now,
      updatedAt: now,
      ...(replacedByInvoice ? { replacedByInvoice } : {}),
      ...(restock ? {} : { voidDisposition: 'waste' as const }),
    };

    sales = sales.map((candidate) => (candidate.id === id ? voided : candidate));
    /* R3-03: commission earned on a cancelled sale is taken back. */
    commissionService.reverseForSale({ saleId: sale.id, reason: `cancelled ${sale.invoiceNumber}`, share: () => 1 });

    /* WEB-01: the ledger gets a visible correcting entry (revenue, VAT, payment, COGS and inventory all reversed). */
    const reversed = await ledgerService.voidPosting('sale', sale.invoiceNumber, reason, actor);
    /* OPS-P0-02: nothing came back, so the cost stays a cost (waste) and the inventory value stays down, matching the
       shelf. Without this the reversal put the value back while the goods were gone. */
    const wasteCostH = restock ? 0 : sale.lines.reduce((n, line) => n + Math.round((line.unitCostH ?? 0) * line.quantity), 0);
    if (wasteCostH > 0) {
      await ledgerService.post({
        kind: 'stock_adjustment', sourceReference: `CANCEL ${sale.invoiceNumber}`, sourceId: sale.id,
        description: `Waste — cancelled ${sale.invoiceNumber} (${reason.trim()})`, actor, branchId: sale.branchId ?? null,
        lines: [debit('5100', wasteCostH, 'Waste (cost of cancelled order)'), credit('1200', wasteCostH, 'Inventory')],
      });
    }
    /* Posted on another device, or before its number came back from the server: reverse from the sale itself. */
    if (!reversed) {
      await ledgerService.post({
        kind: 'void',
        sourceReference: sale.invoiceNumber,
        sourceId: sale.id,
        description: `Cancel sale ${sale.invoiceNumber}${reason.trim() ? ` — ${reason.trim()}` : ''}`,
        actor,
        branchId: sale.branchId ?? null,
        lines: reverseLines(saleLedgerLines(sale)),
      });
    }

    /* A cancelled order must not be cooked. */
    await kitchenService.cancelForOrder(sale.invoiceNumber, code ?? 'other');
    invalidate('sales');
    return voided;
  },

  /**
   * Aggregates for the dashboard over a rolling window, with the equivalent
   * figure for the preceding window so a trend can be shown honestly.
   */
  async analytics(days: number, branchId?: string | null): Promise<{
    /** Net of returns (OPS-P0-01). */
    salesH: number;
    /** Before returns, and the returns themselves (shown beside "Sales" so the two are never confused). */
    grossSalesH?: number;
    refundsH?: number;
    transactions: number;
    averageH: number;
    grossProfitH: number;
    previous: { salesH: number; transactions: number; averageH: number; grossProfitH: number };
    daily: { date: string; salesH: number }[];
    byMethod: { method: string; amountH: number }[];
    /** Averaged across the window — when the shop is actually busy. */
    byHour: { hour: number; transactions: number; salesH: number }[];
    /** Revenue and margin per category; a category can carry turnover and lose money. */
    byCategory: {
      category: string; revenueH: number; costH: number;
      quantity: number; marginH: number;
    }[];
    /** From the ledger. Profit measured from sales alone is turnover renamed. */
    expenses: { category: string; amountH: number }[];
    /** Money owed, by age. The oldest bucket is the one needing a phone call. */
    receivables: { bucket: string; amountH: number; customers: number }[];
    /** Card takings against what the bank has actually deposited. */
    cardPosition: { takenH: number; settledH: number; feesH: number; pendingH: number };
    topItems: { itemId: string; nameAr: string; nameEn: string; quantity: number; revenueH: number }[];
  }> {
    if (!USE_MOCKS) {
      const a = await salesApi.analytics({ branchId, days });

      /* Aggregated in SQL, so this only renames. Every figure goes through
         num(), because a period with no sales returns nulls the arithmetic
         downstream would turn into NaN. */
      return {
        salesH: num(a.current.salesH),
        transactions: num(a.current.transactions),
        averageH: num(a.current.averageH),
        grossProfitH: num(a.current.grossProfitH),
        previous: {
          salesH: num(a.previous.salesH),
          transactions: num(a.previous.transactions),
          averageH: num(a.previous.averageH),
          grossProfitH: num(a.previous.grossProfitH),
        },
        daily: a.daily.map((d) => ({
          date: String(d.date).slice(0, 10),
          salesH: num(d.salesH),
        })),
        byMethod: a.byMethod.map((m) => ({
          method: String(m.method),
          amountH: num(m.amountH),
        })),
        byHour: a.byHour.map((h) => ({
          hour: num(h.hour),
          transactions: num(h.transactions),
          salesH: num(h.salesH),
        })),
        byCategory: a.byCategory.map((c) => ({
          category: String(c.category),
          revenueH: num(c.revenueH),
          costH: num(c.costH),
          quantity: num(c.quantity),
          /* Margin per category, derived here rather than stored. A category
             can carry the turnover and still lose money. */
          marginH: num(c.revenueH) - num(c.costH),
        })),
        expenses: a.expenses.map((e) => ({
          category: String(e.category),
          amountH: num(e.amountH),
        })),

        /* Ordered oldest-last so the chart reads left to right in the order a
           person chases them. Sorting by amount would put the urgent bucket
           wherever it happened to be largest. */
        receivables: ['Current', '31-60 days', '61-90 days', 'Over 90 days'].map((bucket) => {
          const row = a.receivables.find((r) => r.bucket === bucket);
          return {
            bucket,
            amountH: num(row?.amountH),
            customers: num(row?.customers),
          };
        }),

        cardPosition: {
          takenH: num(a.cardPosition?.takenH),
          settledH: num(a.cardPosition?.settledH),
          feesH: num(a.cardPosition?.feesH),
          /* What the bank still holds. Card money is not in the account until
             it settles, so takings and cash are different numbers. */
          pendingH: Math.max(
            0,
            num(a.cardPosition?.takenH) - num(a.cardPosition?.settledH) - num(a.cardPosition?.feesH),
          ),
        },
        topItems: a.topItems.map((i) => ({
          itemId: String(i.itemId),
          nameAr: String(i.nameAr),
          nameEn: String(i.nameEn),
          quantity: num(i.quantity),
          revenueH: num(i.revenueH),
        })),
      };
    }

    await delay(240);

    const now = Date.now();
    const windowMs = days * 24 * 60 * 60 * 1000;
    const start = now - windowMs;
    const previousStart = start - windowMs;

    const live = sales
      .filter((sale) => inBranch(sale.branchId, branchId))
      .filter((sale) => sale.status !== 'voided');
    /* "This session" on: only this session's sales, and nothing to compare against (a new session starts at zero). */
    const window = scopeWindow(branchId);
    const inWindow = window
      ? live.filter((sale) => sale.sessionId === window.sessionId)
      : live.filter((sale) => new Date(sale.soldAt).getTime() >= start);
    const inPrevious = window
      ? []
      : live.filter((sale) => {
          const time = new Date(sale.soldAt).getTime();
          return time >= previousStart && time < start;
        });

    /* V119-02: the same cost basis as Profit and loss — waste and write-offs posted in the period count too. */
    const journal = await ledgerService.everything().catch(() => []);
    const measure = (group: Sale[], from?: number, to?: number) => {
      const grossSalesH = group.reduce((sum, sale) => sum + sale.totalH, 0);
      const costH = group.reduce(
        (sum, sale) =>
          /* A line saved without its cost (older or imported sales) counts as cost 0, not NaN: one such line
             turned gross profit into NaN and took the whole dashboard down. */
          sum + sale.lines.reduce((lineSum, line) => lineSum + (line.unitCostH ?? 0) * line.quantity, 0),
        0,
      );
      /* Returns against these sales come off the net figure and, for goods put back on the shelf, off the cost
         (the same rule as Profit and loss and the ledger: WEB-02). */
      const ids = new Set(group.map((sale) => sale.id));
      const notes = creditNotes.filter((note) => ids.has(note.saleId));
      const returnedNetH = notes.reduce((sum, note) => sum + note.subtotalH, 0);
      const returnedCostH = notes.reduce((sum, note) => {
        if (note.reason === 'damaged') return sum;
        const sale = group.find((candidate) => candidate.id === note.saleId);
        return sum + note.lines.reduce((lineSum, line) => {
          const saleLine = sale?.lines.find((candidate) => candidate.id === line.saleLineId);
          return saleLine?.kind === 'product' ? lineSum + (saleLine.unitCostH ?? 0) * line.quantity : lineSum;
        }, 0);
      }, 0);
      const netH = group.reduce((sum, sale) => sum + sale.subtotalH, 0) - returnedNetH;
      /* OPS-P0-01: "Sales" is net of returns (a fully returned invoice adds nothing); gross and returns are shown too. */
      const refundsH = notes.reduce((sum, note) => sum + note.totalH, 0);
      const salesH = grossSalesH - refundsH;
      const kept = group.filter((sale) => notes.filter((n) => n.saleId === sale.id).reduce((x, n) => x + n.totalH, 0) < sale.totalH);

      return {
        salesH,
        grossSalesH,
        refundsH,
        transactions: kept.length,
        averageH: kept.length === 0 ? 0 : Math.round(salesH / kept.length),
        /* Profit is measured on the net figure: VAT is collected on behalf of
           the authority and was never the shop's money. */
        grossProfitH: netH - (costH - returnedCostH) - wasteCostH(journal, from, to, branchId),
      };
    };

    /* One bucket per day so the chart has no gaps, even on days with no sales. */
    const daily: { date: string; salesH: number }[] = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const day = new Date(now - offset * 24 * 60 * 60 * 1000);
      const key = day.toISOString().slice(0, 10);
      daily.push({
        date: key,
        /* Sales of the day minus what was returned that day (returns count on the day they happen). */
        salesH: inWindow
          .filter((sale) => sale.soldAt.slice(0, 10) === key)
          .reduce((sum, sale) => sum + sale.totalH, 0)
          - creditNotes
            .filter((note) => note.issuedAt.slice(0, 10) === key && inWindow.some((sale) => sale.id === note.saleId))
            .reduce((sum, note) => sum + note.totalH, 0),
      });
    }

    const methodTotals = inWindow.reduce<Record<string, number>>((totals, sale) => {
      for (const payment of sale.payments) {
        totals[payment.method] = (totals[payment.method] ?? 0) + payment.amountH;
      }
      return totals;
    }, {});

    const itemTotals = inWindow.reduce<
      Record<string, { nameAr: string; nameEn: string; quantity: number; revenueH: number }>
    >((totals, sale) => {
      for (const line of sale.lines) {
        const current = totals[line.itemId] ?? {
          nameAr: line.nameAr,
          nameEn: line.nameEn,
          quantity: 0,
          revenueH: 0,
        };
        current.quantity += line.quantity;
        current.revenueH += Math.round(line.unitPriceH * line.quantity) - line.discountH;
        totals[line.itemId] = current;
      }
      /* OPS-P0-01: what came back comes off its item, so a fully returned item is not a "top seller". */
      for (const note of creditNotes.filter((n) => n.saleId === sale.id)) {
        for (const back of note.lines) {
          const saleLine = sale.lines.find((l) => l.id === back.saleLineId);
          const current = saleLine ? totals[saleLine.itemId] : undefined;
          if (!saleLine || !current) continue;
          current.quantity -= back.quantity;
          current.revenueH -= Math.round(back.unitPriceH * back.quantity);
        }
      }
      return totals;
    }, {});

    return {
      ...measure(inWindow, window ? new Date(window.start).getTime() : start, now),
      previous: measure(inPrevious, previousStart, start - 1),
      daily,
      byMethod: Object.entries(methodTotals).map(([method, amountH]) => ({ method, amountH })),

      /* Derived from the same seed sales, so the mock dashboard is internally
         consistent — figures that disagree with each other train you to
         distrust the screen rather than the data. */
      byHour: (() => {
        const hours: Record<number, { transactions: number; salesH: number }> = {};
        for (const sale of inWindow) {
          const hour = new Date(sale.soldAt).getHours();
          hours[hour] ??= { transactions: 0, salesH: 0 };
          hours[hour].transactions += 1;
          hours[hour].salesH += sale.totalH;
        }
        return Object.entries(hours)
          .map(([hour, v]) => ({ hour: Number(hour), ...v }))
          .sort((a, b) => a.hour - b.hour);
      })(),

      byCategory: (() => {
        const cats: Record<string, { revenueH: number; costH: number; quantity: number }> = {};
        for (const sale of inWindow) {
          for (const line of sale.lines) {
            const key = line.kind === 'service' ? 'Services' : 'Products';
            cats[key] ??= { revenueH: 0, costH: 0, quantity: 0 };
            cats[key].revenueH += line.unitPriceH * line.quantity - line.discountH;
            cats[key].costH += (line.unitCostH ?? 0) * line.quantity;
            cats[key].quantity += line.quantity;
          }
        }
        return Object.entries(cats).map(([category, v]) => ({
          category, ...v, marginH: v.revenueH - v.costH,
        }));
      })(),

      /* Sample figures only in the demo; otherwise worked out from real records (empty until there are some). */
      receivables: SAMPLE_ACTIVITY
        ? [
            { bucket: 'Current', amountH: 142000, customers: 6 },
            { bucket: '31-60 days', amountH: 68000, customers: 3 },
            { bucket: '61-90 days', amountH: 24500, customers: 2 },
            { bucket: 'Over 90 days', amountH: 31000, customers: 1 },
          ]
        : [
            window
              ? {
                  /* Session scope: credit given during this session only. */
                  bucket: 'Current',
                  amountH: inWindow.flatMap((sale) => sale.payments).filter((p) => p.method === 'credit').reduce((sum, p) => sum + p.amountH, 0),
                  customers: new Set(inWindow.filter((sale) => sale.payments.some((p) => p.method === 'credit')).map((sale) => sale.customerId)).size,
                }
              : {
                  bucket: 'Current',
                  amountH: customers.map(liveCustomer).reduce((sum, c) => sum + Math.max(0, c.balanceH ?? 0), 0),
                  customers: customers.map(liveCustomer).filter((c) => (c.balanceH ?? 0) > 0).length,
                },
            { bucket: '31-60 days', amountH: 0, customers: 0 },
            { bucket: '61-90 days', amountH: 0, customers: 0 },
            { bucket: 'Over 90 days', amountH: 0, customers: 0 },
          ],
      cardPosition: (() => {
        if (SAMPLE_ACTIVITY) {
          const takenH = 486000, settledH = 402000, feesH = 6100;
          return { takenH, settledH, feesH, pendingH: takenH - settledH - feesH };
        }
        /* Card takings in the period from the real sales; settlements are not recorded yet, so all of it is waiting. */
        const takenH = inWindow
          .flatMap((sale) => sale.payments)
          .filter((payment) => payment.method === 'card')
          .reduce((sum, payment) => sum + payment.amountH, 0);
        return { takenH, settledH: 0, feesH: 0, pendingH: takenH };
      })(),
      expenses: SAMPLE_ACTIVITY
        ? [
            { category: 'Rent', amountH: 800000 },
            { category: 'Salaries', amountH: 1100000 },
            { category: 'Utilities', amountH: 180000 },
            { category: 'Supplies', amountH: 95000 },
          ]
        : [],
      topItems: Object.entries(itemTotals)
        .map(([itemId, value]) => ({ itemId, ...value }))
        .filter((item) => item.quantity > 0 && item.revenueH > 0)
        .sort((a, b) => b.revenueH - a.revenueH)
        .slice(0, 5),
    };
  },

  /** Most recent invoices, for the dashboard feed. */
  async recent(limit = 5, branchId?: string | null): Promise<Sale[]> {
    if (!USE_MOCKS) {
      const page = await salesApi.list({
        branchId: branchId ?? undefined, page: 1, pageSize: limit,
      });
      return page.items.map((row) => toSale(row));
    }

    await delay(140);
    return sales.filter((sale) => inBranch(sale.branchId, branchId) && saleInScope(sale, branchId)).sort(newestInvoiceFirst).slice(0, limit);
  },

  /** Headline figures for today, used by the POS strip and the dashboard. */
  async todaySummary(): Promise<{ salesH: number; transactions: number; averageH: number }> {
    await delay(120);

    const today = new Date().toDateString();
    const todaySales = sales.filter(
      (sale) => sale.status !== 'voided' && new Date(sale.soldAt).toDateString() === today,
    );

    const salesH = todaySales.reduce((sum, sale) => sum + sale.totalH, 0);

    return {
      salesH,
      transactions: todaySales.length,
      averageH: todaySales.length === 0 ? 0 : Math.round(salesH / todaySales.length),
    };
  },
};

export interface ReturnInput {
  saleId: string;
  /** Only lines with a quantity above zero are credited. */
  lines: { saleLineId: string; quantity: number }[];
  reason: ReturnReason;
  note: string;
  refundMethod: PaymentMethod;
  /** NQA-04: split refund (as paid). When missing, the whole total goes back by refundMethod. */
  refunds?: RefundPart[];
  issuedBy: string;
}

/**
 * NQA-04: checks a refund before any credit note exists: something to refund, the parts add up to the total, and no
 * method gets back more than was paid with it (after earlier notes). Returns the parts to record.
 */
export function checkRefund(sale: Sale, notes: CreditNote[], totalH: number, input: { refundMethod: PaymentMethod; refunds?: RefundPart[] }): RefundPart[] {
  if (totalH <= 0) throw new HttpError({ status: 422, code: 'nothing_to_refund', message: 'Choose at least one item to return.' });
  const parts = (input.refunds && input.refunds.length > 0 ? input.refunds : [{ method: input.refundMethod, amountH: totalH }])
    .filter((p) => p.amountH > 0);
  const sum = parts.reduce((s, p) => s + p.amountH, 0);
  if (sum !== totalH) {
    throw new HttpError({ status: 422, code: 'refund_mismatch', message: `The refund parts add up to ${(sum / 100).toFixed(2)}, not the ${(totalH / 100).toFixed(2)} being returned.` });
  }
  const left = refundableByMethod(sale, notes);
  for (const p of parts) {
    if (p.amountH > left[p.method]) {
      throw new HttpError({ status: 422, code: 'refund_over_method', message: `Only ${(left[p.method] / 100).toFixed(2)} was paid by ${p.method} and not yet refunded.` });
    }
  }
  return parts;
}

const baseReturnsService = {
  /** Credit notes already raised against a sale. */
  async notesFor(saleId: string): Promise<CreditNote[]> {
    await delay(120);
    return creditNotes.filter((note) => note.saleId === saleId);
  },

  /** What is still returnable on a sale, line by line. */
  async remaining(saleId: string): Promise<Record<string, number>> {
    await delay(100);
    const sale = sales.find((candidate) => candidate.id === saleId);
    if (!sale) throw notFound('Sale', saleId);
    return remainingQuantities(sale, creditNotes);
  },

  /**
   * Issue a credit note. Stock goes back, the customer's balance is reduced if
   * the sale was on credit, and the sale is marked returned or partially
   * returned depending on what is left.
   */
  async issue(input: ReturnInput): Promise<CreditNote> {
    await delay(420);

    const sale = sales.find((candidate) => candidate.id === input.saleId);
    if (!sale) throw notFound('Sale', input.saleId);

    if (sale.status === 'voided') {
      throw new HttpError({
        status: 409,
        code: 'sale_voided',
        message: 'A voided sale has nothing left to return.',
      });
    }

    if (input.reason === 'other' && !input.note.trim()) {
      throw new HttpError({
        status: 422,
        code: 'note_required',
        message: 'Describe the reason when choosing "Other".',
        fieldErrors: { note: ['A short explanation is required.'] },
      });
    }

    const remaining = remainingQuantities(sale, creditNotes);

    const lines: CreditNoteLine[] = input.lines
      .filter((entry) => entry.quantity > 0)
      .map((entry) => {
        const saleLine = sale.lines.find((line) => line.id === entry.saleLineId);
        if (!saleLine) {
          throw new HttpError({
            status: 422,
            code: 'unknown_line',
            message: 'That line is not part of this invoice.',
          });
        }

        if (entry.quantity > (remaining[entry.saleLineId] ?? 0)) {
          throw new HttpError({
            status: 422,
            code: 'over_return',
            message: 'You cannot return more than was sold and not already credited.',
          });
        }

        return {
          saleLineId: saleLine.id,
          itemId: saleLine.itemId,
          nameAr: saleLine.nameAr,
          nameEn: saleLine.nameEn,
          quantity: entry.quantity,
          unitPriceH: saleLine.unitPriceH,
        };
      });

    if (lines.length === 0) {
      throw new HttpError({
        status: 422,
        code: 'nothing_to_return',
        message: 'Choose at least one item to return.',
      });
    }

    const totals = computeReturnTotals(lines, sale);
    const parts = checkRefund(sale, creditNotes.filter((n) => n.saleId === sale.id), totals.totalH, input);
    const now = timestamp();
    creditNoteSequence += 1;

    if (parts.some((p) => p.method === 'cash')) requireOpenSession(sale.branchId);
    const primary = [...parts].sort((a, b) => b.amountH - a.amountH)[0]!.method;

    const note: CreditNote = {
      id: nextId('crn'),
      noteNumber: String(creditNoteSequence),
      saleId: sale.id,
      saleInvoiceNumber: sale.invoiceNumber,
      lines,
      reason: input.reason,
      note: input.note.trim(),
      subtotalH: totals.subtotalH,
      taxH: totals.taxH,
      totalH: totals.totalH,
      refundMethod: primary,
      ...(parts.length > 1 ? { refunds: parts } : {}),
      sessionId: openSessionSync(sale.branchId)?.id,
      issuedBy: input.issuedBy,
      issuedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    creditNotes = [note, ...creditNotes];
    /* R3-03: commission on what came back is taken back, line by line (a bundle's parts with their line). */
    commissionService.reverseForSale({
      saleId: sale.id,
      reason: `return ${note.noteNumber}`,
      share: (entry) => {
        const saleLine = entry.saleLineId ? sale.lines.find((l) => l.id === entry.saleLineId) : undefined;
        if (!saleLine) return sale.totalH > 0 ? note.totalH / sale.totalH : 0;
        const back = lines.filter((l) => l.saleLineId === saleLine.id).reduce((n, l) => n + l.quantity, 0);
        return saleLine.quantity > 0 ? back / saleLine.quantity : 0;
      },
    });

    /* Returned goods go back on the shelf, and into the movement history — except damaged goods: they come back in
       and are written off straight away, so they never become sellable again (QA: invoice 69 / credit note 500001). */
    await Promise.all(
      lines.map(async (line) => {
        const saleLine = sale.lines.find((candidate) => candidate.id === line.saleLineId);
        if (saleLine?.kind !== 'product') return null;
        const back = await inventoryService.record({
          itemId: line.itemId,
          kind: 'return',
          quantity: line.quantity,
          reference: note.noteNumber,
          actor: input.issuedBy,
        });
        if (input.reason !== 'damaged') return back;
        return inventoryService.record({
          itemId: line.itemId,
          kind: 'adjustment',
          quantity: -line.quantity,
          reference: note.noteNumber,
          note: 'Damaged return written off (not returned to sellable stock)',
          actor: input.issuedBy,
        });
      }),
    );
    /* WEB-01 / WEB-02: the return is posted to the ledger: sales and output VAT come down, the refund leaves the
       account it is paid from, and the cost of goods put back on the shelf leaves COGS and returns to inventory.
       Damaged goods are written off, so their cost stays an expense. */
    const returnedCostH = input.reason === 'damaged' ? 0 : lines.reduce((sum, line) => {
      const saleLine = sale.lines.find((candidate) => candidate.id === line.saleLineId);
      return saleLine?.kind === 'product' ? sum + (saleLine.unitCostH ?? 0) * line.quantity : sum;
    }, 0);
    await ledgerService.post({
      kind: 'return',
      sourceReference: note.noteNumber,
      sourceId: note.id,
      description: `Return ${note.noteNumber} on invoice ${sale.invoiceNumber}`,
      actor: input.issuedBy,
      branchId: sale.branchId ?? null,
      lines: [
        debit('4100', note.subtotalH, 'Sales returns'),
        debit('2100', note.taxH, 'Output VAT reversed'),
        ...parts.map((p) => credit(refundAccount(p.method), p.amountH, 'Refund')),
        debit('1200', returnedCostH, 'Returned to inventory'),
        credit('5100', returnedCostH, 'Cost of goods returned'),
      ],
    });
    invalidate('sales', 'inventory', 'cash', 'sessions', 'ledger');

    /* A refund on a credit sale reduces what the customer owes. */
    const creditBackH = parts.filter((p) => p.method === 'credit').reduce((sum, p) => sum + p.amountH, 0);
    if (creditBackH > 0 && sale.customerId) {
      customers = customers.map((customer) =>
        customer.id === sale.customerId
          ? { ...customer, balanceH: customer.balanceH - creditBackH, updatedAt: now }
          : customer,
      );
    }

    const stillRemaining = remainingQuantities(sale, creditNotes);
    const fullyReturned = Object.values(stillRemaining).every((quantity) => quantity === 0);

    sales = sales.map((candidate) =>
      candidate.id === sale.id
        ? {
            ...candidate,
            status: fullyReturned ? 'returned' : 'partially_returned',
            updatedAt: now,
          }
        : candidate,
    );

    return note;
  },
};

export interface CustomerInput {
  nameAr: string;
  nameEn: string;
  phone: string;
  email: string;
  /** Credit ceiling in halalas. Zero means cash only. */
  creditLimitH: number;
  /** Balance the customer already owed before joining the system. */
  openingBalanceH: number;
  /** A VAT-registered business (standard tax invoices). */
  vatNumber?: string;
  crNumber?: string;
  buildingNumber?: string;
  street?: string;
  district?: string;
  city?: string;
  postalCode?: string;
}

export interface RecordPaymentInput {
  customerId: string;
  amountH: number;
  method: 'cash' | 'card';
  note: string;
  receivedBy: string;
  /** R-06: where cash goes. 'drawer' = the open day's drawer in this branch (its expected cash rises once); 'cash_box' =
      kept apart from the drawer (safe/back office). Default: the drawer when a day is open in the branch. */
  cashTo?: 'drawer' | 'cash_box';
  branchId?: string | null;
}

/**
 * What a customer owes, from the same records the statement shows: opening balance + credit sales − payments −
 * credit notes. The stored balanceH is only a running copy and can fall behind — an offline credit sale replayed later,
 * or another device saving the customers module first (it then reloads the server copy and the increment is lost) —
 * which showed SAR 0 owed next to a statement of SAR 5 (OFF-01).
 */
function ledgerH(id: string): number {
  let total = 0;
  for (const sale of sales) {
    if (sale.customerId !== id || sale.status === 'voided') continue;
    for (const payment of sale.payments) if (payment.method === 'credit') total += payment.amountH;
  }
  for (const payment of paymentsStore) if (payment.customerId === id) total -= payment.amountH;
  for (const note of creditNotes) {
    const back = refundParts(note).filter((p) => p.method === 'credit').reduce((sum, p) => sum + p.amountH, 0);
    if (back === 0) continue;
    if (sales.find((sale) => sale.id === note.saleId)?.customerId === id) total -= back;
  }
  return total;
}

/**
 * V119-06 (v1.20 retest): what is still to collect on one credit invoice. Payments are taken against the customer's
 * account, not an invoice, so the invoice's own credit payment is only what it started with. What the customer still
 * owes (their live balance — payments, returns, cancellations and refunds already in it) is spread over their open
 * credit invoices newest first: pay the full balance → 0 due everywhere; 40 owed, 10 paid → 30 on the newest.
 * Cancelled invoices owe nothing. Read-only.
 */
export function invoiceDueH(invoiceNumber: string): number {
  const sale = sales.find((x) => String(x.invoiceNumber) === String(invoiceNumber));
  if (!sale || sale.status === 'voided' || !sale.customerId) return 0;
  const onAccount = (x: Sale) => x.payments.filter((p) => p.method === 'credit').reduce((n, p) => n + p.amountH, 0);
  if (onAccount(sale) <= 0) return 0;
  const customer = customers.find((c) => c.id === sale.customerId);
  if (!customer) return onAccount(sale);
  let owed = Math.max(0, liveCustomer(customer).balanceH);
  const open = sales
    .filter((x) => x.customerId === sale.customerId && x.status !== 'voided' && onAccount(x) > 0)
    .sort((a, b) => String(b.soldAt).localeCompare(String(a.soldAt)));
  for (const x of open) {
    const returned = creditNotes.filter((n) => n.saleId === x.id).reduce((n, note) => n + note.totalH, 0);
    const due = Math.min(owed, Math.max(0, onAccount(x) - returned));
    if (x.id === sale.id) return due;
    owed -= due;
  }
  return 0;
}

export function liveCustomer(customer: Customer): Customer {
  const ledger = ledgerH(customer.id);
  /* Customers added before the opening balance was kept: what the stored copy holds beyond the statement is the opening. */
  const opening = customer.openingBalanceH ?? Math.max(0, customer.balanceH - ledger);
  const balanceH = opening + ledger;
  return balanceH === customer.balanceH ? customer : { ...customer, balanceH };
}

export const customerService = {
  async list(): Promise<Customer[]> {
    if (!USE_MOCKS) {
      /* The screens expect the whole list, not a page, so ask for a large one
         rather than changing a signature every caller relies on. */
      const page = await customerApi.list({ pageSize: 200 });
      return page.items.map(toCustomer);
    }

    await delay(120);
    return compareBy(customers.map(liveCustomer), 'nameEn', 'asc');
  },

  async get(id: string): Promise<Customer> {
    if (!USE_MOCKS) {
      return toCustomer(await customerApi.get(id));
    }

    await delay(100);
    const customer = customers.find((candidate) => candidate.id === id);
    if (!customer) throw notFound('Customer', id);
    return liveCustomer(customer);
  },

  async create(input: CustomerInput): Promise<Customer> {
    if (!USE_MOCKS) {
      /* Client-side validation stays: it produces per-field messages the form
         can attach to inputs, which a 422 cannot. The server validates again
         regardless — this is for the user, not for safety. */
      const created = await customerApi.create({
        nameAr: input.nameAr.trim(),
        nameEn: input.nameEn.trim(),
        phone: input.phone.trim() || null,
        email: input.email.trim() || null,
        vatNumber: input.vatNumber || null,
        customerType: input.vatNumber ? 'business' : 'individual',
        creditLimitH: input.creditLimitH,
      });

      return customerService.get(created.customerId);
    }

    await delay(340);

    const errors: Record<string, string[]> = {};
    if (!input.nameAr.trim()) errors.nameAr = ['Arabic name is required.'];
    if (!input.nameEn.trim()) errors.nameEn = ['English name is required.'];

    const phone = input.phone.trim();
    if (!phone) {
      errors.phone = ['A phone number is required so you can reach them about a balance.'];
    } else if (!phoneOk(phone)) {
      errors.phone = ['Enter a valid phone number (9 to 15 digits).'];
    } else if (customers.some((customer) => customer.phone.replace(/\s/g, '') === phone.replace(/\s/g, ''))) {
      errors.phone = ['Another customer already uses this number.'];
    }

    if (input.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
      errors.email = ['Enter a valid email address, or leave it empty.'];
    }

    if (input.creditLimitH < 0) errors.creditLimitH = ['A credit limit cannot be negative.'];
    if (input.openingBalanceH < 0) {
      errors.openingBalanceH = ['An opening balance cannot be negative.'];
    }
    if (input.openingBalanceH > 0 && input.openingBalanceH > input.creditLimitH) {
      errors.openingBalanceH = [
        'The opening balance is already above the credit limit. Raise the limit or lower the balance.',
      ];
    }

    if (Object.keys(errors).length > 0) throw validationFailed(errors);

    const now = timestamp();
    const created: Customer = {
      id: nextId('cus'),
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn.trim(),
      phone,
      email: input.email.trim(),
      balanceH: input.openingBalanceH,
      openingBalanceH: input.openingBalanceH,
      creditLimitH: input.creditLimitH,
      status: 'active',
      ...(input.vatNumber
        ? {
            vatNumber: input.vatNumber, crNumber: input.crNumber, buildingNumber: input.buildingNumber, street: input.street,
            district: input.district, city: input.city, postalCode: input.postalCode,
          }
        : {}),
      createdAt: now,
      updatedAt: now,
    };

    customers = [created, ...customers];
    return created;
  },

  async update(id: string, input: Omit<CustomerInput, 'openingBalanceH'>): Promise<Customer> {
    await delay(300);

    const existing = customers.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Customer', id);

    if (input.creditLimitH < liveCustomer(existing).balanceH) {
      throw new HttpError({
        status: 422,
        code: 'limit_below_balance',
        message:
          'The new limit is below what this customer already owes. Collect a payment first, or set a higher limit.',
        fieldErrors: { creditLimitH: ['Must be at least the current balance.'] },
      });
    }

    const updated: Customer = {
      ...existing,
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn.trim(),
      phone: input.phone.trim(),
      email: input.email.trim(),
      creditLimitH: input.creditLimitH,
      updatedAt: timestamp(),
    };

    customers = customers.map((candidate) => (candidate.id === id ? updated : candidate));
    return updated;
  },

  /** Take a payment against an outstanding balance. */
  /**
   * R-10: pay back credit a customer holds (a negative balance: they paid more than they now owe, e.g. a cancelled
   * invoice they had paid towards). Its own receipt; never more than the credit; cash comes out of the open drawer once
   * (or the cash box), card goes back through card. Ledger: Dr Receivables / Cr Cash or Card. Their balance returns
   * towards zero, and the statement shows it as "Credit refunded".
   */
  async refundCredit(input: RecordPaymentInput): Promise<CustomerPayment> {
    await delay(200);
    const found = customers.find((candidate) => candidate.id === input.customerId);
    if (!found) throw notFound('Customer', input.customerId);
    const customer = liveCustomer(found);
    const creditH = Math.max(0, -customer.balanceH);
    if (!Number.isInteger(input.amountH) || input.amountH <= 0) {
      throw new HttpError({ status: 422, code: 'invalid_amount', message: 'Enter an amount greater than zero.', fieldErrors: { amountH: ['Enter an amount greater than zero.'] } });
    }
    if (input.amountH > creditH) {
      throw new HttpError({ status: 422, code: 'more_than_credit', message: 'That is more than the credit this customer holds.', fieldErrors: { amountH: ['Cannot exceed the customer\'s credit.'] } });
    }
    const now = timestamp();
    receiptSequence += 1;
    const payment: CustomerPayment = {
      id: nextId('pay'), receiptNumber: String(receiptSequence), customerId: input.customerId, amountH: -input.amountH,
      method: input.method, note: input.note.trim(), receivedBy: input.receivedBy, receivedAt: now, createdAt: now, updatedAt: now, kind: 'refund',
    };
    if (input.method === 'cash') {
      const { restaurantSessionService } = await import('./index');
      const open = input.cashTo === 'cash_box' ? null : (await restaurantSessionService.status(input.branchId ?? null).catch(() => ({ session: null }))).session;
      if (open) {
        await restaurantSessionService.customerCash({ sessionId: open.id, receipt: payment.receiptNumber, amountH: input.amountH, direction: 'out', customer: customer.nameEn }, input.receivedBy);
        payment.cashTo = 'drawer'; payment.sessionNumber = open.number;
      } else payment.cashTo = 'cash_box';
    }
    paymentsStore = [payment, ...paymentsStore];
    await ledgerService.post({
      kind: 'customer_collection', sourceReference: payment.receiptNumber, sourceId: payment.id,
      description: `Credit refunded to ${customer.nameEn}`, actor: input.receivedBy,
      lines: [
        debit('1400', input.amountH, customer.nameEn),
        credit(input.method === 'cash' ? '1000' : '1100', input.amountH,
          input.method === 'cash' ? (payment.cashTo === 'drawer' ? `cash — drawer, day ${payment.sessionNumber}` : 'cash — cash box') : input.method),
      ],
    });
    customers = customers.map((candidate) => (candidate.id === input.customerId ? { ...candidate, balanceH: candidate.balanceH + input.amountH, updatedAt: now } : candidate));
    return payment;
  },

  async recordPayment(input: RecordPaymentInput): Promise<CustomerPayment> {
    if (!USE_MOCKS) {
      /* Goes through the collection procedure, which reduces the balance and
         posts to the ledger in one transaction. Updating the balance alone
         would leave the books disagreeing with the customer's account. */
      const posted = await customerApi.collect(input.customerId, {
        amountH: input.amountH,
        method: input.method,
        /* The form collects a note, which is what the reference column is
           for here. No branch is captured, so the collection is recorded
           against the business rather than a branch. */
        reference: input.note.trim() || null,
        branchId: null,
      });

      return {
        id: posted.entryId,
        customerId: input.customerId,
        amountH: input.amountH,
        method: input.method,
        receivedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as unknown as CustomerPayment;
    }

    await delay(360);

    const found = customers.find((candidate) => candidate.id === input.customerId);
    if (!found) throw notFound('Customer', input.customerId);
    const customer = liveCustomer(found);

    if (input.amountH <= 0) {
      throw new HttpError({
        status: 422,
        code: 'invalid_amount',
        message: 'Enter an amount greater than zero.',
        fieldErrors: { amountH: ['Enter an amount greater than zero.'] },
      });
    }

    if (input.amountH > customer.balanceH) {
      throw new HttpError({
        status: 422,
        code: 'overpayment',
        message:
          'That is more than this customer owes. Reduce the amount, or take the difference as a new sale.',
        fieldErrors: { amountH: ['Cannot exceed the outstanding balance.'] },
      });
    }

    const now = timestamp();
    receiptSequence += 1;

    const payment: CustomerPayment = {
      id: nextId('pay'),
      receiptNumber: String(receiptSequence),
      customerId: input.customerId,
      amountH: input.amountH,
      method: input.method,
      note: input.note.trim(),
      receivedBy: input.receivedBy,
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    /* R-06: cash taken at the till belongs in that day's drawer, or the drawer will be short by exactly this amount at
       closing. Recorded once per receipt on the server (a retry never doubles it); the ledger entry is still the only
       money entry (drawer movements are not posted), so nothing is counted twice. */
    if (input.method === 'cash') {
      const { restaurantSessionService } = await import('./index');
      const open = input.cashTo === 'cash_box' ? null : (await restaurantSessionService.status(input.branchId ?? null).catch(() => ({ session: null }))).session;
      if (open) {
        await restaurantSessionService.customerCash({ sessionId: open.id, receipt: payment.receiptNumber, amountH: input.amountH, direction: 'in', customer: customer.nameEn }, input.receivedBy);
        payment.cashTo = 'drawer'; payment.sessionNumber = open.number;
      } else payment.cashTo = 'cash_box';
    }

    paymentsStore = [payment, ...paymentsStore];

    await ledgerService.post({
      kind: 'customer_collection',
      sourceReference: payment.receiptNumber,
      sourceId: payment.id,
      description: `Collection from ${customer.nameEn}`,
      actor: input.receivedBy,
      lines: [
        debit(input.method === 'cash' ? '1000' : '1100', input.amountH,
          input.method === 'cash' ? (payment.cashTo === 'drawer' ? `cash — drawer, day ${payment.sessionNumber}` : 'cash — cash box') : input.method),
        credit('1400', input.amountH, customer.nameEn),
      ],
    });

    customers = customers.map((candidate) =>
      candidate.id === input.customerId
        ? { ...candidate, balanceH: candidate.balanceH - input.amountH, updatedAt: now }
        : candidate,
    );

    return payment;
  },

  /**
   * Full statement for a customer: credit sales, payments, and credit notes,
   * in date order with a running balance.
   */
  async statement(id: string): Promise<StatementEntry[]> {
    await delay(220);

    const customer = customers.find((candidate) => candidate.id === id);
    if (!customer) throw notFound('Customer', id);

    /* OPS-P0-07: a cancelled credit sale stays on the statement with its cancellation beside it, so the customer
       sees why a payment they made against it now shows as credit in their favour. Net effect on the balance: zero. */
    const onAccount = (sale: Sale) => sale.payments.filter((payment) => payment.method === 'credit').reduce((sum, payment) => sum + payment.amountH, 0);
    const mine = sales.filter((sale) => sale.customerId === id && sale.payments.some((payment) => payment.method === 'credit'));
    const creditSales: Omit<StatementEntry, 'balanceH'>[] = mine.map((sale) => ({
      id: sale.id,
      kind: 'credit_sale' as const,
      reference: sale.invoiceNumber,
      date: sale.soldAt,
      amountH: onAccount(sale),
      ...(sale.status === 'voided' ? { cancelled: true } : {}),
    }));
    const cancellations: Omit<StatementEntry, 'balanceH'>[] = mine.filter((sale) => sale.status === 'voided').map((sale) => ({
      id: `${sale.id}-cancel`,
      kind: 'cancellation' as const,
      reference: sale.invoiceNumber,
      date: sale.voidedAt ?? sale.soldAt,
      amountH: -onAccount(sale),
    }));

    const received = paymentsStore
      .filter((payment) => payment.customerId === id)
      .map((payment) => ({
        id: payment.id,
        kind: payment.kind === 'refund' ? ('refund' as const) : ('payment' as const),
        reference: payment.receiptNumber,
        date: payment.receivedAt,
        amountH: -payment.amountH,
      }));

    const credited = creditNotes
      .filter((note) => {
        const sale = sales.find((candidate) => candidate.id === note.saleId);
        return sale?.customerId === id && refundParts(note).some((p) => p.method === 'credit');
      })
      .map((note) => ({
        id: note.id,
        kind: 'credit_note' as const,
        reference: note.noteNumber,
        date: note.issuedAt,
        amountH: -refundParts(note).filter((p) => p.method === 'credit').reduce((sum, p) => sum + p.amountH, 0),
      }));

    return buildStatement([...creditSales, ...cancellations, ...received, ...credited]);
  },

  /** Aggregate figures for the receivables cards. */
  async receivablesSummary(): Promise<{
    outstandingH: number;
    withBalance: number;
    overLimit: number;
    collectedH: number;
  }> {
    if (!USE_MOCKS) {
      const rows = await customerApi.receivables();

      /* Derived from the rows rather than stored: a summary column would drift
         the moment a collection posted without updating it. */
      return {
        outstandingH: rows.reduce((sum, r) => sum + num(r.balanceH), 0),
        withBalance: rows.filter((r) => num(r.balanceH) > 0).length,
        overLimit: rows.filter((r) => num(r.balanceH) > num(r.creditLimitH)).length,
        collectedH: 0,
      };
    }

    await delay(140);
    const live = customers.map(liveCustomer);
    return {
      outstandingH: live.reduce((sum, customer) => sum + Math.max(0, customer.balanceH), 0),
      withBalance: live.filter((customer) => customer.balanceH > 0).length,
      overLimit: live.filter((customer) => customer.balanceH > customer.creditLimitH).length,
      collectedH: paymentsStore.filter((payment) => payment.kind !== 'refund').reduce((sum, payment) => sum + payment.amountH, 0),
    };
  },

  async payments(customerId: string): Promise<CustomerPayment[]> {
    await delay(120);
    return paymentsStore.filter((payment) => payment.customerId === customerId);
  },
};


/* ========================================================================== */
/* ZATCA e-invoice trail                                                       */
/* ========================================================================== */

export const zatcaService = {
  /**
   * Every stamped invoice, newest first, with its place in the hash chain.
   *
   * Pending invoices older than two minutes are marked reported on read: in
   * production a background job reports them to ZATCA, and the mock imitates
   * that job lazily rather than running a timer.
   */
  async list(query: { branchId?: string | null; status?: string; search?: string } = {}): Promise<ZatcaLogEntry[]> {
    await delay(200);

    const cutoff = Date.now() - 2 * 60_000;
    sales = sales.map((sale) =>
      sale.zatca?.reportingStatus === 'pending' && new Date(sale.soldAt).getTime() < cutoff
        ? { ...sale, zatca: { ...sale.zatca, reportingStatus: 'reported', reportedAt: new Date().toISOString() } }
        : sale,
    );

    return sales
      .filter((sale) => sale.zatca)
      .filter((sale) => inBranch(sale.branchId, query.branchId))
      .filter((sale) => !query.status || query.status === 'all' || sale.zatca?.reportingStatus === query.status)
      .filter(
        (sale) =>
          !query.search ||
          matches(`${sale.invoiceNumber} ${sale.zatca?.uuid ?? ''} ${sale.zatca?.icv ?? ''}`, query.search),
      )
      .map((sale) => ({
        saleId: sale.id,
        invoiceNumber: sale.invoiceNumber,
        branchId: sale.branchId,
        totalH: sale.totalH,
        taxH: sale.taxH,
        issuedAt: sale.soldAt,
        zatca: sale.zatca!,
      }));
  },

  /**
   * Walk the chain oldest to newest and confirm each invoice names its
   * predecessor's hash. A break means an invoice was removed or altered.
   */
  async verifyChain(): Promise<{ checked: number; breaks: { invoiceNumber: string; icv: number }[] }> {
    await delay(260);
    const ordered = sales.filter((sale) => sale.zatca).sort((a, b) => a.zatca!.icv - b.zatca!.icv);
    const breaks: { invoiceNumber: string; icv: number }[] = [];
    let previous = GENESIS_PIH;
    for (const sale of ordered) {
      if (sale.zatca!.previousInvoiceHash !== previous) {
        breaks.push({ invoiceNumber: sale.invoiceNumber, icv: sale.zatca!.icv });
      }
      previous = sale.zatca!.invoiceHash;
    }
    return { checked: ordered.length, breaks };
  },
};

/** Hybrid mode: sales are committed and numbered by the server; see services/hybrid/serverCore.ts. */
/**
 * R3-03: what commission is earned on. A bundle earns per part — each part's own rule on its allocated share (the line
 * discount spread the same way) — so a haircut in a package earns like a haircut, and nothing is counted twice.
 */
export function commissionLines(lines: SaleLine[]): { itemId: string; nameAr: string; nameEn: string; grossH: number; saleLineId: string; units: number; userId: string | null }[] {
  return lines.flatMap((line) => {
    const grossH = Math.round(line.unitPriceH * line.quantity) - line.discountH;
    const parts = line.components ?? [];
    const userId = line.servedByUserId ?? null;
    if (parts.length > 0 && parts.every((c) => typeof c.allocatedH === 'number')) {
      const weights = parts.map((c) => (c.allocatedH ?? 0) * (c.quantity ?? 1));
      const shares = allocateByWeight(grossH, weights);
      return parts.map((c, i) => ({ itemId: c.itemId, nameAr: c.nameAr, nameEn: c.nameEn, grossH: shares[i], saleLineId: line.id, units: (c.quantity ?? 1) * line.quantity, userId }));
    }
    /* HR-P0-01: units performed on this line (fixed-per-unit rules multiply by it). */
    return [{ itemId: line.itemId, nameAr: line.nameAr, nameEn: line.nameEn, grossH, saleLineId: line.id, units: line.quantity, userId }];
  });
}

export const salesService = SERVER_CORE ? hybridSales(baseSalesService) : baseSalesService;
export const returnsService = SERVER_CORE ? hybridReturns(baseReturnsService) : baseReturnsService;
