import { useSyncExternalStore } from 'react';
import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { clientCode } from '@/services/clientCode';
import { canonicalBusinessType } from '@/features/help/industries';
import { industryFor } from '@/features/help/industries';
import { checkoutRulesFor, hiddenEntries, type CheckoutRules, type MenuOverrides } from '@/config/menuByType';

export interface MenuConfig {
  businessType: string | null;
  /** The menu for this business type set in Ayn → Type menu (null = not set: the built-in recommendation). */
  overrides: MenuOverrides;
  /** The checkout for this business type set in Ayn (null = not set: the recommendation for the type). */
  checkout?: Partial<CheckoutRules> | null;
}

const EMPTY: MenuConfig = { businessType: null, overrides: {}, checkout: null };

/*
 * The client's menu by kind of business. One copy for the whole app (sidebar, phone menu, quick links, search),
 * loaded once after sign-in. Set per business type in Ayn (Type menu); read-only here. On the server it lives in the control database (GET/PUT /api/business/menu);
 * in the offline demo, in this browser per business.
 */
let current: MenuConfig = EMPTY;
let hidden: Set<string> = new Set();
let rules: CheckoutRules = checkoutRulesFor(null, null);
let loadedFor: string | null = null;
const listeners = new Set<() => void>();

const localKey = () => `menu.config.${clientCode() ?? 'local'}`;

function publish(input: MenuConfig) {
  const next = { ...input, businessType: canonicalBusinessType(input.businessType) };
  current = next;
  hidden = hiddenEntries(next.businessType, next.overrides);
  rules = checkoutRulesFor(next.businessType, next.checkout);
  listeners.forEach((listener) => listener());
}

export const menuConfigService = {
  get(): MenuConfig {
    return current;
  },

  /** Load for the signed-in business (once per business; `force` reloads). */
  async load(force = false): Promise<MenuConfig> {
    const owner = clientCode() ?? 'local';
    if (!force && loadedFor === owner) return current;
    loadedFor = owner;
    try {
      if (DATA_SOURCE === 'mock') {
        const raw = localStorage.getItem(localKey());
        publish(raw ? { ...EMPTY, ...(JSON.parse(raw) as MenuConfig) } : EMPTY);
      } else {
        const config = await api.get<{ businessType: string | null; typeMenu: MenuOverrides | null; checkout?: Partial<CheckoutRules> | null }>('/api/business/menu');
        publish({ businessType: config.businessType ?? null, overrides: config.typeMenu ?? {}, checkout: config.checkout ?? null });
      }
    } catch {
      /* Without it the full menu shows, which is how it was before menus followed the type. */
      publish(EMPTY);
    }
    return current;
  },

  /** Use this menu and checkout now (the offline demo's own setting; tests). */
  apply(config: MenuConfig) {
    publish({ ...EMPTY, ...config });
    if (DATA_SOURCE === 'mock') { try { localStorage.setItem(localKey(), JSON.stringify(config)); } catch { /* storage blocked */ } }
  },

  /** Forget on sign-out so the next business loads its own. */
  reset() {
    loadedFor = null;
    publish(EMPTY);
  },

  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** The menu entries hidden for this business (type defaults + owner's choices). */
export function useHiddenMenu(): Set<string> {
  return useSyncExternalStore(menuConfigService.subscribe, () => hidden, () => hidden);
}

export function useMenuConfig(): MenuConfig {
  return useSyncExternalStore(menuConfigService.subscribe, () => current, () => current);
}

/** What the checkout asks for at this business (order types, customer, served by), from its business type. */
export function useCheckoutRules(): CheckoutRules {
  return useSyncExternalStore(menuConfigService.subscribe, () => rules, () => rules);
}

/** The same, outside React. */
export function checkoutRules(): CheckoutRules {
  return rules;
}

/**
 * Food service: the kitchen screen is part of this business (restaurants, cafés, or a type that switched it on).
 * Elsewhere (salon, retail, laundry…) bundles are "packages", nothing goes to a kitchen, and food examples are not used.
 */
export function isFoodService(): boolean {
  return !hidden.has('kitchen');
}

/** OPS-P0-05: a laundry with its Collection screen on tracks each order as work in progress until it is marked ready. Only a
    laundry: other kitchen-less businesses keep selling straight through, as before. */
export function useWorkOrders(): boolean {
  const config = useMenuConfig();
  const hidden = useHiddenMenu();
  return industryFor(config.businessType)?.id === 'laundry' && hidden.has('kitchen') && !hidden.has('collection');
}

export function useFoodService(): boolean {
  return !useHiddenMenu().has('kitchen');
}

/** Recipes and ingredients are offered only where the Ingredients page is part of the menu (NQA-10). */
export function useIngredientsOn(): boolean {
  return !useHiddenMenu().has('ingredients');
}
