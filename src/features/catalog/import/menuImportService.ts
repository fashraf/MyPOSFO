import { DATA_SOURCE } from '@/config/env';
import { api } from '@/services/apiClient';
import { catalogService, categoryService } from '@/services';
import type { CatalogItem, Category } from '@/types/catalog';
import { blankRow, newItemInput, overwriteInput, type CheckedRow, type ImportPlan, type ImportRow, type RowKind } from './importModel';

/** Whether this platform reads menu photos (Ayn has an AI key). Mock mode: no server, no photos. */
export async function photoCapabilities(): Promise<{ photos: boolean; maxImages: number }> {
  if (DATA_SOURCE === 'mock') return { photos: false, maxImages: 4 };
  try { return await api.get<{ photos: boolean; maxImages: number }>('/api/catalog/import/capabilities'); }
  catch { return { photos: false, maxImages: 4 }; }
}

/** A phone photo is 3–12 MB; the reader needs ~1600 px. JPEG at 0.85 keeps menus sharp at ~300 KB. */
async function shrink(file: File): Promise<{ mediaType: string; dataBase64: string; name: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { mediaType: 'image/jpeg', dataBase64: url.slice(url.indexOf(',') + 1), name: file.name };
}

interface ReadAnswer { items: { categoryEn: string; categoryAr: string; nameEn: string; nameAr: string; description: string; price?: number | null; translated: string[]; unclear: boolean }[]; notes?: string; cut?: boolean }

/** Reads photos one at a time (two at once), so each answer is quick and one bad photo does not lose the others. */
export async function readPhotos(files: File[], kind: RowKind, hint: string, onProgress: (done: number, total: number) => void):
  Promise<{ rows: ImportRow[]; problems: { name: string; message: string }[]; notes: string[] }> {
  const rows: ImportRow[] = [], problems: { name: string; message: string }[] = [], notes: string[] = [];
  let done = 0, next = 0;
  const results: (ImportRow[] | null)[] = new Array(files.length).fill(null);
  async function worker() {
    while (next < files.length) {
      const i = next++;
      try {
        const photo = await shrink(files[i]);
        const r = await api.post<ReadAnswer>('/api/catalog/import/read-photos', { images: [photo], hint });
        results[i] = r.items.map((it) => {
          const row = blankRow('photo', i + 1, kind);
          Object.assign(row, { nameEn: it.nameEn, nameAr: it.nameAr, categoryEn: it.categoryEn, categoryAr: it.categoryAr, description: it.description,
            price: it.price == null ? '' : String(it.price), translated: it.translated ?? [], unclear: !!it.unclear });
          return row;
        });
        if (r.notes) notes.push(`${files[i].name}: ${r.notes}`);
        if (r.cut) notes.push(`${files[i].name}: the photo had more items than one read can return; split it into two photos.`);
      } catch (e) {
        problems.push({ name: files[i].name, message: e instanceof Error ? e.message : String(e) });
      }
      onProgress(++done, files.length);
    }
  }
  await Promise.all([worker(), worker()]);
  for (const r of results) if (r) rows.push(...r);
  return { rows, problems, notes };
}

export async function loadCatalog(): Promise<{ items: CatalogItem[]; categories: Category[] }> {
  const [page, categories] = await Promise.all([catalogService.list({ pageSize: 5000, filters: { status: 'all' } }), categoryService.list()]);
  return { items: page.items, categories };
}

export interface ImportResult { created: CatalogItem[]; updated: CatalogItem[]; categories: number; failed: { name: string; message: string }[] }

/** Saves the plan the person confirmed: categories first, then items, four at a time, through the normal services. */
export async function applyPlan(plan: ImportPlan, onProgress: (done: number, total: number) => void): Promise<ImportResult> {
  const result: ImportResult = { created: [], updated: [], categories: 0, failed: [] };
  const total = plan.categories.length + plan.create.length + plan.overwrite.length;
  let done = 0;
  const catIds = new Map<string, string>();
  const existing = await categoryService.list();
  let order = existing.reduce((m, c) => Math.max(m, c.sortOrder ?? 0), 0);
  for (const c of plan.categories) {
    try {
      const made = await categoryService.create({ nameEn: c.nameEn, nameAr: c.nameAr, appliesTo: 'both', sortOrder: ++order, status: 'active' });
      catIds.set(c.key, made.id); result.categories++;
    } catch (e) { result.failed.push({ name: c.nameEn || c.nameAr, message: e instanceof Error ? e.message : String(e) }); }
    onProgress(++done, total);
  }
  const catFor = (c: CheckedRow) => (c.category ? c.category.id ?? catIds.get(c.category.createKey ?? '') ?? null : null);
  const jobs: (() => Promise<void>)[] = [
    ...plan.create.map((c) => async () => { result.created.push(await catalogService.create(newItemInput(c, catFor(c)))); }),
    ...plan.overwrite.map((c) => async () => {
      const { input, stockDelta } = overwriteInput(c, catFor(c));
      let saved = await catalogService.update(c.match!.id, input);
      if (stockDelta) saved = await catalogService.adjustStock(c.match!.id, stockDelta);
      result.updated.push(saved);
    }),
  ];
  const names = [...plan.create, ...plan.overwrite].map((c) => c.row.nameEn || c.row.nameAr);
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const i = next++;
      try { await jobs[i](); } catch (e) { result.failed.push({ name: names[i], message: e instanceof Error ? e.message : String(e) }); }
      onProgress(++done, total);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return result;
}
