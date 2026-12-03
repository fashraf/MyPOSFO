import { credit, debit, ledgerService } from './ledgerService';
import { saleLedgerLines, salesSnapshot } from './salesService';
import { reverseLines, type JournalEntry, type JournalLine } from '@/types/finance';
import type { CreditNote, Sale } from '@/types/sales';

/*
 * WEB-01 (historical): bring the ledger in line with the documents without touching what is already posted.
 *
 *   1. Re-link: an entry posted under the till's temporary number (before the server's number came back) gets the
 *      real invoice number, when amount, VAT and time match one sale exactly. Nothing is posted.
 *   2. Missing cancel: a cancelled sale whose entry was never reversed gets the reversing "void" entry. A cancelled
 *      sale that never posted needs nothing (posting and reversing would net to zero).
 *   3. Missing return: a credit note with no "return" entry, on a sale that is in the ledger, gets it, with the same
 *      lines a return posts today.
 *   A sale with no entry of its own is only reported ("missing"), never posted: it may be inside a summary entry
 *   (history, opening balances) or posted elsewhere, and posting it again would count its revenue twice.
 *
 * Every step checks again just before posting, so running it twice (or on two devices) never posts anything twice.
 * Original entries are never edited or deleted; corrections are new entries that say what they correct.
 */

export type ReconcileKind = 'relink' | 'void' | 'return' | 'missing';
export interface ReconcileItem {
  kind: ReconcileKind;
  document: string;
  /** Value of the correction (document total). */
  amountH: number;
  date: string;
  detail: string;
}

const day = (iso: string) => iso.slice(0, 10);

function returnLines(note: CreditNote, sale: Sale | undefined): JournalLine[] {
  const costH = note.reason === 'damaged' ? 0 : note.lines.reduce((sum, line) => {
    const saleLine = sale?.lines.find((candidate) => candidate.id === line.saleLineId);
    return saleLine?.kind === 'product' ? sum + (saleLine.unitCostH ?? 0) * line.quantity : sum;
  }, 0);
  const refundAccount = note.refundMethod === 'cash' ? '1000' : note.refundMethod === 'credit' ? '1400' : '1150';
  return [
    debit('4100', note.subtotalH, 'Sales returns'),
    debit('2100', note.taxH, 'Output VAT reversed'),
    credit(refundAccount, note.totalH, 'Refund'),
    debit('1200', costH, 'Returned to inventory'),
    credit('5100', costH, 'Cost of goods returned'),
  ].filter((line) => line.debitH > 0 || line.creditH > 0);
}

const sumOf = (entry: JournalEntry, code: string, side: 'debitH' | 'creditH') =>
  entry.lines.filter((line) => line.accountCode === code).reduce((total, line) => total + line[side], 0);

interface State {
  entries: JournalEntry[];
  sales: Sale[];
  notes: CreditNote[];
}

async function state(): Promise<State> {
  const { sales, creditNotes } = salesSnapshot();
  return { entries: await ledgerService.everything(), sales, notes: creditNotes };
}

const saleEntry = (s: State, invoice: string) => s.entries.find((e) => e.kind === 'sale' && e.sourceReference === invoice && !e.reversesEntryId);
const voidEntry = (s: State, invoice: string) => s.entries.find((e) => e.kind === 'void' && e.sourceReference === invoice);
const returnEntry = (s: State, note: CreditNote) =>
  s.entries.find((e) => e.kind === 'return' && (e.sourceReference === note.noteNumber || e.description.includes(`Return ${note.noteNumber}`) || e.description.includes(`return ${note.noteNumber}`)));

/** A sale entry posted under a temporary number that matches this sale exactly (amounts, VAT, within 15 minutes). */
function orphanFor(s: State, sale: Sale, taken: Set<string>): JournalEntry | undefined {
  const invoices = new Set(s.sales.map((x) => x.invoiceNumber));
  return s.entries.find((e) =>
    e.kind === 'sale' && !e.reversesEntryId && !invoices.has(e.sourceReference) && !taken.has(e.id) &&
    sumOf(e, '4100', 'creditH') === sale.subtotalH && sumOf(e, '2100', 'creditH') === sale.taxH &&
    Math.abs(new Date(e.postedAt).getTime() - new Date(sale.soldAt).getTime()) <= 15 * 60_000);
}

