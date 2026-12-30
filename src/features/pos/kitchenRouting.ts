import type { CatalogItem } from '@/types/catalog';
import type { SaleLine, SaleLineModifier } from '@/types/sales';

/**
 * Where an order's prepared items go, and which items those are (R2-02). Kept apart from the POS page so the sanity run
 * calls exactly this code for each business type.
 *
 * Root cause of R2-02: outside food service the route still defaulted to 'kitchen', and every part of a bundle was sent
 * whatever it was. Now nothing is routed without a kitchen, and only parts that are made to order are prepared.
 */
export function kitchenRouteFor<R extends string>(food: boolean, routing: Partial<Record<string, R>> | undefined, orderType: string): R | 'none' | 'kitchen' {
  if (!food) return 'none';
  return routing?.[orderType] ?? 'kitchen';
}

export function kitchenItemsFor(lines: SaleLine[], catalog: CatalogItem[], language: string) {
  const modifierText = (mods?: SaleLineModifier[]) =>
    (mods ?? []).map((m) => (language === 'ar' ? m.nameAr : m.nameEn)).join('، ');
  const withMods = (name: string, mods?: SaleLineModifier[]) =>
    mods && mods.length > 0 ? `${name} · ${mods.map((m) => m.nameEn).join(' · ')}` : name;

  return lines.flatMap((line) => {
    if (line.components && line.components.length > 0) {
      /* R2-02 root cause: every part of a bundle went to the kitchen, whatever it was. Only parts whose own item is
         made to order (requiresPreparation) are prepared — a haircut inside a bundle never is. */
      return line.components.filter((component) => catalog.find((c) => c.id === component.itemId)?.requiresPreparation === true).map((component) => ({
        productId: component.itemId,
        nameAr: component.nameAr,
        nameEn: withMods(component.nameEn, component.modifiers),
        quantity: component.quantity * line.quantity,
        note: [`${language === 'ar' ? line.nameAr : line.nameEn}`, modifierText(component.modifiers)].filter(Boolean).join(' — '),
        baseAr: component.nameAr,
        baseEn: component.nameEn,
        mods: (component.modifiers ?? []).map((m) => ({ ar: m.nameAr, en: m.nameEn })),
        mealAr: line.nameAr,
        mealEn: line.nameEn,
      }));
    }
    const item = catalog.find((candidate) => candidate.id === line.itemId);
    if (!item?.requiresPreparation) return [];
    return [{
      productId: line.itemId,
      nameAr: line.nameAr,
      nameEn: withMods(line.nameEn, line.modifiers),
      quantity: line.quantity,
      note: modifierText(line.modifiers),
      baseAr: line.nameAr,
      baseEn: line.nameEn,
      mods: (line.modifiers ?? []).map((m) => ({ ar: m.nameAr, en: m.nameEn })),
    }];
  });
}
