/**
 * Menu import: rows read from menu photos or an Excel file, checked and matched against the catalog BEFORE anything
 * is saved. Matching: SKU, then barcode, then English or Arabic name (Arabic letters normalised). A row that matches
 * an existing item lists exactly which fields change; the person chooses overwrite or skip.
 */
import type { CatalogItem, CatalogItemInput, CatalogItemKind, Category } from '@/types/catalog';

export type ImportSource = 'photo' | 'excel';
export type RowKind = CatalogItemKind; // 'service' = menu item / dish, 'product' = stock item

export interface ImportRow {
  key: string;
  source: ImportSource;
  /** Excel line or photo number, for "where did this come from". */
  origin: number;
  include: boolean;
  kind: RowKind;
  nameEn: string;
  nameAr: string;
  categoryEn: string;
  categoryAr: string;
  price: string;
  cost: string;
  sku: string;
  barcode: string;
  stock: string;
  description: string;
  /** Fields the photo reader wrote itself (not printed on the menu). */
  translated: string[];
  unclear: boolean;
  decision: 'overwrite' | 'skip' | null;
}

export type FieldKey = 'nameEn' | 'nameAr' | 'category' | 'price' | 'cost' | 'kind' | 'sku' | 'barcode' | 'stock' | 'description';
export interface FieldChange { field: FieldKey; from: string; to: string }
export interface Issue { field?: FieldKey | 'name'; code: string; values?: Record<string, string | number> }

export type RowStatus = 'new' | 'changed' | 'same' | 'error' | 'excluded';
export interface CheckedRow {
  row: ImportRow;
  status: RowStatus;
  match: CatalogItem | null;
  matchedBy: 'sku' | 'barcode' | 'name' | null;
  changes: FieldChange[];
  errors: Issue[];
  warnings: Issue[];
  /** Category this row lands in: an existing id, or the key of one to create. */
  category: { id: string | null; createKey: string | null; nameEn: string; nameAr: string } | null;
}

let seq = 0;
export const newKey = () => `r${Date.now().toString(36)}${(seq++).toString(36)}`;

export function blankRow(source: ImportSource, origin: number, kind: RowKind): ImportRow {
  return { key: newKey(), source, origin, include: true, kind, nameEn: '', nameAr: '', categoryEn: '', categoryAr: '', price: '', cost: '',
    sku: '', barcode: '', stock: '', description: '', translated: [], unclear: false, decision: null };
}

/* ------------------------------------------------------------------ normalising */

/** For matching: lower case, single spaces, Arabic without diacritics or tatweel, alef/yaa/taa marbuta folded. */
export function norm(text: string | undefined | null): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** "12.50", "١٢٫٥", "SAR 12", "12 ر.س" → 12.5; blank → null; anything else → NaN. */
export function parseAmount(text: string): number | null {
  const t = (text ?? '').toString().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace('٫', '.').replace(/,/g, '')
    .replace(/sar|ر\.?\s*س\.?|ريال|﷼/gi, '').trim();
  if (!t) return null;
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
}

const toHalala = (sar: number) => Math.round(sar * 100);
const sar = (h: number) => (h / 100).toFixed(2);

/* ------------------------------------------------------------------ checking */

