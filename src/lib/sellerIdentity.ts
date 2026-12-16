import { activeTax } from '../types/tax';

/**
 * The seller details a receipt prints, taken from the same place ZATCA signed them.
 *
 * Root cause of defect 02 (SUNMI V2, 2026-12-15): receipts used `ctx.taxNumber ?? tax settings ?? company.vatNumber`.
 * No caller sets ctx.taxNumber, and on a device the tax settings and the company profile can both be empty
 * (the VAT number lives in the ZATCA set-up), so the line printed "VAT number:" with nothing after it while the
 * QR code carried the real 15-digit number. The QR value now comes first, so paper and QR always match.
 */

/** Read the ZATCA QR (TLV, base64): tag 1 = seller name, 2 = VAT number. Returns {} when it cannot be read. */
export function qrSeller(qrBase64?: string | null): { name?: string; vat?: string } {
  if (!qrBase64) return {};
  try {
    const bin = atob(qrBase64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const out: { name?: string; vat?: string } = {};
    let i = 0;
    while (i + 2 <= bytes.length) {
      const tag = bytes[i];
      const len = bytes[i + 1];
      const value = new TextDecoder().decode(bytes.slice(i + 2, i + 2 + len));
      if (tag === 1) out.name = value;
      if (tag === 2) out.vat = value;
      i += 2 + len;
    }
    return out;
  } catch {
    return {};
  }
}

/** The VAT number to print: the signed QR first, then what the receipt was given, then settings, then the company profile. */
export function sellerVat(qrBase64: string | null | undefined, ...fallbacks: Array<string | null | undefined>): string {
  const fromQr = qrSeller(qrBase64).vat?.trim();
  if (fromQr) return fromQr;
  for (const f of [...fallbacks, activeTax().registrationNumber]) if (f?.trim()) return f.trim();
  return '';
}

const ENGLISH_DEFAULTS = new Set(['vat number', 'vat no.', 'vat no', 'vat', 'tax number', 'vat registration number']);

/** The label for the VAT number: the saved label, except an English default on an Arabic receipt uses the Arabic one. */
export function vatLabel(saved: string | null | undefined, ar: boolean, arabicDefault: string, englishDefault: string): string {
  const s = saved?.trim();
  if (!s) return ar ? arabicDefault : englishDefault;
  if (ar && ENGLISH_DEFAULTS.has(s.toLowerCase())) return arabicDefault;
  return s;
}

/** True when the second line would only repeat the first (same Arabic and English name, or a branch named like the shop). */
export function same(a?: string | null, b?: string | null): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}
