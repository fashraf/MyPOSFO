/**
 * Menu import: rows as read from an Excel/CSV file, and the text helpers every import step shares (name matching with
 * Arabic letters normalised, prices typed in Arabic or English digits). The review itself works on importDoc.ts.
 */
import type { CatalogItemKind } from '@/types/catalog';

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
  /** Size / option label (Excel "Size" column): rows with the same name become one item with these options. */
  variantEn?: string;
  variantAr?: string;
  /** Fields the photo reader wrote itself (not printed on the menu). */
  translated: string[];
  unclear: boolean;
  decision: 'overwrite' | 'skip' | null;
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