export function checkRows(rows: ImportRow[], catalog: CatalogItem[], categories: Category[]): CheckedRow[] {
  const bySku = new Map<string, CatalogItem>(), byBarcode = new Map<string, CatalogItem>(), byName = new Map<string, CatalogItem>();
  for (const it of catalog) {
    const p = it as CatalogItem & { sku?: string; barcode?: string };
    if (p.sku?.trim()) bySku.set(p.sku.trim().toLowerCase(), it);
    if (p.barcode?.trim()) byBarcode.set(p.barcode.trim(), it);
    if (norm(it.nameEn)) byName.set('en:' + norm(it.nameEn), it);
    if (norm(it.nameAr)) byName.set('ar:' + norm(it.nameAr), it);
  }
  const catByName = new Map<string, Category>();
  for (const c of categories) { if (norm(c.nameEn)) catByName.set(norm(c.nameEn), c); if (norm(c.nameAr)) catByName.set(norm(c.nameAr), c); }
  const catName = (id: string | null | undefined) => { const c = categories.find((x) => x.id === id); return c ? (c.nameEn || c.nameAr) : ''; };

  const seenSku = new Map<string, string>(), seenName = new Map<string, string>(), usedMatch = new Map<string, string>();
  return rows.map((row) => {
    const errors: Issue[] = [], warnings: Issue[] = [];
    if (!row.include) return { row, status: 'excluded', match: null, matchedBy: null, changes: [], errors, warnings, category: null };

    const en = row.nameEn.trim(), ar = row.nameAr.trim();
    if (!en && !ar) errors.push({ field: 'name', code: 'nameRequired' });
    else if (!en) warnings.push({ field: 'nameEn', code: 'copyName', values: { name: ar } });
    else if (!ar) warnings.push({ field: 'nameAr', code: 'copyName', values: { name: en } });

    const price = parseAmount(row.price), cost = parseAmount(row.cost), stock = parseAmount(row.stock);
    if (Number.isNaN(price) || (price !== null && price < 0)) errors.push({ field: 'price', code: 'badPrice' });
    if (Number.isNaN(cost) || (cost !== null && cost < 0)) errors.push({ field: 'cost', code: 'badCost' });
    if (row.stock.trim() && (Number.isNaN(stock) || (stock ?? 0) < 0)) errors.push({ field: 'stock', code: 'badStock' });
    if (row.stock.trim() && row.kind !== 'product') warnings.push({ field: 'stock', code: 'stockOnlyProducts' });
    if (row.barcode.trim() && !/^[0-9A-Za-z-]{4,32}$/.test(row.barcode.trim())) errors.push({ field: 'barcode', code: 'badBarcode' });
    if (row.unclear) warnings.push({ code: 'unclear' });
    if (row.translated.length) warnings.push({ code: 'translated', values: { fields: row.translated.join(', ') } });

    const sku = row.sku.trim().toLowerCase();
    if (sku) {
      if (seenSku.has(sku)) errors.push({ field: 'sku', code: 'skuTwice', values: { other: seenSku.get(sku)! } });
      else seenSku.set(sku, `${row.origin}`);
    }

    /* Match: SKU, then barcode, then name. */
    let match: CatalogItem | null = null, matchedBy: CheckedRow['matchedBy'] = null;
    if (sku && bySku.has(sku)) { match = bySku.get(sku)!; matchedBy = 'sku'; }
    else if (row.barcode.trim() && byBarcode.has(row.barcode.trim())) { match = byBarcode.get(row.barcode.trim())!; matchedBy = 'barcode'; }
    else if ((en && byName.has('en:' + norm(en))) || (ar && byName.has('ar:' + norm(ar)))) { match = byName.get('en:' + norm(en)) ?? byName.get('ar:' + norm(ar))!; matchedBy = 'name'; }
    /* A SKU that belongs to another item than the one this row's name matches. */
    if (matchedBy === 'name' && sku) {
      const owner = bySku.get(sku);
      if (owner && owner.id !== match!.id) errors.push({ field: 'sku', code: 'skuTaken', values: { name: owner.nameEn || owner.nameAr } });
    }
    if (match) {
      const prev = usedMatch.get(match.id);
      if (prev) errors.push({ code: 'sameItemTwice', values: { other: prev } }); else usedMatch.set(match.id, `${row.origin}`);
    } else {
      const nk = norm(en || ar) + '|' + norm(row.categoryEn || row.categoryAr);
      if (seenName.has(nk)) warnings.push({ code: 'nameTwice', values: { other: seenName.get(nk)! } }); else seenName.set(nk, `${row.origin}`);
      if (price === null) errors.push({ field: 'price', code: 'priceRequired' });
    }

    /* Category: existing by either name, else one to create (shared by every row naming it). */
    let category: CheckedRow['category'] = null;
    const cEn = row.categoryEn.trim(), cAr = row.categoryAr.trim();
    if (cEn || cAr) {
      const found = catByName.get(norm(cEn)) ?? catByName.get(norm(cAr));
      category = found ? { id: found.id, createKey: null, nameEn: found.nameEn, nameAr: found.nameAr }
        : { id: null, createKey: norm(cEn || cAr), nameEn: cEn || cAr, nameAr: cAr || cEn };
    }

    /* What would change on the existing item: only fields the file fills in. */
    const changes: FieldChange[] = [];
    if (match) {
      const m = match as CatalogItem & { sku?: string; barcode?: string; stockQuantity?: number; costH?: number; description?: string };
      const add = (field: FieldKey, from: string, to: string) => { if (to !== '' && from.trim() !== to.trim()) changes.push({ field, from, to }); };
      add('nameEn', m.nameEn ?? '', en); add('nameAr', m.nameAr ?? '', ar);
      if (category) add('category', catName(m.categoryId), category.nameEn || category.nameAr);
      if (price !== null && !Number.isNaN(price)) add('price', sar(m.priceH), price.toFixed(2));
      if (cost !== null && !Number.isNaN(cost)) add('cost', sar(m.costH ?? 0), cost.toFixed(2));
      if (row.kind !== m.kind) add('kind', m.kind, row.kind);
      add('sku', m.sku ?? '', row.sku.trim()); add('barcode', m.barcode ?? '', row.barcode.trim());
      if (row.kind === 'product' && stock !== null && !Number.isNaN(stock)) add('stock', String(m.stockQuantity ?? 0), String(stock));
      add('description', m.description ?? '', row.description.trim());
    }

    const status: RowStatus = errors.length ? 'error' : !match ? 'new' : changes.length ? 'changed' : 'same';
    return { row, status, match, matchedBy, changes, errors, warnings, category };
  });
}

