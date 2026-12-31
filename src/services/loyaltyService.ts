import { DATA_SOURCE } from '@/config/env';
import { api } from './apiClient';
import { registerSlice } from './mock/db';
import { salesSnapshot } from './salesService';
import type { Sale } from '@/types/sales';

/**
 * K-04 loyalty, phase 1 — earn only, no redemption.
 *
 * - A customer earns whole points on a sale that is fully paid now (nothing on account): total in SAR × points per SAR.
 * - The points are fixed once, on the sale itself (`loyaltyPoints`); on the server they are worked out inside the
 *   sale's own transaction, so a resent or replayed sale never earns twice.
 * - The balance is read from the documents: earned on each sale, a return's share taken back when items come back
 *   (never more than was earned), and whatever is left taken back if the sale is cancelled. No separate balance can drift.
 */

export interface LoyaltySettings {
  enabled: boolean;
  /** Points per SAR 1 paid (e.g. 1 = 1 point per riyal). */
  pointsPerSar: number;
}
export interface LoyaltyRow {
  kind: 'earned' | 'cancelled' | 'returned';
  points: number;
  invoiceNo: number | string;
  /** Invoice number, or the credit note for a return. */
  document: string;
  at: string | null;
}
export interface LoyaltyAccount {
  balance: number;
  history: LoyaltyRow[];
}

let settings: LoyaltySettings = { enabled: false, pointsPerSar: 1 };

registerSlice('loyalty', {
  capture: () => settings,
  restore: (s: LoyaltySettings) => {
    settings = { enabled: Boolean(s?.enabled), pointsPerSar: Number(s?.pointsPerSar) > 0 ? Number(s.pointsPerSar) : 1 };
  },
  seed: () => {
    settings = { enabled: false, pointsPerSar: 1 };
  },
});

/** Points a sale earns with these settings (the server applies the same rule and its figure is the one kept). */
export function pointsFor(sale: Pick<Sale, 'customerId' | 'totalH' | 'payments'>, s: LoyaltySettings = settings): number {
  if (!s.enabled || !sale.customerId || sale.totalH <= 0) return 0;
  if ((sale.payments ?? []).some((p) => p.method === 'credit')) return 0;
  const rate = s.pointsPerSar > 0 && s.pointsPerSar <= 100 ? s.pointsPerSar : 0;
  return Math.floor((sale.totalH / 100) * rate);
}

/** The same reading as the server's, from the sales and credit notes this device holds (demo and offline). */
export function accountFrom(sales: Sale[], notes: { saleId: string; noteNumber: string; totalH: number; issuedAt: string }[], customerId: string): LoyaltyAccount {
  const history: LoyaltyRow[] = [];
  let balance = 0;
  for (const sale of sales.filter((x) => x.customerId === customerId)) {
    const earned = sale.loyaltyPoints ?? 0;
    if (earned <= 0) continue;
    history.push({ kind: 'earned', points: earned, invoiceNo: sale.invoiceNumber, document: sale.invoiceNumber, at: sale.soldAt });
    balance += earned;
    /* Returns take back their share (never more than was earned); a cancellation takes back whatever is left. */
    let back = 0;
    for (const note of notes.filter((n) => n.saleId === sale.id).sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))) {
      const share = Math.min(sale.totalH > 0 ? Math.round((earned * note.totalH) / sale.totalH) : 0, earned - back);
      if (share <= 0) continue;
      back += share;
      history.push({ kind: 'returned', points: -share, invoiceNo: sale.invoiceNumber, document: note.noteNumber, at: note.issuedAt });
    }
    if (sale.status === 'voided' && earned - back > 0) {
      history.push({ kind: 'cancelled', points: -(earned - back), invoiceNo: sale.invoiceNumber, document: sale.invoiceNumber, at: sale.voidedAt ?? sale.soldAt });
      back = earned;
    }
    balance -= back;
  }
  history.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  return { balance, history };
}

export const loyaltyService = {
  settings(): LoyaltySettings {
    return { ...settings };
  },

  async save(next: LoyaltySettings): Promise<LoyaltySettings> {
    const rate = Number(next.pointsPerSar);
    if (!(rate > 0 && rate <= 100)) throw new Error('Points per SAR must be more than 0 and at most 100.');
    settings = { enabled: Boolean(next.enabled), pointsPerSar: rate };
    return { ...settings };
  },

  pointsFor,

  /** A customer's balance and history: from the server when there is one (every sale, not only recent ones). */
  async account(customerId: string): Promise<LoyaltyAccount> {
    if (DATA_SOURCE !== 'mock') {
      const r = await api.get<{ balance: number; history: { kind: LoyaltyRow['kind']; points: number; invoiceNo: number; document: string; at: string | null }[] }>(
        `/api/loyalty/customers/${encodeURIComponent(customerId)}`);
      return { balance: r.balance, history: r.history };
    }
    const { sales, creditNotes } = salesSnapshot();
    return accountFrom(sales, creditNotes, customerId);
  },
};
