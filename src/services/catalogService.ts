import { isCombo } from '@/types/catalog';
import { SERVER_CORE, USE_MOCKS } from '@/config/env';
import { hybridCatalog, hybridCategories } from './hybrid/wrappers';
import {
  activeBranchForStock,
  apiCatalogService,
  apiCatalogWrites,
  apiCategoryService,
  apiItemActivation,
} from './apiCatalogService';
import type { ListQuery, Paginated } from '@/types';
import type {
  CatalogFilters,
  CatalogItem,
  CatalogItemInput,
  Category,
  Product,
  Service,
  StaffMember,
} from '@/types/catalog';
import { isProduct, stockLevelOf } from '@/types/catalog';
import { seedFor } from './mock/seed';
import { registerSlice } from './mock/db';
import {
  compareBy,
  delay,
  matches,
  nextId,
  notFound,
  paginate,
  timestamp,
  validationFailed,
} from './mock/store';

/**
 * Catalog service.
 *
 * This is the contract the UI codes against. Today it resolves from an
 * in-memory collection; tomorrow each method becomes a single `http.get`/
 * `http.post` call against `/api/catalog/items`. The signatures do not change,
 * so no component needs touching.
 */

/*
 * Tenant state. Owned by the mock database: restored from the tenant's stored
 * snapshot on sign-in, persisted after every write, reseeded on reset.
 */
let items: CatalogItem[] = [];

/** Why an item is history and cannot be removed (sold, stock moved…); other services register their check (NQA-07). */
export type ItemUse = 'sold' | 'stock' | 'bundle';
const useChecks: ((id: string) => ItemUse | null)[] = [];
export function registerItemUse(check: (id: string) => ItemUse | null): void {
  useChecks.push(check);
}
export class ItemInUseError extends Error {
  constructor(readonly use: ItemUse) {
    super(`item_in_use:${use}`);
    this.name = 'ItemInUseError';
  }
}
let categories: Category[] = [];
let staff: StaffMember[] = [];

/**
 * Stock is physical, so it belongs to a branch: itemId → branchId → quantity.
 *
 * The catalog row is shared by every branch (one price list per tenant, as in
 * production); only the quantity differs. Reads present the active branch's
 * figure in `stockQuantity`, so no screen needs to know stock is split.
 */
let branchStock: Record<string, Record<string, number>> = {};

function seedCatalog(tenantId: string): void {
  const seed = seedFor(tenantId);
  items = seed.catalog;
  categories = seed.categories;
  staff = seed.staff;
  branchStock = {};

  for (const item of items) {
    if (!isProduct(item) || !item.trackInventory) continue;
    branchStock[item.id] = {};
    for (const branch of seed.branches) {
      const share = seed.branchStockShare[branch.id] ?? 0.5;
      branchStock[item.id][branch.id] = Math.round(item.stockQuantity * share);
    }
  }
}

registerSlice('catalog', {
  capture: () => ({ items, categories, staff, branchStock }),
  restore: (snapshot: {
    items: CatalogItem[];
    categories: Category[];
    staff: StaffMember[];
    branchStock: Record<string, Record<string, number>>;
  }) => {
    if (!Array.isArray(snapshot.items) || !Array.isArray(snapshot.categories)) {
      throw new Error('catalog snapshot is malformed');
    }
    items = snapshot.items;
    categories = snapshot.categories;
    staff = snapshot.staff ?? [];
    branchStock = snapshot.branchStock ?? {};
  },
  seed: seedCatalog,
});

/** The branch whose shelves the screens are looking at. */
function stockBranch(explicit?: string | null): string | null {
  return explicit ?? activeBranchForStock();
}

/** An item as the active branch sees it. */
function inBranchView<T extends CatalogItem>(item: T, branchId = stockBranch()): T {
  if (!isProduct(item) || !item.trackInventory || !branchId) return item;
  const quantity = branchStock[item.id]?.[branchId];
  return quantity === undefined ? item : ({ ...item, stockQuantity: quantity } as T);
}

function viewItems(): CatalogItem[] {
  const branchId = stockBranch();
  return items.map((item) => inBranchView(item, branchId));
}

/** On-hand quantity for an item in every branch, for the stock breakdown views. */
export function stockByBranch(itemId: string): Record<string, number> {
  return { ...(branchStock[itemId] ?? {}) };
}

export interface CatalogListQuery extends ListQuery {
  filters?: CatalogFilters & Record<string, string | number | boolean | undefined>;
}

export interface CatalogSummary {
  total: number;
  products: number;
  services: number;
  /** R2-07: bundles counted on their own, never as products. */
  bundles: number;
  lowStock: number;
  outOfStock: number;
  /** Total cost value of tracked stock, in minor units. */
  inventoryValueH: number;
}

