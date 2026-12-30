import { credit, debit, ledgerService } from './ledgerService';
import { saleLedgerLines, salesSnapshot } from './salesService';
import { reverseLines, type JournalEntry, type JournalLine } from '@/types/finance';
import { refundAccount, refundParts, type CreditNote, type Sale } from '@/types/sales';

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
  /** relink: the entry to point at the document. */
  entryId?: string;
}

const day = (iso: string) => iso.slice(0, 10);

function returnLines(note: CreditNote, sale: Sale | undefined): JournalLine[] {
  const costH = note.reason === 'damaged' ? 0 : note.lines.reduce((sum, line) => {
    const saleLine = sale?.lines.find((candidate) => candidate.id === line.saleLineId);
    return saleLine?.kind === 'product' ? sum + (saleLine.unitCostH ?? 0) * line.quantity : sum;
  }, 0);
  return [
    debit('4100', note.subtotalH, 'Sales returns'),
    debit('2100', note.taxH, 'Output VAT reversed'),
    ...refundParts(note).map((p) => credit(refundAccount(p.method), p.amountH, 'Refund')),
    debit('1200', costH, 'Returned to inventory'),
    credit('5100', costH, 'Cost of goods returned'),
  ].filter((line) => line.debitH > 0 || line.creditH > 0);
}

const entryTotalH = (entry: JournalEntry) => entry.lines.reduce((sum, line) => sum + line.debitH, 0);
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

/** An entry really is this sale's: same net and VAT, posted within 15 minutes of the sale (or linked by the sale's id). */
const fits = (e: JournalEntry, sale: Sale) =>
  (e.sourceId != null && e.sourceId === sale.id) ||
  (sumOf(e, '4100', 'creditH') === sale.subtotalH && sumOf(e, '2100', 'creditH') === sale.taxH &&
    Math.abs(new Date(e.postedAt).getTime() - new Date(sale.soldAt).getTime()) <= 15 * 60_000);

/**
 * NQA-02: which sale each sale entry really belongs to. Before 2026-12-30 a temporary till number could equal a real
 * invoice number, and renaming it moved other sales' entries too (17 entries pointed at 8 sales). An entry counts for
 * the sale it names only when it fits that sale; otherwise it is matched to the sale it does fit.
 */
const ambiguous = new Map<string, string[]>();

function matchEntries(s: State): { own: Map<string, JournalEntry>; moves: { entry: JournalEntry; sale: Sale }[]; strays: JournalEntry[] } {
  const own = new Map<string, JournalEntry>();
  const loose: JournalEntry[] = [];
  ambiguous.clear();
  const byNumber = new Map(s.sales.map((x) => [x.invoiceNumber, x]));
  const saleEntries = s.entries.filter((e) => e.kind === 'sale' && !e.reversesEntryId)
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt));
  for (const e of saleEntries) {
    const named = byNumber.get(e.sourceReference);
    if (named && !own.has(named.invoiceNumber) && fits(e, named)) own.set(named.invoiceNumber, e);
    else loose.push(e);
  }
  /* R-02: a loose entry is matched to the sale it fits most closely in time; repeated amounts (several SAR 25 sales)
     are paired nearest-first, one sale per entry. If two sales fit equally well (within a minute of each other), the
     link is not guessed: the entry is left for review. */
  const moves: { entry: JournalEntry; sale: Sale }[] = [];
  const strays: JournalEntry[] = [];
  const gap = (e: JournalEntry, x: Sale) => Math.abs(new Date(e.postedAt).getTime() - new Date(x.soldAt).getTime());
  const pairs = loose.flatMap((e) => s.sales.filter((x) => !own.has(x.invoiceNumber) && fits(e, x)).map((x) => ({ e, x, d: e.sourceId === x.id ? -1 : gap(e, x) })))
    .sort((a, b) => a.d - b.d);
  const placed = new Set<string>();
  for (const { e, x, d } of pairs) {
    if (placed.has(e.id) || own.has(x.invoiceNumber)) continue;
    const rival = pairs.find((p) => p.e.id === e.id && p.x.id !== x.id && !own.has(p.x.invoiceNumber) && d >= 0 && Math.abs(p.d - d) < 60_000);
    if (rival) { ambiguous.set(e.id, [x.invoiceNumber, rival.x.invoiceNumber]); continue; }
    placed.add(e.id); own.set(x.invoiceNumber, e);
    if (e.sourceReference !== x.invoiceNumber || e.sourceId !== x.id) moves.push({ entry: e, sale: x });
  }
  for (const e of loose) {
    if (placed.has(e.id)) continue;
    if (byNumber.has(e.sourceReference) || ambiguous.has(e.id)) strays.push(e);
  }
  return { own, moves, strays };
}

