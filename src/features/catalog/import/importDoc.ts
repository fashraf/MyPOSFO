/**
 * The import document every method shares (photos, PDF, camera, Excel, manual): optional categories → items
 * (product or service) → variants (free labels, each with its own price: sizes, garment types, vehicle types…).
 * The server reads files into this shape; the person edits it here; the server saves it in one transaction.
 * Nothing in this file saves anything.
 */
import type { CatalogItem, CatalogItemKind, Category } from '@/types/catalog';
import { norm, parseAmount, type ImportRow } from './importModel';

export type ItemStatus = 'ok' | 'review' | 'failed';
export type ItemAction = 'new' | 'update' | 'skip';

export interface DocVariant { key: string; labelEn: string; labelAr: string; price: number | null }

export interface DocCategory { key: string; nameEn: string; nameAr: string; translated?: string[]; existingId?: string }

export interface DocItem {
  key: string;
  categoryKey: string | null;
  kind: CatalogItemKind;
  nameEn: string;
  nameAr: string;
  descriptionEn?: string;
  descriptionAr?: string;
  /** The single price; null when the item has variants (each variant carries its price). */
  price: number | null;
  variants: DocVariant[];
  variantGroupEn?: string;
  variantGroupAr?: string;
  /** As printed on the menu, so a person can check the reading. */
  originalText?: string;
  page?: number;
  file?: number;
  /** Fields the reader wrote itself (not printed). */
  translated?: string[];
  /** Fields the reader was not sure of. */
  uncertain?: string[];
  missing?: string[];
  confidence?: { name?: number | null; price?: number | null; category?: number | null; overall?: number | null };
  possibleCombo?: boolean;
  status?: ItemStatus;
  source?: 'ai' | 'excel' | 'manual';
  uploadId?: string;
  sku?: string;
  barcode?: string;
  cost?: number | null;
  stock?: number | null;
  /** What saving does with this row. Default new. */
  action?: ItemAction;
  matchItemId?: string;
  /** "Add anyway" for a row that looks like an existing item. */
  confirmedDuplicate?: boolean;
}

export interface ImportDoc {
  schemaVersion?: string;
  currency?: string;
  notes?: string;
  languages?: string[];
  categories: DocCategory[];
  items: DocItem[];
}

let seq = 0;
export const docKey = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export const blankItem = (kind: CatalogItemKind, categoryKey: string | null): DocItem => ({
  key: docKey('m'), categoryKey, kind, nameEn: '', nameAr: '', price: null, variants: [], source: 'manual', action: 'new',
});
export const blankVariant = (): DocVariant => ({ key: docKey('v'), labelEn: '', labelAr: '', price: null });

/** Same rules as the server (MenuExtractor.Validate): missing fields and the row's status. */
export function validateItem(it: DocItem): DocItem {
  const missing: string[] = [];
  if (!it.nameEn.trim()) missing.push('nameEn');
  if (!it.nameAr.trim()) missing.push('nameAr');
  if (it.variants.length === 0 && (it.price === null || it.price === undefined)) missing.push('price');
  if (it.variants.some((v) => v.price === null || v.price === undefined)) missing.push('variants');
  if (it.variants.some((v) => !v.labelEn.trim() && !v.labelAr.trim())) missing.push('variants');
  const overall = it.confidence?.overall;
  const status: ItemStatus = !it.nameEn.trim() && !it.nameAr.trim() ? 'failed'
    : missing.length > 0 || (it.uncertain?.length ?? 0) > 0 || (typeof overall === 'number' && overall < 0.7) || (it.translated?.length ?? 0) > 0 ? 'review' : 'ok';
  return { ...it, missing: [...new Set(missing)], status };
}

/** Blocks saving: a kept row with no name, no price, or a variant without a name/price. */
export function blocking(it: DocItem): string[] {
  if (it.action === 'skip') return [];
  const out: string[] = [];
  if (!it.nameEn.trim() && !it.nameAr.trim()) out.push('name');
  if (it.variants.length === 0 && (it.price === null || it.price === undefined)) out.push('price');
  if (it.variants.some((v) => v.price === null || v.price === undefined || (!v.labelEn.trim() && !v.labelAr.trim()))) out.push('variants');
  const labels = it.variants.map((v) => norm(v.labelEn || v.labelAr));
  if (new Set(labels).size !== labels.length) out.push('variantsTwice');
  return out;
}

export interface DocSummary { categories: number; products: number; services: number; variants: number; ok: number; review: number; failed: number; skipped: number }

export function summarise(doc: ImportDoc): DocSummary {
  const kept = doc.items.filter((i) => i.action !== 'skip');
  const usedCats = new Set(kept.map((i) => i.categoryKey).filter(Boolean));
  return {
    categories: doc.categories.filter((c) => usedCats.has(c.key)).length,
    products: kept.filter((i) => i.kind === 'product').length,
    services: kept.filter((i) => i.kind === 'service').length,
    variants: kept.reduce((n, i) => n + i.variants.length, 0),
    ok: kept.filter((i) => i.status === 'ok').length,
    review: kept.filter((i) => i.status === 'review').length,
    failed: kept.filter((i) => i.status === 'failed').length,
    skipped: doc.items.length - kept.length,
  };
}