function searchable(item: CatalogItem): string {
  const base = [item.nameAr, item.nameEn, item.description];
  if (isProduct(item)) base.push(item.sku, item.barcode);
  return base.filter(Boolean).join(' ');
}

function validate(input: CatalogItemInput): void {
  const errors: Record<string, string[]> = {};

  if (!input.nameAr.trim()) errors.nameAr = ['Arabic name is required.'];
  if (!input.nameEn.trim()) errors.nameEn = ['English name is required.'];
  if (!Number.isFinite(input.priceH) || input.priceH < 0) {
    errors.priceH = ['Enter a selling price of zero or more.'];
  }
  if (!Number.isFinite(input.costH) || input.costH < 0) {
    errors.costH = ['Enter a cost of zero or more.'];
  }

  if (input.combo) {
    if (input.combo.slots.length === 0) errors.combo = ['A combo needs at least one item in it.'];
    if (input.combo.slots.some((slot) => !slot.defaultItemId)) errors.combo = ['Every part of the combo needs an item.'];
  }

  for (const group of input.modifierGroups ?? []) {
    if (!group.nameEn.trim() || group.options.length === 0) {
      errors.modifierGroups = ['Every option group needs a name and at least one choice.'];
    }
  }

  if (input.kind === 'product') {
    /* SKU is optional, but a SKU names one item (NQA-22): a code another item uses is refused (unchanged codes on an
       edit are left alone, see update). */
    const sku = input.sku?.trim().toLowerCase();
    if (sku && items.some((item) => isProduct(item) && item.sku.trim().toLowerCase() === sku)) {
      errors.sku = ['Another item already uses this SKU. Give each item its own code.'];
    }

    const barcode = input.barcode?.trim();
    if (barcode) {
      const clash = items.find((item) => isProduct(item) && item.barcode === barcode);
      if (clash) errors.barcode = ['This barcode is already in use.'];
    }
  }

  if (Object.keys(errors).length > 0) throw validationFailed(errors);
}

