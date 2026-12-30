/**
 * AI menu import, talking to the server. Every limit (switches, the 12-file allowance, budgets, file checks) is decided
 * there; this file only sends and fetches. Mock mode has no server: AI is off, and Excel/manual rows are saved through
 * the normal catalog services so the screen still works end to end.
 */
import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { catalogService, categoryService } from '@/services';
import type { CatalogItem, CatalogItemInput, Category, ModifierGroup } from '@/types/catalog';
import { blocking, validateItem, type ImportDoc } from './importDoc';

export interface ImportConfig {
  aiEnabled: boolean;
  reason?: string | null;
  reasonText?: string | null;
  maxUploads: number;
  used: number;
  remaining: number;
  formats: string[];
  maxFileMb: number;
  maxPdfPages: number;
  budgetBlocked: boolean;
  budgetWarn?: boolean;
}

export interface UploadInfo {
  uploadId: string; fileNo: number; fileName: string; fileType: string; fileSize: number; pages: number; status: string; stage: string;
  attempts: number; error?: string | null; items?: number; categories?: number; variants?: number; failed?: number; successful?: number;
}

export interface Batch {
  batchId: string; branchId?: string | null; importType: 'product' | 'service'; method: string; status: string;
  uploads: UploadInfo[]; document: ImportDoc; draft?: ImportDoc | null;
  result?: ImportResult | null;
}

export interface ImportResult {
  batchId: string; created: number; updated: number; skipped: number; categoriesCreated: number; categoriesReused: number; variants: number;
  items: { key: string; itemId: string; action: 'created' | 'updated' }[];
}

export interface HistoryRow { batchId: string; method: string; status: string; createdBy?: string; createdAtUtc: string; files: string[]; items: number; result?: ImportResult | null }

const MOCK = DATA_SOURCE === 'mock';
const BASE = '/api/catalog/import';

export async function importConfig(): Promise<ImportConfig> {
  if (MOCK) return { aiEnabled: false, reason: 'mock', maxUploads: 12, used: 0, remaining: 12, formats: [], maxFileMb: 10, maxPdfPages: 20, budgetBlocked: false };
  return api.get<ImportConfig>(`${BASE}/config`);
}

/** A phone photo is 3–12 MB; ~1600 px is plenty to read a menu. Sent as JPEG, named .jpg (the server checks the bytes). */
async function prepare(file: File): Promise<{ name: string; mediaType: string; dataBase64: string }> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { name: file.name, mediaType: 'application/pdf', dataBase64: btoa(bin) };
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mediaType: 'image/jpeg', dataBase64: url.slice(url.indexOf(',') + 1) };
}

export async function uploadFiles(files: File[], branchId: string | null, importType: 'product' | 'service', method: 'image' | 'pdf' | 'camera'): Promise<Batch> {
  const prepared = await Promise.all(files.map(prepare));
  return api.post<Batch>(`${BASE}/uploads`, { branchId, importType, method, files: prepared });
}

export const getBatch = (batchId: string) => api.get<Batch>(`${BASE}/batches/${batchId}`);
export const retryBatch = (batchId: string) => api.post<Batch>(`${BASE}/batches/${batchId}/retry`, {});
export const saveDraft = (batchId: string, doc: ImportDoc) => (MOCK || batchId.startsWith('local') ? Promise.resolve() : api.put<void>(`${BASE}/batches/${batchId}/draft`, doc));
export const history = () => (MOCK ? Promise.resolve([] as HistoryRow[]) : api.get<HistoryRow[]>(`${BASE}/batches`).catch(() => [] as HistoryRow[]));

/** Excel or manual rows: the same review and save as AI. */
export async function rowsBatch(doc: ImportDoc, branchId: string | null, importType: 'product' | 'service', method: 'excel' | 'manual', fileName?: string): Promise<Batch> {
  if (MOCK) {
    return { batchId: `local-${Date.now()}`, branchId, importType, method, status: 'review', uploads: [],
      document: { ...doc, items: doc.items.map((i) => validateItem({ ...i, source: method })) } };
  }
  return api.post<Batch>(`${BASE}/batches`, { branchId, importType, method, document: doc, fileName });
}

/** Throw away a draft that will not be imported. */
export async function discardBatch(batchId: string): Promise<void> {
  if (MOCK) return; /* the offline demo keeps no import history */
  await api.post(`${BASE}/batches/${encodeURIComponent(batchId)}/cancel`, {});
}

