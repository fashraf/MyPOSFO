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

export interface State {
  entries: JournalEntry[];
  sales: Sale[];
  notes: CreditNote[];
}

async function state(): Promise<State> {
  const { sales, creditNotes } = salesSnapshot();
  return { entries: await ledgerService.everything(), sales, notes: creditNotes };
}

/** What an entry says was received, by account (cash 1000, card 1150, credit 1400). */
const takenBy = (e: JournalEntry) => ['1000', '1150', '1400'].map((code) => sumOf(e, code, 'debitH')).join('/');
/** What the sale says was received, the same way (cash is capped at the total: change is not revenue). */
const paidBy = (sale: Sale) => {
  const by = (m: string) => (sale.payments ?? []).filter((p) => p.method === m).reduce((n, p) => n + p.amountH, 0);
  /* Exactly as a sale posts: cash capped at the total (change is not revenue), card, customer credit. */
  return [Math.min(by('cash'), sale.totalH), by('card'), by('credit')].join('/');
};
const sameMoney = (e: JournalEntry, sale: Sale) => sumOf(e, '4100', 'creditH') === sale.subtotalH && sumOf(e, '2100', 'creditH') === sale.taxH;
/** R3-01: the tender must agree too (a SAR 25 card sale is never another SAR 25 cash sale's entry). Old entries without
    tender lines (all in one account) are compared on amount only. */
const sameTender = (e: JournalEntry, sale: Sale) => takenBy(e) === paidBy(sale) || ['1000', '1150', '1400'].filter((c) => sumOf(e, c, 'debitH') > 0).length === 0;

/**
 * FIN-01 (v1.16.0 round 4): which sale each sale entry really belongs to — one global assignment by strength of
 * evidence, never "first entry that names the invoice".
 *
 * Root cause of the round-4 finding: the old first pass let the earliest-posted entry that *named* an invoice claim it
 * if it was within 15 minutes. JE-1007 (posted 23:18, labelled "12") claimed invoice 12 (sold 23:24), so the correct
 * JE-1012 (23:24) was pushed out and then shown as fitting invoices 7 and 8 "equally".
 *
 * Evidence, strongest first (an entry and a sale are each used once):
 *   0  the entry already carries the sale's immutable id (sourceId)
 *   1  same net, VAT and tender, posted within 10 seconds of the sale (the till posts at the moment of sale)
 *   2  same net, VAT and tender within 15 minutes, and the entry names that invoice
 *   3  same net, VAT and tender within 15 minutes
 *   4  same net, VAT and tender the same day, and the only candidate both ways
 * Within a tier the closest time wins. If two sales are equally close for one entry (or two entries for one sale),
 * nothing is guessed: both stay for review. Matching is read-only; a repair only re-labels an entry (metadata, audited)
 * — it never posts revenue, never changes an amount and never touches an invoice or fiscal document.
 */
const ambiguous = new Map<string, string[]>();
/** Entries placed by the same-day pass (their evidence says so). */
const sameDay = new Set<string>();
/** Tier each placed entry was matched on (for the evidence line). */
const tierOf = new Map<string, number>();

let knownIds = new Set<string>();
const EXACT_MS = 10_000;
const WINDOW_MS = 15 * 60_000;
const gapMs = (e: JournalEntry, x: Sale) => Math.abs(new Date(e.postedAt).getTime() - new Date(x.soldAt).getTime());

function tier(e: JournalEntry, x: Sale): number | null {
  /* An entry linked by id belongs to that sale only. OPS-P0-10: an id no document has (the till's own id, kept when the
     server's id never came back to it) is not evidence either way — the entry is judged on money, tender and time. */
  if (e.sourceId != null && knownIds.has(String(e.sourceId))) return String(e.sourceId) === String(x.id) ? 0 : null;
  if (!sameMoney(e, x) || !sameTender(e, x)) return null;
  const g = gapMs(e, x);
  if (g <= EXACT_MS) return 1;
  if (g <= WINDOW_MS) return e.sourceReference === x.invoiceNumber ? 2 : 3;
  if (g <= 24 * 3600_000) return 4;
  return null;
}