/** What reconciling would do, without doing it. */
export async function planLedgerReconcile(): Promise<ReconcileItem[]> {
  const s = await state();
  const items: ReconcileItem[] = [];
  const taken = new Set<string>();
  const posted = new Set<string>();
  for (const sale of s.sales) {
    if (saleEntry(s, sale.invoiceNumber)) { posted.add(sale.invoiceNumber); continue; }
    const orphan = orphanFor(s, sale, taken);
    if (orphan) {
      taken.add(orphan.id); posted.add(sale.invoiceNumber);
      items.push({ kind: 'relink', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.soldAt, detail: `${orphan.reference} was posted as ${orphan.sourceReference}` });
    } else if (sale.status !== 'voided') {
      items.push({ kind: 'missing', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.soldAt, detail: 'No entry of its own (may be in a summary entry): reported, not posted' });
    }
  }
  for (const sale of s.sales) {
    if (sale.status === 'voided' && posted.has(sale.invoiceNumber) && !voidEntry(s, sale.invoiceNumber)) {
      items.push({ kind: 'void', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.voidedAt ?? sale.updatedAt, detail: 'Cancelled, but its entry was never reversed' });
    }
  }
  for (const note of s.notes) {
    if (!returnEntry(s, note)) {
      const sale = s.sales.find((x) => x.id === note.saleId);
      if (!sale || !posted.has(sale.invoiceNumber)) {
        items.push({ kind: 'missing', document: note.noteNumber, amountH: note.totalH, date: note.issuedAt, detail: `Return on invoice ${sale?.invoiceNumber ?? '?'}, whose sale is not in the ledger: reported, not posted` });
        continue;
      }
      items.push({ kind: 'return', document: note.noteNumber, amountH: note.totalH, date: note.issuedAt, detail: `Return on invoice ${sale?.invoiceNumber ?? '?'} was never posted` });
    }
  }
  return items;
}

/** Post the corrections (re-checking each one first). Returns what was actually done. */
export async function applyLedgerReconcile(actor: string): Promise<ReconcileItem[]> {
  const plan = await planLedgerReconcile();
  const done: ReconcileItem[] = [];
  for (const item of plan) {
    if (item.kind === 'missing') continue;
    const s = await state();
    if (item.kind === 'relink') {
      const sale = s.sales.find((x) => x.invoiceNumber === item.document);
      if (!sale || saleEntry(s, sale.invoiceNumber)) continue;
      const orphan = orphanFor(s, sale, new Set());
      if (!orphan) continue;
      ledgerService.relabel('sale', orphan.sourceReference, sale.invoiceNumber);
      done.push(item);
    } else if (item.kind === 'void') {
      const sale = s.sales.find((x) => x.invoiceNumber === item.document);
      if (!sale || voidEntry(s, sale.invoiceNumber)) continue;
      const reversed = await ledgerService.voidPosting('sale', sale.invoiceNumber, `cancelled ${day(item.date)}, posted late by reconciliation`, actor);
      if (!reversed) {
        if (!saleEntry(s, sale.invoiceNumber)) continue;
        await ledgerService.post({
          kind: 'void', sourceReference: sale.invoiceNumber, actor, branchId: sale.branchId ?? null,
          description: `Cancel sale ${sale.invoiceNumber} (cancelled ${day(item.date)}, posted late by reconciliation)`,
          lines: reverseLines(saleLedgerLines(sale)),
        });
      }
      done.push(item);
    } else {
      const note = s.notes.find((x) => x.noteNumber === item.document);
      if (!note || returnEntry(s, note)) continue;
      const sale = s.sales.find((x) => x.id === note.saleId);
      if (!sale || !saleEntry(s, sale.invoiceNumber)) continue;
      await ledgerService.post({
        kind: 'return', sourceReference: note.noteNumber, actor, branchId: sale?.branchId ?? null,
        description: `Return ${note.noteNumber} on invoice ${sale?.invoiceNumber ?? '?'} of ${day(note.issuedAt)} (posted late by reconciliation)`,
        lines: returnLines(note, sale),
      });
      done.push(item);
    }
  }
  return done;
}
