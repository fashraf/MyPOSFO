import type { Language } from './config';

/** Title and description in the language on screen (index.html carries both for crawlers and link previews). */
const SEO: Record<Language, { title: string; description: string }> = {
  en: {
    title: 'Nazad — More than a POS',
    description: 'Run your whole business end to end: point of sale, kitchen and delivery, inventory, team, finance and ZATCA e-invoicing — for restaurants, retail, barbers, laundries and services.',
  },
  ar: {
    title: 'نزاد — أكثر من نقطة بيع',
    description: 'أدِر منشأتك بالكامل: نقطة البيع والمطبخ والتوصيل والمخزون والفريق والمالية والفوترة الإلكترونية (زاتكا) — للمطاعم والمتاجر والصالونات والمغاسل والخدمات.',
  },
};

export function applySeo(language: Language): void {
  const seo = SEO[language];
  document.title = seo.title;
  document.querySelector('meta[name="description"]')?.setAttribute('content', seo.description);
}
