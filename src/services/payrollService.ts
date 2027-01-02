import { SAMPLE_ACTIVITY } from '@/config/env';
import { USE_MOCKS } from '@/config/env';
import { commissionRuleApi, financeApi, payrollApi } from './api';
import { invalidate } from './dataVersion';
import { num, str } from './mappers/saleMappers';
import type {
  CommissionEntry,
  CommissionRule,
  OpeningBalances,
  PayrollLine,
  PayrollRun,
} from '@/types/finance';
import {
  commissionForH,
  netPayH,
  openingEquityH,
  ruleApplies,
  ruleSpecificity,
} from '@/types/finance';
import { credit, debit, ledgerService } from './ledgerService';
import { HttpError } from './http';
import { delay, nextId, timestamp, validationFailed, clone } from './mock/store';
import { registerSlice } from './mock/db';

/** R-01: what the legacy commission check needs from sales and returns. */
export interface LegacySale { id: string; invoiceNumber: string; status: string; soldAt: string;
  lines: { id: string; itemId: string; quantity: number; components?: { itemId: string }[] }[] }
export interface LegacyNote { saleId: string; noteNumber: string; lines: { saleLineId: string; quantity: number }[] }
export interface LegacyCommissionFix { entryId: string; userId: string; invoiceNumber: string; saleId: string; earnedH: number;
  alreadyH: number; backH: number; paid: boolean; why: string; proof: string }

/* ------------------------------------------------------------------ */
/* Opening balances                                                    */
/* ------------------------------------------------------------------ */

let posted: (OpeningBalances & { postedAt: string; actor: string }) | null = null;

export const openingBalanceService = {
  async get(): Promise<(OpeningBalances & { postedAt: string; actor: string }) | null> {
    await delay(120);
    return posted;
  },

  /**
   * Post the starting position.
   *
   * Once only: opening balances are the line before which nothing is recorded,
   * and posting a second set would double every asset. Correcting one means
   * reversing the entry in the ledger, like any other mistake.
   */
  async post(input: OpeningBalances & { actor: string }): Promise<OpeningBalances> {
    await delay(420);

    if (posted) {
      throw new HttpError({
        status: 409,
        code: 'already_posted',
        message:
          'Opening balances have already been posted. Reverse the entry in the ledger to correct them.',
      });
    }

    const negative = Object.entries(input).find(
      ([key, value]) => typeof value === 'number' && value < 0 && key !== 'vatH',
    );
    if (negative) {
      throw validationFailed({ [negative[0]]: ['Opening balances cannot be negative.'] });
    }

    const { equityH } = openingEquityH(input);

    /* Whatever does not net out lands in suspense, so the entry balances and
       an accountant can reclassify it later. */
    await ledgerService.post({
      kind: 'opening_balance',
      sourceReference: 'OPENING',
      description: 'Opening balances',
      postedAt: new Date(`${input.asOf}T00:00:00.000Z`).toISOString(),
      actor: input.actor,
      lines: [
        debit('1000', input.cashH, 'Opening cash'),
        debit('1100', input.bankH, 'Opening bank'),
        debit('1200', input.inventoryH, 'Opening inventory'),
        debit('1400', input.receivablesH, 'Opening receivables'),
        credit('2000', input.payablesH, 'Opening payables'),
        credit('2100', Math.max(0, input.vatH), 'Opening VAT'),
        debit('1300', Math.max(0, -input.vatH), 'Opening input VAT'),
        equityH >= 0
          ? credit('3900', equityH, 'Opening equity')
          : debit('3900', Math.abs(equityH), 'Opening equity'),
      ],
    });

    posted = { ...input, postedAt: timestamp(), actor: input.actor };
    return input;
  },
};

/* ------------------------------------------------------------------ */
/* Commission                                                          */
/* ------------------------------------------------------------------ */

/* HR-P0-02: no commission is assumed. A new business starts with no rules and commission switched OFF; the owner
   turns it on (Finance → Commission) and writes the rules. Businesses that already used it keep it on (see restore). */
let rules: CommissionRule[] = [];

let entries: CommissionEntry[] = [];

