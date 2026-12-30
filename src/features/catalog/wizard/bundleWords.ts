import type { TranslationKey, TranslationValues } from '@/i18n';

/**
 * NQA-05: outside food service a combo is a package/bundle. These keys swap the meal wording for neutral wording;
 * everything else keeps its own text.
 */
export const BUNDLE_WORDS: Partial<Record<TranslationKey, TranslationKey>> = {
  'itemWizard.type.combo.title': 'bundle.type.title',
  'itemWizard.type.combo.hint': 'bundle.type.hint',
  'itemWizard.type.combo.example': 'bundle.type.example',
  'itemWizard.combo.mealPrice': 'bundle.price',
  'itemWizard.details.mealPrice': 'bundle.price',
  'itemWizard.steps.meal': 'bundle.step',
  'itemWizard.combo.question': 'bundle.question',
  'itemWizard.combo.partName': 'bundle.partName',
  'itemWizard.combo.noSaving': 'bundle.noSaving',
  'itemWizard.combo.needPart': 'bundle.needPart',
  'itemWizard.options.comboQuestion': 'bundle.optionsQuestion',
  'itemWizard.options.question': 'bundle.optionsAsk',
  'combo2.addFirst': 'bundle.addFirst',
  'combo2.newTitle': 'bundle.newTitle',
  'combo2.partName': 'bundle.whichPart',
  'combo2.addToMeal': 'bundle.addTo',
  'combo2.saveHint': 'bundle.saveHint',
  'combo3.partNameHint': 'bundle.partNameHint',
  'combo3.mainChosen': 'bundle.mainChosen',
};

/** Wrap t(): the bundle wording when this business is not food service. */
type T = (key: TranslationKey, values?: TranslationValues) => string;
export function bundleT(t: T, food: boolean): T {
  if (food) return t;
  return (key, values) => t(BUNDLE_WORDS[key] ?? key, values);
}