function matchEntries(s: State): { own: Map<string, JournalEntry>; moves: { entry: JournalEntry; sale: Sale }[]; strays: JournalEntry[] } {
  const own = new Map<string, JournalEntry>();
  ambiguous.clear();
  sameDay.clear();
  tierOf.clear();
  knownIds = new Set(s.sales.map((x) => String(x.id)));
  const saleEntries = s.entries.filter((e) => e.kind === 'sale' && !e.reversesEntryId && !/^HIST-/.test(e.sourceReference ?? ''));
  const pairs = saleEntries.flatMap((e) => s.sales.map((x) => ({ e, x, t: tier(e, x), d: gapMs(e, x) })))
    .filter((p): p is { e: JournalEntry; x: Sale; t: number; d: number } => p.t !== null)
    .sort((a, b) => a.t - b.t || a.d - b.d);
  const placed = new Set<string>();
  /* Equally good alternatives (same tier, closeness within 3 s for exact matches, 60 s otherwise) are never guessed. */
  const close = (t: number, d1: number, d2: number) => Math.abs(d1 - d2) < (t <= 1 ? 3_000 : 60_000);
  const held = new Set<string>();
  for (const p of pairs) {
    const { e, x, t, d } = p;
    if (placed.has(e.id) || own.has(x.invoiceNumber) || held.has(e.id)) continue;
    if (t === 4) {
      /* same-day evidence only when unique both ways among what is still open */
      const forEntry = pairs.filter((q) => q.e.id === e.id && q.t === 4 && !own.has(q.x.invoiceNumber));
      const forSale = pairs.filter((q) => q.x.id === x.id && q.t === 4 && !placed.has(q.e.id) && !held.has(q.e.id));
      if (forEntry.length !== 1 || forSale.length !== 1) continue;
    } else if (t > 0) {
      const rival = pairs.find((q) => q.e.id === e.id && q.x.id !== x.id && q.t === t && !own.has(q.x.invoiceNumber) && close(t, q.d, d));
      const rivalEntry = pairs.find((q) => q.x.id === x.id && q.e.id !== e.id && q.t === t && !placed.has(q.e.id) && !held.has(q.e.id) && close(t, q.d, d));
      if (rival || rivalEntry) {
        held.add(e.id);
        ambiguous.set(e.id, rival ? [x.invoiceNumber, rival.x.invoiceNumber] : [x.invoiceNumber]);
        continue;
      }
    }
    placed.add(e.id); own.set(x.invoiceNumber, e); tierOf.set(e.id, t);
    if (t === 4) sameDay.add(e.id);
  }
  const moves: { entry: JournalEntry; sale: Sale }[] = [];
  for (const [inv, e] of own) {
    const x = s.sales.find((y) => y.invoiceNumber === inv)!;
    /* A correct label is left alone (an older entry simply has no id yet): only a wrong label is proposed. */
    if (e.sourceReference !== x.invoiceNumber || (e.sourceId != null && String(e.sourceId) !== String(x.id))) moves.push({ entry: e, sale: x });
  }
  /* Every sale entry that still belongs to no document is reported, with why. */
  const strays = saleEntries.filter((e) => !placed.has(e.id));
  return { own, moves, strays };
}

const saleEntry = (s: State, invoice: string) => matchEntries(s).own.get(invoice);
const voidEntry = (s: State, invoice: string) => s.entries.find((e) => e.kind === 'void' && e.sourceReference === invoice);
const returnEntry = (s: State, note: CreditNote) =>
  s.entries.find((e) => e.kind === 'return' && (e.sourceReference === note.noteNumber || e.description.includes(`Return ${note.noteNumber}`) || e.description.includes(`return ${note.noteNumber}`)));

/** What reconciling would do, without doing it. */
export async function planLedgerReconcile(): Promise<ReconcileItem[]> {
  return planFrom(await state());
}