export interface DuplicateHit { item: CatalogItem; by: 'sku' | 'barcode' | 'name' }

/** Rows that look like an item the business already has (SKU, barcode, then either name). Never decided silently. */
export function findDuplicates(doc: ImportDoc, catalog: CatalogItem[]): Map<string, DuplicateHit> {
  const live = catalog.filter((c) => c.status !== 'archived');
  const out = new Map<string, DuplicateHit>();
  for (const it of doc.items) {
    const sku = it.sku?.trim(), bc = it.barcode?.trim(), en = norm(it.nameEn), ar = norm(it.nameAr);
    const p = (c: CatalogItem) => c as CatalogItem & { sku?: string; barcode?: string };
    const hit = (sku && live.find((c) => p(c).sku?.trim() === sku) && { item: live.find((c) => p(c).sku?.trim() === sku)!, by: 'sku' as const })
      || (bc && live.find((c) => p(c).barcode?.trim() === bc) && { item: live.find((c) => p(c).barcode?.trim() === bc)!, by: 'barcode' as const })
      || ((en || ar) && live.find((c) => (en && norm(c.nameEn) === en) || (ar && norm(c.nameAr) === ar)) && { item: live.find((c) => (en && norm(c.nameEn) === en) || (ar && norm(c.nameAr) === ar))!, by: 'name' as const })
      || null;
    if (hit) out.set(it.key, hit);
  }
  return out;
}

/** A row matching an existing item needs an answer: skip, update it, or add anyway. */
export const needsDecision = (it: DocItem, dupes: Map<string, DuplicateHit>) =>
  it.action !== 'skip' && dupes.has(it.key) && it.action !== 'update' && !it.confirmedDuplicate;

/** Existing categories with the same name are reused: mark them so the summary and the server agree. */
export function linkCategories(doc: ImportDoc, existing: Category[]): ImportDoc {
  return {
    ...doc,
    categories: doc.categories.map((c) => {
      const m = existing.find((e) => (c.nameEn && norm(e.nameEn) === norm(c.nameEn)) || (c.nameAr && norm(e.nameAr) === norm(c.nameAr)));
      return m ? { ...c, existingId: m.id } : { ...c, existingId: undefined };
    }),
  };
}

/**
 * Excel rows → the document. Rows with the same name (and category) and a Size/Option column become one item with
 * variants: "Latte | Small | 14" and "Latte | Large | 18" → Latte with Small 14, Large 18.
 */
export function docFromRows(rows: ImportRow[], variantOf: (r: ImportRow) => { en: string; ar: string }): ImportDoc {
  const categories: DocCategory[] = [];
  const catKey = new Map<string, string>();
  const items: DocItem[] = [];
  const byName = new Map<string, DocItem>();
  for (const r of rows) {
    let categoryKey: string | null = null;
    const cn = norm(r.categoryEn || r.categoryAr);
    if (cn) {
      if (!catKey.has(cn)) { const key = docKey('c'); catKey.set(cn, key); categories.push({ key, nameEn: r.categoryEn.trim(), nameAr: r.categoryAr.trim() }); }
      categoryKey = catKey.get(cn)!;
    }
    const price = parseAmount(r.price);
    const v = variantOf(r);
    const nameKey = `${norm(r.nameEn || r.nameAr)}|${cn}`;
    const p = price === null || Number.isNaN(price) ? null : price;
    if ((v.en || v.ar) && byName.has(nameKey)) {
      byName.get(nameKey)!.variants.push({ key: docKey('v'), labelEn: v.en, labelAr: v.ar, price: p });
      continue;
    }
    const cost = parseAmount(r.cost), stock = parseAmount(r.stock);
    const it: DocItem = {
      key: docKey('x'), categoryKey, kind: r.kind, nameEn: r.nameEn.trim(), nameAr: r.nameAr.trim(), descriptionEn: r.description.trim(),
      price: v.en || v.ar ? null : p, variants: v.en || v.ar ? [{ key: docKey('v'), labelEn: v.en, labelAr: v.ar, price: p }] : [],
      sku: r.sku.trim(), barcode: r.barcode.trim(), cost: cost === null || Number.isNaN(cost) ? null : cost,
      stock: stock === null || Number.isNaN(stock) ? null : stock, source: 'excel', action: 'new', page: r.origin,
    };
    items.push(it);
    if (v.en || v.ar) byName.set(nameKey, it);
  }
  /* One option only is just the price. */
  for (const it of items) if (it.variants.length === 1) { it.price = it.variants[0].price; it.variants = []; }
  return { categories, items: items.map(validateItem) };
}

/** What the confirm call sends. */
export const commitBody = (doc: ImportDoc, requestId: string, requiresPreparation: boolean) => ({
  requestId, requiresPreparation, document: { currency: doc.currency ?? 'SAR', categories: doc.categories, items: doc.items },
});
