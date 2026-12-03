import { industryFor, type IndustryId } from '@/features/help/industries';

/** The kinds of business offered at sign-up (labels: auth.businessTypes.*). */
export const BUSINESS_TYPES = [
  'retail', 'grocery', 'restaurant', 'cafe', 'barber', 'salon', 'laundry', 'repair', 'professional', 'education', 'wholesale', 'other',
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