function buildItem(input: CatalogItemInput, existing?: CatalogItem): CatalogItem {
  const now = timestamp();

  const base = {
    id: existing?.id ?? nextId('itm'),
    nameAr: input.nameAr.trim(),
    nameEn: input.nameEn.trim(),
    categoryId: input.categoryId,
    description: input.description.trim(),
    imageUrl: existing?.imageUrl ?? null,
    priceH: input.priceH,
    costH: input.costH,
    showOnPos: input.showOnPos,
    requiresPreparation: input.requiresPreparation ?? false,
    printGroupId: input.printGroupId ?? null,
    status: input.status,
    ...(input.taxRateId ? { taxRateId: input.taxRateId } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(input.modifierGroups && input.modifierGroups.length > 0 ? { modifierGroups: input.modifierGroups } : {}),
    ...(input.combo && input.combo.slots.length > 0 ? { combo: input.combo } : {}),
    ...(input.recipe && input.recipe.length > 0 ? { recipe: input.recipe.filter((line) => line.ingredientId && line.quantity > 0) } : {}),
  };

  if (input.kind === 'product') {
    const product: Product = {
      ...base,
      kind: 'product',
      sku: input.sku?.trim() ?? '',
      barcode: input.barcode?.trim() ?? '',
      vendorId: input.vendorId ?? null,
      unit: input.unit ?? 'piece',
      trackInventory: input.trackInventory ?? true,
      stockQuantity: input.stockQuantity ?? 0,
      minStockLevel: input.minStockLevel ?? 0,
    };
    return product;
  }

  const service: Service = {
    ...base,
    kind: 'service',
    durationMinutes: input.durationMinutes ?? null,
    providerId: input.providerId ?? null,
  };
  return service;
}

const mockCatalogService = {
  async list(query?: CatalogListQuery): Promise<Paginated<CatalogItem>> {
    await delay();

    const { kind, categoryId, status, stockLevel, feature } = query?.filters ?? {};

    let result = viewItems().filter((item) => {
      if (kind === 'bundle') { if (!isCombo(item)) return false; }
      else if (kind && kind !== 'all' && (item.kind !== kind || isCombo(item))) return false;
      /* NQA-22: "none" lists items with no category, so they can be found and sorted. */
      if (categoryId === 'none') { if (item.categoryId) return false; }
      else if (categoryId && categoryId !== 'all' && item.categoryId !== categoryId) return false;
      if (status && status !== 'all' && item.status !== status) return false;
      if (stockLevel && stockLevel !== 'all' && stockLevelOf(item) !== stockLevel) return false;
      if (feature === 'combo' && !item.combo) return false;
      if (feature === 'options' && !item.modifierGroups?.length) return false;
      if (feature === 'recipe' && !item.recipe?.length) return false;
      if (feature === 'norecipe' && (item.recipe?.length || item.combo || item.kind === 'service')) return false;
      if (query?.search && !matches(searchable(item), query.search)) return false;
      return true;
    });

    result = compareBy(result, query?.sortBy ?? 'nameEn', query?.sortDirection ?? 'asc');

    return paginate(result, query);
  },

  async get(id: string): Promise<CatalogItem> {
    await delay(120);
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw notFound('Catalog item', id);
    return inBranchView(item);
  },

  async create(input: CatalogItemInput): Promise<CatalogItem> {
    await delay(320);
    validate(input);
    const created = buildItem(input);
    items = [created, ...items];
    if (isProduct(created) && created.trackInventory) {
      const branchId = stockBranch();
      branchStock[created.id] = branchId ? { [branchId]: created.stockQuantity } : {};
    }
    return inBranchView(created);
  },

  async update(id: string, input: CatalogItemInput): Promise<CatalogItem> {
    await delay(320);
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);

    /* Exclude self from the barcode uniqueness check. */
    /* An old duplicate SKU that is not being changed does not block the edit. */
    const keepSku = isProduct(existing) && (input.sku ?? '').trim().toLowerCase() === existing.sku.trim().toLowerCase();
    const others = items.filter((candidate) => candidate.id !== id && !(keepSku && isProduct(candidate) && candidate.sku.trim().toLowerCase() === existing.sku.trim().toLowerCase()));
    const previous = items;
    items = others;
    try {
      validate(input);
    } finally {
      items = previous;
    }

    const updated = buildItem(input, existing);
    items = items.map((candidate) => (candidate.id === id ? updated : candidate));

    /* The form shows and edits the active branch's quantity. */
    const branchId = stockBranch();
    if (isProduct(updated) && updated.trackInventory && branchId) {
      branchStock[id] = { ...(branchStock[id] ?? {}), [branchId]: updated.stockQuantity };
    }
    return inBranchView(updated);
  },

  /**
   * Deactivates rather than deletes. Sales history references catalog items, so
   * removing a row would orphan it — the same rule the accounting layer applies.
   */
  async deactivate(id: string): Promise<CatalogItem> {
    await delay(260);
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);

    const updated = { ...existing, status: 'inactive' as const, showOnPos: false, updatedAt: timestamp() };
    items = items.map((candidate) => (candidate.id === id ? updated : candidate));
    return updated;
  },

  /**
   * NQA-07: remove an item that was never used (a test or a mistake). Anything sold, with stock history or inside a
   * bundle is history and is refused with the reason; it can only be deactivated.
   */
  async remove(id: string): Promise<void> {
    await delay(200);
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);
    const inBundle = items.some((other) => other.id !== id && other.combo?.slots.some((s) => s.defaultItemId === id || s.choices.some((c) => c.itemId === id)));
    const use = useChecks.map((check) => check(id)).find(Boolean) ?? (inBundle ? 'bundle' : null);
    if (use) throw new ItemInUseError(use);
    items = items.filter((candidate) => candidate.id !== id);
    delete branchStock[id];
  },

  async activate(id: string): Promise<CatalogItem> {
    await delay(260);
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);

    const updated = { ...existing, status: 'active' as const, updatedAt: timestamp() };
    items = items.map((candidate) => (candidate.id === id ? updated : candidate));
    return updated;
  },

  /**
   * Items the POS may sell: active, flagged for POS, and — for tracked products
   * — not already at zero. The sell grid never shows something a cashier cannot
   * actually put in a cart.
   */
  async posItems(): Promise<CatalogItem[]> {
    await delay(180);
    return viewItems().filter((item) => {
      if (item.status !== 'active' || !item.showOnPos) return false;
      if (isProduct(item) && item.trackInventory && item.stockQuantity <= 0) return false;
      return true;
    });
  },

  /**
   * Move stock by a signed delta. Called by the sales service on commit and by
   * inventory adjustments. A no-op for services and untracked products, which
   * is what keeps the sale path from having to branch on item kind.
   */
  async adjustStock(id: string, delta: number, branchId?: string | null): Promise<CatalogItem> {
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);
    if (!isProduct(existing) || !existing.trackInventory) return existing;

    const branch = stockBranch(branchId);
    const now = timestamp();

    if (branch) {
      /* No per-branch figures for this item (hybrid: the server sends one figure per item and the map is emptied):
         start from that figure. Starting from 0 turned an item with 10 in stock into 0 after one offline sale, and it
         vanished from POS search until the next online refresh (OFF-02). */
      const known = branchStock[id];
      const perBranch = { ...(known ?? {}) };
      const current = perBranch[branch] ?? (known === undefined ? existing.stockQuantity : 0);
      perBranch[branch] = Math.max(0, current + delta);
      branchStock[id] = perBranch;
      items = items.map((candidate) => (candidate.id === id ? { ...candidate, updatedAt: now } : candidate));
      return inBranchView(items.find((candidate) => candidate.id === id) as Product, branch);
    }

    const updated: Product = {
      ...existing,
      stockQuantity: Math.max(0, existing.stockQuantity + delta),
      updatedAt: now,
    };
    items = items.map((candidate) => (candidate.id === id ? updated : candidate));
    return updated;
  },

  /** Set an item's cost, used when a purchase re-averages it. */
  async setCost(id: string, costH: number): Promise<CatalogItem> {
    const existing = items.find((candidate) => candidate.id === id);
    if (!existing) throw notFound('Catalog item', id);

    const updated = { ...existing, costH, updatedAt: timestamp() };
    items = items.map((candidate) => (candidate.id === id ? updated : candidate));
    return updated;
  },

  /** Items at or below their threshold, worst first. */
  async lowStock(limit = 5): Promise<Product[]> {
    await delay(140);
    return viewItems()
      .filter(isProduct)
      .filter((item) => {
        const level = stockLevelOf(item);
        return level === 'low_stock' || level === 'out_of_stock';
      })
      .sort((a, b) => a.stockQuantity - b.stockQuantity)
      .slice(0, limit);
  },

  async summary(): Promise<CatalogSummary> {
    await delay(140);

    const view = viewItems();
    const products = view.filter(isProduct);
    const bundles = view.filter((item) => isCombo(item));

    return {
      total: view.length,
      products: products.filter((item) => !isCombo(item)).length,
      services: view.filter((item) => item.kind === 'service' && !isCombo(item)).length,
      bundles: bundles.length,
      lowStock: view.filter((item) => stockLevelOf(item) === 'low_stock').length,
      outOfStock: view.filter((item) => stockLevelOf(item) === 'out_of_stock').length,
      inventoryValueH: products
        .filter((product) => product.trackInventory)
        .reduce((sum, product) => sum + product.costH * product.stockQuantity, 0),
    };
  },
};

