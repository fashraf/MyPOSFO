import { useSyncExternalStore } from 'react';
import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { clientCode } from '@/services/clientCode';
import { hiddenEntries, type MenuOverrides } from '@/config/menuByType';

export interface MenuConfig {
  businessType: string | null;
  /** The menu for this business type set in Ayn → Type menu (null = not set: the built-in recommendation). */
  overrides: MenuOverrides;
}

const EMPTY: MenuConfig = { businessType: null, overrides: {} };

/*
 * The client's menu by kind of business. One copy for the whole app (sidebar, phone menu, quick links, search),
 * loaded once after sign-in. Set per business type in Ayn (Type menu); read-only here. On the server it lives in the control database (GET/PUT /api/business/menu);
 * in the offline demo, in this browser per business.
 */
let current: MenuConfig = EMPTY;
let hidden: Set<string> = new Set();
let loadedFor: string | null = null;
const listeners = new Set<() => void>();

const localKey = () => `menu.config.${clientCode() ?? 'local'}`;

function publish(next: MenuConfig) {
  current = next;
  hidden = hiddenEntries(next.businessType, next.overrides);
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
        const config = await api.get<{ businessType: string | null; typeMenu: MenuOverrides | null }>('/api/business/menu');
        publish({ businessType: config.businessType ?? null, overrides: config.typeMenu ?? {} });
      }
    } catch {
      /* Without it the full menu shows, which is how it was before menus followed the type. */
      publish(EMPTY);
    }
    return current;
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