const saleEntry = (s: State, invoice: string) => matchEntries(s).own.get(invoice);
const voidEntry = (s: State, invoice: string) => s.entries.find((e) => e.kind === 'void' && e.sourceReference === invoice);
const returnEntry = (s: State, note: CreditNote) =>
  s.entries.find((e) => e.kind === 'return' && (e.sourceReference === note.noteNumber || e.description.includes(`Return ${note.noteNumber}`) || e.description.includes(`return ${note.noteNumber}`)));

/** What reconciling would do, without doing it. */
export async function planLedgerReconcile(): Promise<ReconcileItem[]> {
  const s = await state();
  const items: ReconcileItem[] = [];
  const { own, moves, strays } = matchEntries(s);
  const posted = new Set(own.keys());
  for (const { entry, sale } of moves) {
    /* R2-05: the evidence for every proposed link — immutable ids, source type, both times, the gap and the tenders —
       so the owner (and QA) can check each row before anything is posted. */
    const gapS = Math.round(Math.abs(new Date(entry.postedAt).getTime() - new Date(sale.soldAt).getTime()) / 1000);
    const tenders = (sale.payments ?? []).map((p) => `${p.method} ${(p.amountH / 100).toFixed(2)}`).join(' + ');
    items.push({ kind: 'relink', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.soldAt, entryId: entry.id,
      detail: `${entry.reference} (${entry.kind}, entry id ${entry.id}) now names ${entry.sourceReference}${entry.sourceId ? ` / id ${entry.sourceId}` : ' (no id)'} → invoice ${sale.invoiceNumber} / id ${sale.id}. `
        + `Posted ${entry.postedAt.slice(0, 19)}Z, sold ${sale.soldAt.slice(0, 19)}Z (${gapS}s apart); amount ${(entryTotalH(entry) / 100).toFixed(2)} = invoice ${(sale.totalH / 100).toFixed(2)}; tenders ${tenders || '—'}.` });
  }
  for (const entry of strays) {
    items.push({ kind: 'missing', document: entry.sourceReference, amountH: entryTotalH(entry), date: entry.postedAt,
      detail: ambiguous.has(entry.id)
        ? `${entry.reference} fits invoices ${ambiguous.get(entry.id)!.join(' and ')} equally (same amount, same minute): review it by hand (nothing is changed)`
        : `${entry.reference} names invoice ${entry.sourceReference} but its amounts or time do not match it: review it (nothing is changed)` });
  }
  for (const sale of s.sales) {
    if (posted.has(sale.invoiceNumber) || sale.status === 'voided') continue;
    items.push({ kind: 'missing', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.soldAt, detail: 'No entry of its own (may be in a summary entry): reported, not posted' });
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
/** R-02: a copy of the whole ledger, taken before a repair (the owner keeps it; nothing is changed without one). */
export async function ledgerBackup(): Promise<string> {
  const entries = await ledgerService.everything();
  return JSON.stringify({ takenAt: new Date().toISOString(), count: entries.length, entries }, null, 2);
}

/** After a repair: the checks the QA acceptance asks for. */
export async function verifyLedger(): Promise<{ pendingLinks: number; duplicates: number; balanced: boolean; distinctSaleSources: number }> {
  const s = await state();
  const { own, moves } = matchEntries(s);
  const sale = s.entries.filter((e) => e.kind === 'sale' && !e.reversesEntryId);
  const keys = sale.map((e) => e.sourceId ?? e.sourceReference);
  const debit = s.entries.reduce((n, e) => n + e.lines.reduce((m, l) => m + l.debitH, 0), 0);
  const credit = s.entries.reduce((n, e) => n + e.lines.reduce((m, l) => m + l.creditH, 0), 0);
  return { pendingLinks: moves.length, duplicates: keys.length - new Set(keys).size, balanced: debit === credit, distinctSaleSources: own.size };
}

export async function applyLedgerReconcile(actor: string): Promise<ReconcileItem[]> {
  const plan = await planLedgerReconcile();
  const done: ReconcileItem[] = [];
  for (const item of plan) {
    if (item.kind === 'missing') continue;
    const s = await state();
    if (item.kind === 'relink') {
      const sale = s.sales.find((x) => x.invoiceNumber === item.document);
      const move = sale && matchEntries(s).moves.find((m) => m.entry.id === item.entryId && m.sale.id === sale.id);
      if (!sale || !move) continue;
      if (ledgerService.relink(move.entry.id, sale.invoiceNumber, sale.id, move.entry.sourceReference, actor)) done.push(item);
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