const mockCategoryService = {
  async list(): Promise<Category[]> {
    await delay(120);
    return compareBy(categories, 'sortOrder', 'asc');
  },

  async create(input: Omit<Category, 'id' | 'createdAt' | 'updatedAt'>): Promise<Category> {
    await delay(240);
    if (!input.nameAr.trim() || !input.nameEn.trim()) {
      throw validationFailed({
        nameAr: input.nameAr.trim() ? [] : ['Arabic name is required.'],
        nameEn: input.nameEn.trim() ? [] : ['English name is required.'],
      });
    }

    const now = timestamp();
    const created: Category = { ...input, id: nextId('cat'), createdAt: now, updatedAt: now };
    categories = [...categories, created];
    return created;
  },

  /** How many catalog items point at each category. Drives the count column. */
  async usage(): Promise<Record<string, number>> {
    await delay(100);
    return items.reduce<Record<string, number>>((counts, item) => {
      if (!item.categoryId) return counts;
      counts[item.categoryId] = (counts[item.categoryId] ?? 0) + 1;
      return counts;
    }, {});
  },
};

export const staffService = {
  async list(): Promise<StaffMember[]> {
    await delay(120);
    return staff;
  },
};


/*==============================================================================
  Which implementation the app actually uses.

  Components import `catalogService` and `categoryService` and are unaware there
  are two. Renaming the mocks above and re-exporting here means the switch is
  one flag rather than an edit in every page — and it is why a category renamed
  in the database now shows up in the POS, which it did not while these names
  pointed straight at the seed data.
==============================================================================*/

export const catalogService = USE_MOCKS
  ? SERVER_CORE ? hybridCatalog(mockCatalogService) : mockCatalogService
  : ({
      ...mockCatalogService,
      ...apiCatalogService,
      /* Last, so activate and deactivate reach the API rather than the mock
         copies above them. */
      ...apiCatalogWrites,
      ...apiItemActivation,
    } as typeof mockCatalogService);

export const categoryService = USE_MOCKS
  ? SERVER_CORE ? hybridCategories(mockCategoryService) : mockCategoryService
  : ({ ...mockCategoryService, ...apiCategoryService } as typeof mockCategoryService);
