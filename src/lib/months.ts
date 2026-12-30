/**
 * Calendar months as "YYYY-MM", counted by month number, never with Date#setMonth: from the 29th–31st, setMonth(-1)
 * overflows (30 March → "30 February" → 2 March), which listed a month twice and skipped another (NQA-23 retest).
 * Uses the local calendar, not UTC (toISOString would shift a Riyadh evening into the next day/month).
 */
export function monthsAgo(count: number, from: Date = new Date()): string {
  const m = from.getFullYear() * 12 + from.getMonth() - count;
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
}

/** The current month and the ones before it, newest first. */
export function recentMonths(count: number, from: Date = new Date()): string[] {
  return Array.from({ length: count }, (_, index) => monthsAgo(index, from));
}
