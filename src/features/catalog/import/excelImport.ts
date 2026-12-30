/**
 * Excel (.xlsx) and CSV in, and the template out. Columns are found by their header, in English or Arabic, in any
 * order; unknown columns are ignored. The Excel library loads only when a file is chosen.
 */
import { blankRow, type ImportRow, type RowKind } from './importModel';

type Col = 'categoryEn' | 'categoryAr' | 'nameEn' | 'nameAr' | 'variantEn' | 'variantAr' | 'kind' | 'price' | 'cost' | 'sku' | 'barcode' | 'stock' | 'description';

const HEADERS: Record<Col, string[]> = {
  categoryEn: ['category en', 'category (en)', 'category english', 'category', 'section', 'group'],
  categoryAr: ['category ar', 'category (ar)', 'category arabic', 'التصنيف', 'الفئة', 'القسم', 'التصنيف (عربي)'],
  nameEn: ['name en', 'name (en)', 'name english', 'english name', 'item', 'item name', 'product', 'product name', 'name'],
  nameAr: ['name ar', 'name (ar)', 'name arabic', 'arabic name', 'الاسم', 'اسم الصنف', 'الصنف', 'الاسم (عربي)', 'اسم المنتج'],
  variantEn: ['size', 'size (en)', 'option', 'option (en)', 'variant', 'variant (en)', 'size en', 'option en'],
  variantAr: ['size (ar)', 'option (ar)', 'variant (ar)', 'الحجم', 'الخيار', 'الحجم (عربي)', 'الخيار (عربي)', 'size ar', 'option ar'],
  kind: ['type', 'kind', 'النوع'],
  price: ['price', 'price (sar)', 'selling price', 'sale price', 'السعر', 'سعر البيع', 'السعر (ريال)'],
  cost: ['cost', 'cost (sar)', 'cost price', 'التكلفة', 'سعر التكلفة'],
  sku: ['sku', 'code', 'item code', 'product code', 'الرمز', 'رمز الصنف', 'كود'],
  barcode: ['barcode', 'bar code', 'ean', 'الباركود', 'باركود'],
  stock: ['stock', 'quantity', 'qty', 'on hand', 'الكمية', 'المخزون'],
  description: ['description', 'details', 'الوصف'],
};

const clean = (h: unknown) => String(h ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[*:]/g, '').trim();

export const TEMPLATE_COLUMNS: { col: Col; en: string; ar: string; sample: string[] }[] = [
  { col: 'categoryEn', en: 'Category (EN)', ar: 'التصنيف (EN)', sample: ['Hot drinks', 'Retail'] },
  { col: 'categoryAr', en: 'Category (AR)', ar: 'التصنيف (عربي)', sample: ['مشروبات ساخنة', 'منتجات'] },
  { col: 'nameEn', en: 'Name (EN)', ar: 'الاسم (EN)', sample: ['Latte', 'Latte', 'Coffee beans 250 g'] },
  { col: 'nameAr', en: 'Name (AR)', ar: 'الاسم (عربي)', sample: ['لاتيه', 'لاتيه', 'حبوب قهوة 250 جم'] },
  { col: 'variantEn', en: 'Size (EN)', ar: 'الحجم (EN)', sample: ['Small', 'Large', ''] },
  { col: 'variantAr', en: 'Size (AR)', ar: 'الحجم (عربي)', sample: ['صغير', 'كبير', ''] },
  { col: 'kind', en: 'Type', ar: 'النوع', sample: ['menu item', 'menu item', 'product'] },
  { col: 'price', en: 'Price (SAR)', ar: 'السعر (ريال)', sample: ['14', '18', '45'] },
  { col: 'cost', en: 'Cost (SAR)', ar: 'التكلفة', sample: ['', '', '28'] },
  { col: 'sku', en: 'SKU', ar: 'الرمز', sample: ['', '', 'BEAN-250'] },
  { col: 'barcode', en: 'Barcode', ar: 'الباركود', sample: ['', '', '6281234567890'] },
  { col: 'stock', en: 'Stock', ar: 'المخزون', sample: ['', '', '40'] },
  { col: 'description', en: 'Description', ar: 'الوصف', sample: ['Double shot', 'Double shot', ''] },
];

function kindOf(text: string, fallback: RowKind): RowKind {
  const t = clean(text);
  if (!t) return fallback;
  if (/product|stock|retail|منتج|بضاعة/.test(t)) return 'product';
  if (/menu|dish|service|meal|item|طبق|خدمة|وجبة|صنف/.test(t)) return 'service';
  return fallback;
}