export async function confirmBatch(batchId: string, body: { requestId: string; requiresPreparation: boolean; document: ImportDoc }): Promise<ImportResult> {
  if (MOCK || batchId.startsWith('local')) return applyLocally(batchId, body.document, body.requiresPreparation);
  return api.post<ImportResult>(`${BASE}/batches/${batchId}/confirm`, body);
}

export async function loadCatalog(): Promise<{ items: CatalogItem[]; categories: Category[] }> {
  const [page, categories] = await Promise.all([catalogService.list({ pageSize: 5000, filters: { status: 'all' } }), categoryService.list()]);
  return { items: page.items, categories };
}

/* ------------------------------------------------------------------ mock mode: same result, through the services */

const halala = (sar: number) => Math.round(sar * 100);

function sizeGroup(it: ImportDoc['items'][number], base: number, id: string): ModifierGroup {
  return {
    id: `size-${id}`, nameEn: it.variantGroupEn || 'Option', nameAr: it.variantGroupAr || 'الخيار', required: true, multiple: false, kind: 'size',
    options: it.variants.map((v, n) => ({ id: `opt-${id}-${n + 1}`, nameEn: v.labelEn || v.labelAr, nameAr: v.labelAr || v.labelEn, priceDeltaH: halala(v.price ?? 0) - halala(base) })),
  };
}

async function applyLocally(batchId: string, doc: ImportDoc, prepareItems: boolean): Promise<ImportResult> {
  const keep = doc.items.filter((i) => i.action !== 'skip');
  if (keep.some((i) => blocking(i).length)) throw new Error('Some rows need fixing before saving.');
  const existing = await categoryService.list();
  let order = existing.reduce((m, c) => Math.max(m, c.sortOrder ?? 0), 0);
  const catIds = new Map<string, string>();
  let made = 0, reused = 0;
  for (const c of doc.categories) {
    if (!keep.some((i) => i.categoryKey === c.key)) continue;
    if (c.existingId) { catIds.set(c.key, c.existingId); reused++; continue; }
    const cat = await categoryService.create({ nameEn: c.nameEn || c.nameAr, nameAr: c.nameAr || c.nameEn, appliesTo: 'both', sortOrder: ++order, status: 'active' });
    catIds.set(c.key, cat.id); made++;
  }
  const result: ImportResult = { batchId, created: 0, updated: 0, skipped: doc.items.length - keep.length, categoriesCreated: made, categoriesReused: reused, variants: 0, items: [] };
  for (const it of keep) {
    const base = it.variants.length ? Math.min(...it.variants.map((v) => v.price ?? 0)) : it.price ?? 0;
    const categoryId = it.categoryKey ? catIds.get(it.categoryKey) ?? null : null;
    result.variants += it.variants.length;
    if (it.action === 'update' && it.matchItemId) {
      const cur = await catalogService.get(it.matchItemId);
      const others = (cur.modifierGroups ?? []).filter((g) => g.kind !== 'size');
      const saved = await catalogService.update(cur.id, {
        ...(cur as unknown as CatalogItemInput), nameEn: it.nameEn || cur.nameEn, nameAr: it.nameAr || cur.nameAr, priceH: halala(base),
        categoryId: categoryId ?? cur.categoryId, modifierGroups: it.variants.length ? [sizeGroup(it, base, cur.id), ...others] : others,
      });
      result.items.push({ key: it.key, itemId: saved.id, action: 'updated' }); result.updated++;
    } else {
      const input = {
        kind: it.kind, nameEn: it.nameEn || it.nameAr, nameAr: it.nameAr || it.nameEn, categoryId, description: it.descriptionEn || it.descriptionAr || '',
        priceH: halala(base), costH: halala(it.cost ?? 0), showOnPos: true, status: 'active', requiresPreparation: it.kind === 'product' && prepareItems,
        ...(it.kind === 'product' ? { sku: it.sku ?? '', barcode: it.barcode ?? '', unit: 'piece', trackInventory: it.stock != null, stockQuantity: it.stock ?? 0, minStockLevel: 0 } : {}),
      } as CatalogItemInput;
      const saved = await catalogService.create(input);
      const final = it.variants.length ? await catalogService.update(saved.id, { ...(saved as unknown as CatalogItemInput), modifierGroups: [sizeGroup(it, base, saved.id)] }) : saved;
      result.items.push({ key: it.key, itemId: final.id, action: 'created' }); result.created++;
    }
  }
  return result;
}
