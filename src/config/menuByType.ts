import { industryFor, type IndustryId } from '@/features/help/industries';

/** The kinds of business offered at sign-up (labels: auth.businessTypes.*). */
export const BUSINESS_TYPES = [
  'retail', 'grocery', 'restaurant', 'cafe', 'bakery', 'barber', 'salon', 'laundry', 'repair', 'professional', 'education', 'wholesale', 'other',
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/**
 * Menu entries an owner may switch on or off (ids from config/navigation.ts). Dashboard, Point of Sale, Sales,
 * people, roles, branches, company and settings are always there: a business cannot run without them.
 * Must match MenuEntries in MyPosAPI BusinessEndpoints.
 */
export const MENU_TOGGLES = [
  'kitchen', 'collection', 'restaurant', 'catalog', 'inventory', 'ingredients', 'vendors', 'customers', 'discounts', 'finance', 'zatca', 'bills', 'devices',
] as const;
export type MenuToggle = (typeof MENU_TOGGLES)[number];

/**
 * What each kind of business does not need by default. A kitchen screen and ingredients mean nothing to a barber;
 * a laundry keeps "Collection" (ready → picked up) but not the kitchen. Everything else stays on.
 */
const OFF_BY_DEFAULT: Record<IndustryId, MenuToggle[]> = {
  food: [],
  retail: ['kitchen', 'collection', 'ingredients'],
  beauty: ['kitchen', 'collection', 'ingredients'],
  laundry: ['kitchen', 'ingredients'],
  services: ['kitchen', 'collection', 'ingredients'],
  more: ['kitchen', 'ingredients'],
};

export type MenuOverrides = Partial<Record<MenuToggle, boolean>>;

/** Is this entry on by default for this business type? (No type yet → everything on, as before.) */
export function defaultOn(type: string | null | undefined, entry: MenuToggle): boolean {
  const industry = industryFor(type);
  if (!industry) return true;
  return !OFF_BY_DEFAULT[industry.id].includes(entry);
}

/** The menu entries to hide: the type's defaults, then the owner's own choices on top. */
export function hiddenEntries(type: string | null | undefined, overrides: MenuOverrides): Set<string> {
  const hidden = new Set<string>();
  for (const entry of MENU_TOGGLES) {
    const on = overrides[entry] ?? defaultOn(type, entry);
    if (!on) hidden.add(entry);
  }
  /* "ZATCA" covers both its pages: setup and ZATCA Detail. */
  if (hidden.has('zatca')) hidden.add('zatcaLog');
  return hidden;
}

/** Drop choices that equal the default, so changing the type later moves the menu with it. */
export function minimalOverrides(type: string | null | undefined, wanted: Record<MenuToggle, boolean>): MenuOverrides {
  const out: MenuOverrides = {};
  for (const entry of MENU_TOGGLES) if (wanted[entry] !== defaultOn(type, entry)) out[entry] = wanted[entry];
  return out;
}

/* ───────────────────────────────────────────── checkout by business type ── */

export type Requirement = 'off' | 'optional' | 'required';
export const CHECKOUT_ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'] as const;
export type CheckoutOrderType = (typeof CHECKOUT_ORDER_TYPES)[number];

/**
 * What the checkout asks for, per kind of business. Set in Ayn → Menu by business type → Checkout (must match
 * CheckoutRules in MyPosAPI BusinessEndpoints); a type not set there uses the recommendation below.
 *  - orderTypes: the order types offered (none = every sale is a counter sale, no order-type cards);
 *  - customer: off (walk-in only), optional, required (name and mobile before payment, e.g. laundry);
 *  - servedBy: who did the work (barbers, salons): off, optional, required.
 */
export interface CheckoutRules {
  orderTypes: CheckoutOrderType[];
  defaultOrderType: CheckoutOrderType;
  customer: Requirement;
  servedBy: Requirement;
}

const CHECKOUT_BY_INDUSTRY: Record<IndustryId, CheckoutRules> = {
  food: { orderTypes: ['dine_in', 'takeaway', 'delivery'], defaultOrderType: 'takeaway', customer: 'optional', servedBy: 'off' },
  retail: { orderTypes: [], defaultOrderType: 'takeaway', customer: 'optional', servedBy: 'off' },
  beauty: { orderTypes: [], defaultOrderType: 'takeaway', customer: 'optional', servedBy: 'required' },
  /* R-09: who handled the order is the owner's choice in a laundry too (Off / Optional / Required in Settings). */
  laundry: { orderTypes: [], defaultOrderType: 'takeaway', customer: 'required', servedBy: 'optional' },
  services: { orderTypes: [], defaultOrderType: 'takeaway', customer: 'required', servedBy: 'optional' },
  more: { orderTypes: [], defaultOrderType: 'takeaway', customer: 'optional', servedBy: 'optional' },
};

/** The recommendation for a business type (no type known: the restaurant layout, as before). */
export function checkoutDefaults(type: string | null | undefined): CheckoutRules {
  const industry = industryFor(type);
  return { ...(industry ? CHECKOUT_BY_INDUSTRY[industry.id] : CHECKOUT_BY_INDUSTRY.food) };
}

/** Ayn's saved rules for the type, filled in from the recommendation and checked. */
export function checkoutRulesFor(type: string | null | undefined, saved: Partial<CheckoutRules> | null | undefined): CheckoutRules {
  const base = checkoutDefaults(type);
  const req = (v: unknown, d: Requirement): Requirement => (v === 'off' || v === 'optional' || v === 'required' ? v : d);
  const orderTypes = Array.isArray(saved?.orderTypes)
    ? CHECKOUT_ORDER_TYPES.filter((o) => (saved!.orderTypes as string[]).includes(o))
    : base.orderTypes;
  const wanted = saved?.defaultOrderType ?? base.defaultOrderType;
  return {
    orderTypes,
    defaultOrderType: orderTypes.includes(wanted) ? wanted : (orderTypes[0] ?? 'takeaway'),
    customer: req(saved?.customer, base.customer),
    servedBy: req(saved?.servedBy, base.servedBy),
  };
}