/** Rows of cells (header first) → import rows. */
export function rowsFromTable(table: string[][], fallbackKind: RowKind): { rows: ImportRow[]; missing: string[]; found: string[] } {
  const headerAt = table.findIndex((r) => r.some((c) => clean(c)));
  if (headerAt < 0) return { rows: [], missing: ['nameEn'], found: [] };
  const header = table[headerAt].map(clean);
  const pos = {} as Record<Col, number>;
  for (const col of Object.keys(HEADERS) as Col[]) {
    /* Exact header first, then the generic words ("name", "category") only if nothing more specific matched. */
    const idx = header.findIndex((h) => HEADERS[col].includes(h));
    pos[col] = idx;
  }
  /* "name" alone is English unless an English column already exists; same for "category". */
  if (pos.nameEn >= 0 && pos.nameEn === pos.nameAr) pos.nameAr = -1;
  const found = (Object.keys(pos) as Col[]).filter((c) => pos[c] >= 0);
  const missing = pos.nameEn < 0 && pos.nameAr < 0 ? ['name'] : [];
  const rows: ImportRow[] = [];
  table.slice(headerAt + 1).forEach((cells, i) => {
    const get = (c: Col) => (pos[c] >= 0 ? String(cells[pos[c]] ?? '').trim() : '');
    if (!cells.some((c) => String(c ?? '').trim())) return;
    const r = blankRow('excel', headerAt + i + 2, fallbackKind);
    r.variantEn = get('variantEn'); r.variantAr = get('variantAr');
    r.nameEn = get('nameEn'); r.nameAr = get('nameAr'); r.categoryEn = get('categoryEn'); r.categoryAr = get('categoryAr');
    r.price = get('price'); r.cost = get('cost'); r.sku = get('sku'); r.barcode = get('barcode'); r.stock = get('stock'); r.description = get('description');
    r.kind = kindOf(get('kind'), r.sku || r.barcode || r.stock ? 'product' : fallbackKind);
    rows.push(r);
  });
  return { rows, missing, found };
}

function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  const delim = (text.split('\n')[0].match(/;/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

/** Reads the first sheet of an .xlsx, or a .csv. */
export async function readSpreadsheet(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return parseCsv((await file.text()).replace(/^﻿/, ''));
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets.find((w) => w.rowCount > 0);
  if (!ws) return [];
  const table: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      const v = cell.value as unknown;
      const text = v == null ? '' : typeof v === 'object'
        ? ('result' in (v as object) ? String((v as { result: unknown }).result ?? '') : 'richText' in (v as object) ? (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('') : 'text' in (v as object) ? String((v as { text: unknown }).text) : String(v))
        : String(v);
      cells[col - 1] = text;
    });
    table.push(Array.from(cells, (c) => c ?? ''));
  });
  return table;
}

/** The template: one sheet with the headers in English and Arabic and two example rows to replace. */
/** NQA-09: service businesses get service examples ("service" type, no stock), not coffee. */
const SERVICE_SAMPLES: Partial<Record<Col, string[]>> = {
  categoryEn: ['Hair', 'Hair', 'Products'], categoryAr: ['الشعر', 'الشعر', 'منتجات'],
  nameEn: ['Haircut', 'Haircut', 'Beard oil 50 ml'], nameAr: ['قص شعر', 'قص شعر', 'زيت لحية 50 مل'],
  variantEn: ['Adult', 'Child', ''], variantAr: ['بالغ', 'طفل', ''],
  kind: ['service', 'service', 'product'], price: ['40', '25', '39'], cost: ['', '', '18'],
  sku: ['', '', 'OIL-50'], barcode: ['', '', '6281234567891'], stock: ['', '', '20'], description: ['Wash and cut', 'Under 12', ''],
};

export async function downloadTemplate(language: 'en' | 'ar', importType: 'product' | 'service' = 'product'): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(language === 'ar' ? 'الأصناف' : 'Items', { views: [{ state: 'frozen', ySplit: 1, rightToLeft: language === 'ar' }] });
  ws.columns = TEMPLATE_COLUMNS.map((c) => ({ header: c.en, key: c.col, width: Math.max(14, c.en.length + 6) }));
  const sample = (c: (typeof TEMPLATE_COLUMNS)[number]) => (importType === 'service' ? SERVICE_SAMPLES[c.col] ?? c.sample.map(() => '') : c.sample);
  TEMPLATE_COLUMNS[0].sample.forEach((_, i) => ws.addRow(Object.fromEntries(TEMPLATE_COLUMNS.map((c) => [c.col, sample(c)[i]]))));
  ws.getRow(1).font = { bold: true };
  const notes = wb.addWorksheet(language === 'ar' ? 'تعليمات' : 'How to fill');
  [
    ['Name (EN) or Name (AR) is required; fill both if you can. / الاسم مطلوب بلغة واحدة على الأقل.'],
    [importType === 'service'
      ? 'Type: "service" (work or time you sell, no stock) or "product" (stock items). / النوع: خدمة أو منتج.'
      : 'Type: "menu item" (dishes, drinks, no stock) or "product" (stock items). / النوع: صنف قائمة أو منتج.'],
    ['Price in SAR, numbers only. / السعر بالريال، أرقام فقط.'],
    ['Sizes or options (Small/Large, Shirt/Suit, Sedan/SUV): one row per option with the same name; the item gets one option per row. / الأحجام أو الخيارات: صف لكل خيار بنفس الاسم.'],
    ['SKU / barcode: used to recognise items you already have. / الرمز والباركود للتعرف على الأصناف الموجودة.'],
    ['Stock: products only. / المخزون للمنتجات فقط.'],
  ].forEach((r) => notes.addRow(r));
  notes.getColumn(1).width = 110;
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a'); a.href = url; a.download = importType === 'service' ? 'nazad-services-template.xlsx' : 'nazad-items-template.xlsx'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