/** FIN-01: the same plan from given entries and documents (pure: the sanity run checks it on the QA scenario). */
export function planFrom(s: State): ReconcileItem[] {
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
        + `Posted ${entry.postedAt.slice(0, 19)}Z, sold ${sale.soldAt.slice(0, 19)}Z (${gapS}s apart); entry revenue + VAT ${((sumOf(entry, '4100', 'creditH') + sumOf(entry, '2100', 'creditH')) / 100).toFixed(2)} = invoice total ${(sale.totalH / 100).toFixed(2)} (the entry's debit total also carries cost of goods, so it is not compared); tenders ${tenders || '—'}. Its money is already in the ledger: only the reference changes.`
        + [' Matched by the immutable sale id.', ' Matched within seconds by net, VAT and tender.', ' Matched within 15 minutes by net, VAT and tender, and the entry names this invoice.',
           ' Matched within 15 minutes by net, VAT and tender: the closest, with no equal alternative.', ' Matched on the same day by net, VAT and tender: the only candidate both ways.'][tierOf.get(entry.id) ?? 3] });
  }
  for (const entry of strays) {
    items.push({ kind: 'missing', document: entry.sourceReference, amountH: entryTotalH(entry), date: entry.postedAt,
      entryId: entry.id,
      detail: ambiguous.has(entry.id)
        ? `${entry.reference} (entry id ${entry.id}) fits invoice${ambiguous.get(entry.id)!.length > 1 ? 's' : ''} ${ambiguous.get(entry.id)!.join(' and ')} equally well as another candidate (same amount, tender and closeness): left for review (nothing is changed)`
        : `${entry.reference} (entry id ${entry.id}, posted ${entry.postedAt.slice(0, 19)}Z, net ${(sumOf(entry, '4100', 'creditH') / 100).toFixed(2)}, VAT ${(sumOf(entry, '2100', 'creditH') / 100).toFixed(2)}, taken ${takenBy(entry)}) names ${entry.sourceReference || '—'} and fits no single document: its revenue is in the ledger; review it (nothing is changed)` });
  }
  for (const sale of s.sales) {
    if (posted.has(sale.invoiceNumber) || sale.status === 'voided') continue;
    /* R3-01: say where this document's revenue most likely is, so it can be checked rather than taken on trust. */
    const near = strays.filter((e) => sameMoney(e, sale))
      .sort((a, b) => Math.abs(new Date(a.postedAt).getTime() - new Date(sale.soldAt).getTime()) - Math.abs(new Date(b.postedAt).getTime() - new Date(sale.soldAt).getTime()))[0];
    const hint = near
      ? ` Closest unmatched entry with the same net and VAT: ${near.reference} (entry id ${near.id}, names ${near.sourceReference || '—'}, posted ${near.postedAt.slice(0, 19)}Z, taken ${takenBy(near)} vs paid ${paidBy(sale)}).`
      : ' No unmatched entry has the same net and VAT.';
    items.push({ kind: 'missing', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.soldAt,
      detail: `Invoice ${sale.invoiceNumber} / id ${sale.id}, sold ${sale.soldAt.slice(0, 19)}Z, net ${(sale.subtotalH / 100).toFixed(2)}, VAT ${(sale.taxH / 100).toFixed(2)}, paid ${paidBy(sale)}: no entry of its own.${hint} Reported, not posted (posting could count its revenue twice).` });
  }
  for (const sale of s.sales) {
    if (sale.status === 'voided' && posted.has(sale.invoiceNumber) && !voidEntry(s, sale.invoiceNumber)) {
      items.push({ kind: 'void', document: sale.invoiceNumber, amountH: sale.totalH, date: sale.voidedAt ?? sale.updatedAt, detail: 'Cancelled, but its entry was never reversed' });
    }
  }
  for (const note of s.notes) {
    if (!returnEntry(s, note)) {
      const sale = s.sales.find((x) => x.id === note.saleId);
      if (sale && !posted.has(sale.invoiceNumber) && sale.status !== 'voided') {
        /* OPS-P0-10: the sale itself is already on the list; its return is the same gap, not another document. */
        const flagged = items.find((item) => item.kind === 'missing' && item.document === sale.invoiceNumber && !item.entryId);
        if (flagged) { flagged.detail += ` Its return ${note.noteNumber} is covered by the same finding.`; continue; }
      }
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

/**
 * R3-01: totals first. Sales revenue (4100) and VAT (2100) in the ledger against the documents (active sales, minus
 * returns): when these agree, "no entry of its own" means the entry is there under another name, not that money is missing.
 */
export async function revenueCheck(): Promise<{ documentsNetH: number; ledgerNetH: number; documentsVatH: number; ledgerVatH: number }> {
  return revenueFrom(await state());
}

export function revenueFrom(s: State): { documentsNetH: number; ledgerNetH: number; documentsVatH: number; ledgerVatH: number } {
  const active = s.sales.filter((x) => x.status !== 'voided');
  const documentsNetH = active.reduce((n, x) => n + x.subtotalH, 0) - s.notes.reduce((n, x) => n + x.subtotalH, 0);
  const documentsVatH = active.reduce((n, x) => n + x.taxH, 0) - s.notes.reduce((n, x) => n + x.taxH, 0);
  const kinds = new Set(['sale', 'void', 'return']);
  /* Only the period the documents on this device cover (the app keeps the recent ones), and only entries that belong to
     a document — monthly summaries of older history are not documents and are left out on both sides. */
  /* FIN-01: the till posts within a second either side of the sale time, so the window opens 15 minutes before the
     first sale (the round-4 false SAR 25 gap was JE-1001, posted a second before invoice 1's sale time). */
  const first = s.sales.reduce((m, x) => (x.soldAt < m ? x.soldAt : m), new Date().toISOString());
  const from = new Date(new Date(first).getTime() - WINDOW_MS).toISOString();
  const rel = s.entries.filter((e) => kinds.has(e.kind) && e.postedAt >= from && !/^HIST-/.test(e.sourceReference ?? ''));
  const net = (code: string) => rel.reduce((n, e) => n + sumOf(e, code, 'creditH') - sumOf(e, code, 'debitH'), 0);
  return { documentsNetH, ledgerNetH: net('4100'), documentsVatH, ledgerVatH: net('2100') };
}
