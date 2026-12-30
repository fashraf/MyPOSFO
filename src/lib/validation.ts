/**
 * Shared field checks (NQA-12). The server applies the same rules; these give the message before the review step.
 * Phone: 9–15 digits, optional leading +, spaces or dashes between. VAT (Saudi): 15 digits, starting and ending with 3.
 */
export function phoneOk(phone: string): boolean {
  const value = phone.trim();
  if (!value) return true;
  const digits = value.replace(/\D/g, '').length;
  return /^\+?[0-9][0-9 \-]{7,18}[0-9]$/.test(value) && digits >= 9 && digits <= 15;
}

export function vatOk(vat: string): boolean {
  const value = vat.trim();
  return !value || /^3\d{13}3$/.test(value);
}