/** HR-P0-02: the business-level switch, with who changed it and when (history kept, newest first). */
export interface CommissionSwitch {
  enabled: boolean;
  changedAt: string | null;
  changedBy: string | null;
  history: { enabled: boolean; at: string; by: string }[];
}
let commissionSwitch: CommissionSwitch = { enabled: false, changedAt: null, changedBy: null, history: [] };

export const commissionService = {
  /** Is commission on for this business? (OFF: selling and "Served by" work as usual; nothing new is earned.) */
  settings(): CommissionSwitch {
    return commissionSwitch;
  },

  /** Turn commission on or off. Only what is sold after the change follows it: nothing is backfilled or removed. */
  async setEnabled(enabled: boolean, actor: string): Promise<CommissionSwitch> {
    await delay(120);
    if (commissionSwitch.enabled === enabled) return commissionSwitch;
    const at = timestamp();
    commissionSwitch = { enabled, changedAt: at, changedBy: actor, history: [{ enabled, at, by: actor }, ...commissionSwitch.history].slice(0, 200) };
    invalidate('payroll');
    return commissionSwitch;
  },

  /**
   * Hybrid: the server gave the sale its own id and number. Commission frozen under the till's temporary id must follow,
   * or a later return (made against the server's id) finds nothing to take back (HR-P0-01, commission stayed 7 after
   * three returns).
   */
  /** A person's id changed (a staff record got a sign-in): their earnings and pay profile follow. */
  relabelUser(fromId: string, toId: string): void {
    if (!toId || fromId === toId) return;
    entries = entries.map((entry) => (entry.userId === fromId ? { ...entry, userId: toId, updatedAt: timestamp() } : entry));
    rules = rules.map((rule) => (rule.userIds.includes(fromId) ? { ...rule, userIds: rule.userIds.map((u) => (u === fromId ? toId : u)) } : rule));
    if (profiles[fromId]) { profiles = { ...profiles, [toId]: profiles[fromId] }; delete profiles[fromId]; }
    invalidate('payroll'); void delay(0);
  },

  relabelSale(fromId: string, toId: string | null | undefined, invoiceNumber?: string | null): void {
    if (!toId || fromId === toId) return;
    let changed = false;
    entries = entries.map((entry) => {
      if (entry.saleId !== fromId) return entry;
      changed = true;
      return { ...entry, saleId: toId, invoiceNumber: invoiceNumber ?? entry.invoiceNumber, updatedAt: timestamp() };
    });
    if (changed) { invalidate('payroll'); void delay(0); }
  },

  async rules(): Promise<CommissionRule[]> {
    if (!USE_MOCKS) {
      const rows = await commissionRuleApi.list();
      return rows.map(toRule);
    }

    await delay(120);
    return rules;
  },

  async saveRule(input: Omit<CommissionRule, 'id' | 'createdAt' | 'updatedAt'>): Promise<CommissionRule> {
    if (!USE_MOCKS) {
      const saved = await commissionRuleApi.create({
        basis: String((input as unknown as Record<string, unknown>).basis ?? 'percent_of_sale'),
        value: Number((input as unknown as Record<string, unknown>).value ?? 0),
        isActive: true,
      });

      const rows = await commissionRuleApi.list();
      const found = rows.map(toRule).find((r) => r.id === saved.ruleId);
      if (!found) throw new Error('The rule was saved but could not be read back.');
      return found;
    }

    await delay(280);

    if (input.value <= 0) {
      throw validationFailed({ value: ['Enter a value above zero.'] });
    }
    if (input.basis === 'percentage' && input.value > 100 * 100) {
      throw validationFailed({ value: ['A commission cannot exceed 100%.'] });
    }

    const now = timestamp();
    const created: CommissionRule = {
      ...input,
      id: nextId('crl'),
      createdAt: now,
      updatedAt: now,
    };

    rules = [...rules, created];
    return created;
  },

  /** The most specific rule covering this person and service. */
  resolveRule(userId: string, itemId: string): CommissionRule | null {
    const candidates = rules
      .filter((rule) => ruleApplies(rule, userId, itemId))
      .sort((a, b) => ruleSpecificity(b) - ruleSpecificity(a));

    return candidates[0] ?? null;
  },

  async updateRule(
    id: string,
    input: Omit<CommissionRule, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<CommissionRule> {
    await delay(280);

    const existing = rules.find((rule) => rule.id === id);
    if (!existing) {
      throw new HttpError({ status: 404, code: 'not_found', message: 'Rule not found.' });
    }

    if (input.value <= 0) {
      throw validationFailed({ value: ['Enter a value above zero.'] });
    }
    if (input.basis === 'percentage' && input.value > 100 * 100) {
      throw validationFailed({ value: ['A commission cannot exceed 100%.'] });
    }

    /* Editing a rule changes future sales only. Commission already earned was
       frozen at the moment of sale and is deliberately left alone. */
    const updated: CommissionRule = { ...existing, ...input, updatedAt: timestamp() };
    rules = rules.map((rule) => (rule.id === id ? updated : rule));
    return updated;
  },

  /**
   * HR-P0-02: a rule used by earned commission is never deleted (history points at it): it is switched off, which
   * stops new earnings only. An unused rule is deleted.
   */
  async removeRule(id: string): Promise<'deleted' | 'deactivated'> {
    await delay(240);
    if (entries.some((entry) => entry.ruleId === id)) {
      rules = rules.map((rule) => (rule.id === id ? { ...rule, status: 'inactive', updatedAt: timestamp() } : rule));
      return 'deactivated';
    }
    rules = rules.filter((rule) => rule.id !== id);
    return 'deleted';
  },

  /** Switch one rule on or off (future sales only). */
  async setRuleStatus(id: string, status: 'active' | 'inactive'): Promise<CommissionRule> {
    await delay(160);
    const existing = rules.find((rule) => rule.id === id);
    if (!existing) throw new HttpError({ status: 404, code: 'not_found', message: 'Rule not found.' });
    const updated: CommissionRule = { ...existing, status, updatedAt: timestamp() };
    rules = rules.map((rule) => (rule.id === id ? updated : rule));
    return updated;
  },

  /**
   * Freeze commission for a sale.
   *
   * Called at the moment of sale with the figure computed from the rules as
   * they stand then. Nothing recomputes it afterwards.
   */
  async recordForSale(input: {
    saleId: string;
    invoiceNumber: string;
    /** The order's "Served by" — used for lines without their own provider. */
    userId: string | null;
    lines: { itemId: string; nameAr: string; nameEn: string; grossH: number; saleLineId?: string; units?: number; userId?: string | null }[];
  }): Promise<CommissionEntry[]> {
    /* HR-P0-02: switched off → nothing is earned (attribution is still recorded on the sale itself). */
    if (!commissionSwitch.enabled) return [];
    const now = timestamp();
    const created: CommissionEntry[] = [];

    for (const line of input.lines) {
      const earner = line.userId ?? input.userId;
      if (!earner) continue;
      const rule = commissionService.resolveRule(earner, line.itemId);
      if (!rule) continue;

      /* HR-P0-01: a fixed amount is per unit performed (2 × SAR 5 = 10), not per line. */
      const amountH = commissionForH(rule, line.grossH, line.units ?? 1);
      if (amountH <= 0) continue;

      created.push({
        id: nextId('cme'),
        saleId: input.saleId,
        invoiceNumber: input.invoiceNumber,
        userId: earner,
        units: line.units ?? 1,
        ruleId: rule.id,
        itemId: line.itemId,
        itemNameAr: line.nameAr,
        itemNameEn: line.nameEn,
        lineGrossH: line.grossH,
        amountH,
        basis: rule.basis,
        rateAtSale: rule.value,
        earnedAt: now,
        payrollRunId: null,
        ...(line.saleLineId ? { saleLineId: line.saleLineId } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }

    entries = [...created, ...entries];
    return created;
  },

  /**
   * R3-03: take commission back when a sale is cancelled or items are returned. Each earned entry gets a negative entry
   * for the share given back (`share` = 0…1 of that entry), never more than is left, so running it twice (or a second
   * partial return) cannot take back more than was earned. Paid or not, the reversal comes off the next payroll.
   */
  reverseForSale(input: { saleId: string; reason: string; share: (entry: CommissionEntry) => number }): CommissionEntry[] {
    const now = timestamp();
    const created: CommissionEntry[] = [];
    for (const entry of entries.filter((e) => e.saleId === input.saleId && !e.reversesEntryId && e.amountH > 0)) {
      const already = entries.filter((e) => e.reversesEntryId === entry.id).reduce((n, e) => n - e.amountH, 0);
      const back = Math.min(entry.amountH - already, Math.round(entry.amountH * Math.max(0, Math.min(1, input.share(entry)))));
      if (back <= 0) continue;
      created.push({
        ...entry, id: nextId('cme'), amountH: -back, lineGrossH: -Math.round(entry.lineGrossH * back / entry.amountH),
        reversesEntryId: entry.id, earnedAt: now, payrollRunId: null, createdAt: now, updatedAt: now,
        itemNameEn: `${entry.itemNameEn} (${input.reason})`, itemNameAr: `${entry.itemNameAr} (${input.reason})`,
      });
    }
    entries = [...created, ...entries];
    return created;
  },

  /**
   * R-01: commission earned before v1.18 still carries the till's own sale id, so returns and cancellations never found
   * it. This finds, read-only, what each such entry should have given back — proved by invoice number, the item on the
   * invoice and the time it was earned — and proposes one reversal per entry for the owner to confirm. Nothing is
   * deleted or overwritten; paid history stays; a reversal of paid commission comes off the next payroll (clawback).
   * Running it again proposes nothing.
   */
  planLegacy(sales: LegacySale[], notes: LegacyNote[]): LegacyCommissionFix[] {
    const byId = new Map(sales.map((sale) => [String(sale.id), sale]));
    const byInvoice = new Map<string, LegacySale[]>();
    for (const sale of sales) byInvoice.set(String(sale.invoiceNumber), [...(byInvoice.get(String(sale.invoiceNumber)) ?? []), sale]);
    const fixes: LegacyCommissionFix[] = [];
    for (const entry of entries.filter((e) => !e.reversesEntryId && e.amountH > 0)) {
      let sale = byId.get(String(entry.saleId));
      let proof = 'sale id';
      if (!sale) {
        /* Legacy id: the invoice must be unique, carry the same item and be sold within 15 minutes of the earning. */
        const candidates = (byInvoice.get(String(entry.invoiceNumber)) ?? []).filter((x) =>
          x.lines.some((l) => l.itemId === entry.itemId || (l.components ?? []).some((c) => c.itemId === entry.itemId))
          && Math.abs(new Date(x.soldAt).getTime() - new Date(entry.earnedAt).getTime()) <= 15 * 60_000);
        if (candidates.length !== 1) continue;
        sale = candidates[0];
        proof = `invoice ${sale.invoiceNumber}, item on the invoice, earned ${Math.round(Math.abs(new Date(sale.soldAt).getTime() - new Date(entry.earnedAt).getTime()) / 1000)}s after the sale`;
      }
      let share = 0; let why = '';
      if (sale.status === 'voided') { share = 1; why = `invoice ${sale.invoiceNumber} was cancelled`; }
      else {
        const saleNotes = notes.filter((n) => String(n.saleId) === String(sale!.id));
        const line = entry.saleLineId ? sale.lines.find((l) => l.id === entry.saleLineId) : sale.lines.find((l) => l.itemId === entry.itemId || (l.components ?? []).some((c) => c.itemId === entry.itemId));
        if (line && line.quantity > 0) {
          const back = saleNotes.flatMap((n) => n.lines).filter((l) => l.saleLineId === line.id).reduce((n, l) => n + l.quantity, 0);
          share = Math.min(1, back / line.quantity);
        }
        if (share > 0) why = `returned on ${saleNotes.map((n) => n.noteNumber).join(', ')} (${Math.round(share * 100)}% of the line)`;
      }
      if (share <= 0) continue;
      const already = entries.filter((e) => e.reversesEntryId === entry.id).reduce((n, e) => n - e.amountH, 0);
      const back = Math.min(entry.amountH - already, Math.round(entry.amountH * share)) ;
      if (back <= 0) continue;
      fixes.push({ entryId: entry.id, userId: entry.userId, invoiceNumber: sale.invoiceNumber, saleId: String(sale.id), earnedH: entry.amountH,
        alreadyH: already, backH: back, paid: entry.payrollRunId != null, why, proof });
    }
    return fixes;
  },

  /** R-01: post the confirmed reversals (append-only; each names the entry it reverses and why). Idempotent. */
  async applyLegacy(fixes: LegacyCommissionFix[], actor: string): Promise<CommissionEntry[]> {
    const now = timestamp();
    const created: CommissionEntry[] = [];
    for (const fix of fixes) {
      const entry = entries.find((e) => e.id === fix.entryId);
      if (!entry) continue;
      const already = entries.filter((e) => e.reversesEntryId === entry.id).reduce((n, e) => n - e.amountH, 0);
      const back = Math.min(entry.amountH - already, fix.backH);
      if (back <= 0) continue;
      const note = `legacy reconciliation: ${fix.why}; confirmed by ${actor}`;
      created.push({ ...entry, id: nextId('cme'), amountH: -back, lineGrossH: -Math.round(entry.lineGrossH * back / entry.amountH),
        reversesEntryId: entry.id, earnedAt: now, payrollRunId: null, createdAt: now, updatedAt: now,
        itemNameEn: `${entry.itemNameEn} (${note})`, itemNameAr: `${entry.itemNameAr} (${note})` });
    }
    entries = [...created, ...entries];
    invalidate('payroll');
    await delay(0);
    return created;
  },

  async list(userId?: string, period?: string): Promise<CommissionEntry[]> {
    if (!USE_MOCKS) {
      const rows = await financeApi.commission({ userId, month: period });
      return rows.map((row) => ({
        id: str(row.entryId),
        userId: str(row.userId),
        saleId: str(row.saleId),
        ruleId: str(row.ruleId),
        amountH: num(row.amountH),
        period: str(row.period),
        /* Claimed means it has been paid through a payroll run. Absent is
           unclaimed, not zero. */
        isPaid: Boolean(row.claimedAtUtc),
        createdAt: str(row.createdAtUtc),
        updatedAt: str(row.createdAtUtc),
      })) as unknown as CommissionEntry[];
    }

    await delay(160);

    return entries.filter((entry) => {
      if (userId && entry.userId !== userId) return false;
      if (period && entry.earnedAt.slice(0, 7) !== period) return false;
      return true;
    });
  },

  /** Unpaid commission per employee for a period. */
  async unpaidFor(period: string): Promise<Record<string, number>> {
    await delay(140);

    return entries
      .filter((entry) => entry.payrollRunId === null && entry.earnedAt.slice(0, 7) === period)
      .reduce<Record<string, number>>((totals, entry) => {
        totals[entry.userId] = (totals[entry.userId] ?? 0) + entry.amountH;
        return totals;
      }, {});
  },

  /** Mark commission as settled by a payroll run. */
  async markPaid(period: string, runId: string): Promise<void> {
    const now = timestamp();
    entries = entries.map((entry) =>
      entry.payrollRunId === null && entry.earnedAt.slice(0, 7) === period
        ? { ...entry, payrollRunId: runId, updatedAt: now }
        : entry,
    );
  },
};

/* ------------------------------------------------------------------ */
/* Payroll                                                             */
/* ------------------------------------------------------------------ */

let runs: PayrollRun[] = [];

/** HR-P0-06: what each person is paid, set by the owner (no invented SAR 4,000). Absent = not set. */
export interface PayProfile { baseSalaryH: number; allowancesH: number; deductionsH: number; updatedAt: string; updatedBy: string }
let profiles: Record<string, PayProfile> = {};
/** HR-P0-06: a payroll draft survives a reload (one per month) until it is paid or discarded. */
export interface PayrollDraft { lines: PayrollLine[]; savedAt: string; savedBy: string }
let drafts: Record<string, PayrollDraft> = {};
let runSequence = 100;
/* Tenant state, owned by the mock database (see mock/db.ts). The values above
   are this module's factory defaults; each tenant starts from a copy. */
type PostedOpening = (OpeningBalances & { postedAt: string; actor: string }) | null;
const INITIAL_PAYROLL = clone({ posted: posted as PostedOpening, rules, entries, runs, runSequence });

registerSlice('payroll', {
  capture: () => ({ posted, rules, entries, runs, runSequence, commissionSwitch, profiles, drafts }),
  restore: (s: typeof INITIAL_PAYROLL) => {
    if (!s || typeof s !== 'object') throw new Error('payroll snapshot is malformed');
    posted = s.posted ?? INITIAL_PAYROLL.posted;
    rules = s.rules ?? INITIAL_PAYROLL.rules;
    entries = s.entries ?? INITIAL_PAYROLL.entries;
    runs = s.runs ?? INITIAL_PAYROLL.runs;
    runSequence = s.runSequence ?? INITIAL_PAYROLL.runSequence;
    profiles = (s as { profiles?: typeof profiles }).profiles ?? {};
    drafts = (s as { drafts?: typeof drafts }).drafts ?? {};
    /* HR-P0-02 migration, behaviour kept: a business saved before the switch existed and already using commission
       (its own rules, or anything earned) stays ON; one that only had the old built-in 20% default, and never earned
       anything, starts OFF and that default rule is dropped. */
    const saved = (s as { commissionSwitch?: CommissionSwitch }).commissionSwitch;
    if (saved) commissionSwitch = saved;
    else {
      const own = rules.filter((rule) => rule.id !== 'crl_default');
      const used = entries.length > 0;
      if (!used) rules = own;
      commissionSwitch = { enabled: used || own.length > 0, changedAt: null, changedBy: null, history: [] };
    }
  },
  seed: (tenantId) => {
    void tenantId;
    const initial = clone(INITIAL_PAYROLL);
    posted = SAMPLE_ACTIVITY ? initial.posted : null;
    rules = SAMPLE_ACTIVITY ? initial.rules : [];
    entries = SAMPLE_ACTIVITY ? initial.entries : [];
    runs = SAMPLE_ACTIVITY ? initial.runs : [];
    runSequence = initial.runSequence;
  },
});


export const payrollService = {
  async list(): Promise<PayrollRun[]> {
    if (!USE_MOCKS) {
      const rows = await payrollApi.runs(null);
      return rows.map((row) => ({
        id: str(row.runId),
        reference: str(row.reference),
        periodMonth: str(row.periodMonth),
        branchId: (row.branchId as string | null) ?? null,
        status: str(row.status, 'draft'),
        totalH: num(row.totalH),
        paidOn: row.paidOn ? str(row.paidOn).slice(0, 10) : null,
        employeeCount: num(row.employeeCount),
        salariesH: num(row.salariesH),
        commissionH: num(row.commissionH),
        deductionsH: num(row.deductionsH),
        createdAt: str(row.createdAtUtc),
        updatedAt: str(row.updatedAtUtc),
      })) as unknown as PayrollRun[];
    }

    await delay(160);
    return [...runs].sort((a, b) => b.period.localeCompare(a.period));
  },

  /**
   * Build a draft for a period.
   *
   * Commission is pulled from what was actually frozen at each sale, not
   * recalculated — which is the whole reason it was frozen.
   */
  /** HR-P0-06: everyone's pay profile (salary, allowances, recurring deductions). */
  profiles(): Record<string, PayProfile> {
    return profiles;
  },

  async setProfile(userId: string, input: { baseSalaryH: number; allowancesH: number; deductionsH: number }, actor: string): Promise<PayProfile> {
    await delay(140);
    if ([input.baseSalaryH, input.allowancesH, input.deductionsH].some((v) => !Number.isFinite(v) || v < 0)) {
      throw validationFailed({ baseSalaryH: ['Amounts cannot be negative.'] });
    }
    const profile: PayProfile = { ...input, updatedAt: timestamp(), updatedBy: actor };
    profiles = { ...profiles, [userId]: profile };
    invalidate('payroll');
    return profile;
  },

  /** HR-P0-06: the saved draft for a month (it used to vanish on reload). */
  savedDraft(period: string): PayrollDraft | null {
    return drafts[period] ?? null;
  },

  async saveDraft(period: string, lines: PayrollLine[], actor: string): Promise<PayrollDraft> {
    await delay(80);
    const draft: PayrollDraft = { lines, savedAt: timestamp(), savedBy: actor };
    drafts = { ...drafts, [period]: draft };
    return draft;
  },

  async discardDraft(period: string): Promise<void> {
    await delay(80);
    const next = { ...drafts };
    delete next[period];
    drafts = next;
  },

  async draft(input: {
    period: string;
    staff: { userId: string; nameAr: string; nameEn: string; baseSalaryH: number; allowancesH?: number; deductionsH?: number; noProfile?: boolean }[];
  }): Promise<PayrollLine[]> {
    if (!USE_MOCKS) {
      /* The procedure builds the lines from salaries and unclaimed commission,
         replacing any earlier draft for the month. Drafting twice is normal —
         a manager reruns it after a salary change. */
      const drafted = await payrollApi.draft(input.period, null);
      const run = await payrollApi.run(drafted.runId);

      return ((run.lines as Record<string, unknown>[] | undefined) ?? []).map((line) => ({
        userId: str(line.userId),
        nameAr: str(line.nameAr),
        nameEn: str(line.nameEn),
        baseSalaryH: num(line.baseSalaryH),
        commissionH: num(line.commissionH),
        allowancesH: num(line.allowancesH),
        deductionsH: num(line.deductionsH),
        /* Derived, never stored: a net column would disagree with its own
           parts the first time one of them was edited. */
        netH: num(line.baseSalaryH) + num(line.commissionH)
            + num(line.allowancesH) - num(line.deductionsH),
        note: str(line.note),
      })) as unknown as PayrollLine[];
    }

    await delay(240);

    const commissions = await commissionService.unpaidFor(input.period);

    return input.staff.map((member) => {
      const line = {
        userId: member.userId,
        nameAr: member.nameAr,
        nameEn: member.nameEn,
        baseSalaryH: member.baseSalaryH,
        allowancesH: member.allowancesH ?? 0,
        commissionH: commissions[member.userId] ?? 0,
        deductionsH: member.deductionsH ?? 0,
        ...(member.noProfile ? { noProfile: true } : {}),
      };
      return { ...line, netPayH: netPayH(line) };
    });
  },

  /** Post the run: salaries and commission become an expense, cash goes out. */
  /**
   * V119-05: what a saved draft says each person earned in commission vs. what they are owed now (returns and
   * cancellations reverse commission after the draft was built). Empty = the draft is current.
   */
  async staleness(period: string, lines: PayrollLine[]): Promise<{ userId: string; draftH: number; nowH: number }[]> {
    const now = await commissionService.unpaidFor(period);
    const users = new Set([...lines.map((l) => l.userId), ...Object.keys(now).filter((u) => (now[u] ?? 0) !== 0)]);
    return [...users]
      .map((userId) => ({ userId, draftH: lines.find((l) => l.userId === userId)?.commissionH ?? 0, nowH: now[userId] ?? 0 }))
      .filter((row) => row.draftH !== row.nowH);
  },

  async pay(input: {
    period: string;
    lines: PayrollLine[];
    paidOn: string;
    actor: string;
  }): Promise<PayrollRun> {
    if (!USE_MOCKS) {
      /* Marks the commission claimed and posts the entry. Irreversible by
         design: paid wages are not un-paid, they are corrected by an
         adjustment. */
      const runs = await payrollApi.runs(null);
      const draft = (runs as Record<string, unknown>[])
        .find((r) => str(r.periodMonth) === input.period && str(r.status) === 'draft');

      if (!draft) {
        throw new Error('No draft payroll exists for that month. Draft it first.');
      }

      await payrollApi.pay(str(draft.runId), input.paidOn);
      invalidate('ledger');

      return toRun(await payrollApi.run(str(draft.runId)));
    }

    await delay(460);

    /* V119-05: never pay from an out-of-date draft — commission may have been reversed since it was built. */
    const stale = await payrollService.staleness(input.period, input.lines);
    if (stale.length > 0) {
      throw new HttpError({
        status: 409,
        code: 'draft_stale',
        message: 'Commission changed since this draft was built. Update the draft before paying.',
      });
    }

    if (runs.some((run) => run.period === input.period && run.status === 'paid')) {
      throw new HttpError({
        status: 409,
        code: 'already_paid',
        message: 'Payroll for this period has already been paid.',
      });
    }

    const salariesH = input.lines.reduce((sum, line) => sum + line.baseSalaryH + (line.allowancesH ?? 0), 0);
    const commissionH = input.lines.reduce((sum, line) => sum + line.commissionH, 0);
    const deductionsH = input.lines.reduce((sum, line) => sum + line.deductionsH, 0);
    const totalH = input.lines.reduce((sum, line) => sum + line.netPayH, 0);

    if (totalH <= 0) {
      throw validationFailed({ lines: ['There is nothing to pay for this period.'] });
    }

    runSequence += 1;
    const now = timestamp();

    const run: PayrollRun = {
      id: nextId('pay'),
      reference: `PR-${runSequence}`,
      period: input.period,
      lines: input.lines,
      totalH,
      status: 'paid',
      paidOn: input.paidOn,
      actor: input.actor,
      createdAt: now,
      updatedAt: now,
    };

    /* Deductions reduce what is paid out but not what was earned, so they
       credit the expense back rather than being netted off the salary line. */
    await ledgerService.post({
      kind: 'payroll',
      sourceReference: run.reference,
      sourceId: run.id,
      description: `Payroll ${input.period}`,
      postedAt: new Date(`${input.paidOn}T00:00:00.000Z`).toISOString(),
      actor: input.actor,
      lines: [
        debit('6200', salariesH, 'Salaries'),
        /* Commission taken back for returns (after an earlier payment) comes off this run as a credit. */
        debit('6300', Math.max(0, commissionH), 'Commission'),
        credit('6300', Math.max(0, -commissionH), 'Commission returned'),
        credit('6200', deductionsH, 'Deductions'),
        credit('1100', totalH, 'Paid from bank'),
      ],
    });

    await commissionService.markPaid(input.period, run.id);

    runs = [run, ...runs];
    const next = { ...drafts };
    delete next[input.period];
    drafts = next;
    return run;
  },
};


/** One payroll run, with its lines. */
function toRun(row: Record<string, unknown>): PayrollRun {
  const lines = (row.lines as Record<string, unknown>[] | undefined) ?? [];

  return {
    id: str(row.runId),
    reference: str(row.reference),
    periodMonth: str(row.periodMonth),
    branchId: (row.branchId as string | null) ?? null,
    status: str(row.status, 'draft'),
    paidOn: row.paidOn ? str(row.paidOn).slice(0, 10) : null,
    lines: lines.map((line) => ({
      userId: str(line.userId),
      nameAr: str(line.nameAr),
      nameEn: str(line.nameEn),
      baseSalaryH: num(line.baseSalaryH),
      commissionH: num(line.commissionH),
      allowancesH: num(line.allowancesH),
      deductionsH: num(line.deductionsH),
      /* Derived, never stored: a net column would disagree with its own parts
         the first time one of them was edited. */
      netH: num(line.baseSalaryH) + num(line.commissionH)
          + num(line.allowancesH) - num(line.deductionsH),
      note: str(line.note),
    })),
    totalH: num(row.totalH),
    createdAt: str(row.createdAtUtc),
    updatedAt: str(row.updatedAtUtc),
  } as unknown as PayrollRun;
}


/**
 * A commission rule row.
 *
 * The rule holds the rate; `fin.CommissionEntry` holds what was actually earned
 * at each sale. Editing a rule never changes past entries — that would rewrite
 * what someone was told they had earned.
 */
function toRule(row: Record<string, unknown>): CommissionRule {
  const pick = (k: string) => row[k] ?? row[k.charAt(0).toUpperCase() + k.slice(1)];

  return {
    id: str(pick('ruleId')),
    basis: str(pick('basis'), 'percent_of_sale'),
    value: num(pick('value')),
    status: pick('isActive') === false ? 'inactive' : 'active',
    createdAt: str(pick('createdAtUtc')),
    updatedAt: str(pick('updatedAtUtc')),
  } as unknown as CommissionRule;
}