/* ------------------------------------------------------------------ saving */

export interface ImportPlan {
  categories: { key: string; nameEn: string; nameAr: string }[];
  create: CheckedRow[];
  overwrite: CheckedRow[];
  skip: number;
  same: number;
  blocked: number;
}

export function planOf(checked: CheckedRow[]): ImportPlan {
  const cats = new Map<string, { key: string; nameEn: string; nameAr: string }>();
  const create = checked.filter((c) => c.status === 'new');
  const overwrite = checked.filter((c) => c.status === 'changed' && c.row.decision === 'overwrite');
  for (const c of [...create, ...overwrite]) if (c.category?.createKey && !cats.has(c.category.createKey))
    cats.set(c.category.createKey, { key: c.category.createKey, nameEn: c.category.nameEn, nameAr: c.category.nameAr });
  return {
    categories: [...cats.values()], create, overwrite,
    skip: checked.filter((c) => c.status === 'changed' && c.row.decision === 'skip').length,
    same: checked.filter((c) => c.status === 'same').length,
    blocked: checked.filter((c) => c.status === 'error').length,
  };
}

/** Every changed match needs an answer (overwrite or skip) before the import can run. */
export const undecided = (checked: CheckedRow[]) => checked.filter((c) => c.status === 'changed' && !c.row.decision).length;

/** A new item from a row (both names filled: an empty one takes the other's words). */
export function newItemInput(c: CheckedRow, categoryId: string | null): CatalogItemInput {
  const r = c.row, en = r.nameEn.trim() || r.nameAr.trim(), ar = r.nameAr.trim() || r.nameEn.trim();
  const stock = parseAmount(r.stock);
  const product = r.kind === 'product';
  return {
    kind: r.kind, nameEn: en, nameAr: ar, categoryId, description: r.description.trim(),
    priceH: toHalala(parseAmount(r.price) ?? 0), costH: toHalala(parseAmount(r.cost) ?? 0), showOnPos: true, status: 'active',
    ...(product ? { sku: r.sku.trim(), barcode: r.barcode.trim(), unit: 'piece' as const, trackInventory: stock !== null, stockQuantity: stock ?? 0, minStockLevel: 0 } : {}),
  };
}

/** The existing item with only the changed fields replaced (stock goes through a stock adjustment). */
export function overwriteInput(c: CheckedRow, categoryId: string | null): { input: CatalogItemInput; stockDelta: number } {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = c.match as CatalogItem & { createdAt?: string; updatedAt?: string };
  const input = { ...(rest as unknown as CatalogItemInput) };
  let stockDelta = 0;
  for (const ch of c.changes) {
    switch (ch.field) {
      case 'nameEn': input.nameEn = ch.to; break;
      case 'nameAr': input.nameAr = ch.to; break;
      case 'category': input.categoryId = categoryId; break;
      case 'price': input.priceH = toHalala(Number(ch.to)); break;
      case 'cost': input.costH = toHalala(Number(ch.to)); break;
      case 'kind': input.kind = ch.to as RowKind; break;
      case 'sku': input.sku = ch.to; break;
      case 'barcode': input.barcode = ch.to; break;
      case 'description': input.description = ch.to; break;
      case 'stock': stockDelta = Number(ch.to) - Number(ch.from); input.trackInventory = true; break;
    }
  }
  return { input, stockDelta };
}
