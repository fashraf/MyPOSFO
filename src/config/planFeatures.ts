/**
 * Which plan feature each page needs. The server refuses the writes behind these features too (402); this is what
 * shows a lock and an upgrade page instead of a screen that would only fail. Longest prefix wins.
 */
const ROUTE_FEATURE: [string, string][] = [
  ['/inventory/restock', 'purchasing'],
  ['/inventory', 'inventory_expenses'],
  ['/ingredients', 'inventory_expenses'],
  ['/vendors', 'purchasing'],
  ['/finance/expenses', 'inventory_expenses'],
  ['/finance/payables', 'purchasing'],
  ['/finance/credit', 'credit_sales'],
  ['/finance/receivables', 'credit_sales'],
  ['/finance/profit-loss', 'profit_reports'],
  ['/finance/commission-rules', 'profit_reports'],
  ['/finance/commission', 'profit_reports'],
  ['/finance/periods', 'profit_reports'],
  ['/finance/recurring', 'renewals_backup'],
  ['/finance/ledger', 'owner_summary'],
  ['/finance/branches', 'owner_summary'],
  ['/roles', 'staff_permissions'],
];

export function featureForPath(path: string): string | null {
  let best: [string, string] | null = null;
  for (const entry of ROUTE_FEATURE) {
    const [prefix] = entry;
    if ((path === prefix || path.startsWith(`${prefix}/`)) && (!best || prefix.length > best[0].length)) best = entry;
  }
  /* The finance overview is the owner's daily summary; its sub-pages above have their own feature. */
  if (!best && (path === '/finance' || path === '/finance/')) return 'owner_summary';
  return best?.[1] ?? null;
}
