/**
 * The server refused something because of the plan (HTTP 402: feature not in the plan, subscription ended, Free
 * sales used up, branch limit). The app shell listens and shows the reason with a way to the plans page.
 */
export interface PlanBlock {
  code: 'plan_required' | 'subscription_expired' | 'sales_cap_reached' | 'plan_limit' | string;
  feature?: string | null;
  messageEn?: string;
  messageAr?: string;
}

const listeners = new Set<(b: PlanBlock) => void>();

export function onPlanBlock(listener: (b: PlanBlock) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyPlanBlock(payload: unknown): void {
  const b = payload as PlanBlock | null;
  if (!b?.code) return;
  for (const l of listeners) l(b);
}
