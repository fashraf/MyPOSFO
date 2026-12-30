/**
 * K-03: what the items come to before the discount, in the same terms as the prices: incl. VAT when prices include it
 * (then items − discount = total), excl. VAT when tax is added on top (then items − discount + VAT = total).
 * subtotalH is already after the discount and excl. VAT, which made "107.83 − 5 + 16.17" look like a double deduction.
 */
export function itemsBeforeDiscountH(t: { subtotalH: number; discountH: number; totalH: number; pricesIncludeTax?: boolean; taxEnabled?: boolean }): number {
  return t.pricesIncludeTax && t.taxEnabled ? t.totalH + t.discountH : t.subtotalH + t.discountH;
}
