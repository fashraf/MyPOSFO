import { CheckCircle2, ShoppingBag, Scissors, Sparkles, UtensilsCrossed, WashingMachine, Wrench, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';

export type IndustryId = 'food' | 'retail' | 'beauty' | 'laundry' | 'services' | 'more';

export interface Industry {
  id: IndustryId;
  /** The sign-up "business type" values this industry covers. */
  types: string[];
  icon: LucideIcon;
  /** Icon tile colours (background, foreground). */
  tint: string;
}

/**
 * Every kind of business Nazad runs end to end. The same six appear on the sign-in page, in the activation email
 * (MyPosAPI EmailTemplates.Industries), in the welcome tour and in Help; words live in help.industries.* (en/ar).
 */
export const INDUSTRIES: Industry[] = [
  { id: 'food', types: ['restaurant', 'cafe', 'bakery'], icon: UtensilsCrossed, tint: 'bg-orange-100 text-orange-700' },
  { id: 'retail', types: ['retail', 'grocery', 'wholesale'], icon: ShoppingBag, tint: 'bg-sky-100 text-sky-700' },
  { id: 'beauty', types: ['barber', 'salon'], icon: Scissors, tint: 'bg-pink-100 text-pink-700' },
  { id: 'laundry', types: ['laundry'], icon: WashingMachine, tint: 'bg-cyan-100 text-cyan-700' },
  { id: 'services', types: ['repair', 'professional', 'education'], icon: Wrench, tint: 'bg-amber-100 text-amber-700' },
  { id: 'more', types: [], icon: Sparkles, tint: 'bg-violet-100 text-violet-700' },
];

export const BUSINESS_TYPE_IDS = ['restaurant', 'cafe', 'bakery', 'retail', 'grocery', 'wholesale', 'barber', 'salon', 'laundry', 'repair', 'professional', 'education', 'other'] as const;

const TYPE_ALIASES: Record<string, string> = {
  coffee: 'cafe', 'coffee shop': 'cafe', coffeeshop: 'cafe', cafeteria: 'cafe', 'مقهى': 'cafe', 'كافيه': 'cafe', 'كوفي': 'cafe',
  'مطعم': 'restaurant', food: 'restaurant', 'food truck': 'restaurant',
  'مخبز': 'bakery', 'مخبوزات': 'bakery', pastry: 'bakery', patisserie: 'bakery',
  'retail shop': 'retail', shop: 'retail', store: 'retail', 'متجر': 'retail', 'تجزئة': 'retail',
  supermarket: 'grocery', minimarket: 'grocery', 'بقالة': 'grocery', 'سوبرماركت': 'grocery',
  wholesaler: 'wholesale', 'جملة': 'wholesale', 'بيع بالجملة': 'wholesale',
  'barber shop': 'barber', barbershop: 'barber', barbers: 'barber', 'حلاق': 'barber', 'صالون حلاقة': 'barber', 'حلاقة': 'barber',
  beauty: 'salon', 'beauty salon': 'salon', spa: 'salon', 'صالون': 'salon', 'صالون تجميل': 'salon', 'مشغل': 'salon',
  'dry cleaning': 'laundry', 'dry cleaner': 'laundry', laundromat: 'laundry', 'مغسلة': 'laundry', 'مغسلة ملابس': 'laundry',
  'repair shop': 'repair', workshop: 'repair', maintenance: 'repair', 'ورشة': 'repair', 'صيانة': 'repair',
  'professional services': 'professional', services: 'professional', consulting: 'professional', 'خدمات': 'professional', 'خدمات مهنية': 'professional',
  training: 'education', school: 'education', academy: 'education', 'تعليم': 'education', 'تدريب': 'education',
  others: 'other', 'أخرى': 'other', 'اخرى': 'other',
};

/**
 * HR-P0-03 / OPS-P0-03: the one stable id for any spelling of a business type (case, spaces, dashes, underscores,
 * accents, Arabic). "Barber shop" used to fall back to the generic checkout (provider optional instead of required).
 * Unknown → 'other' (shown as such), empty → null. Must match BusinessTypes.Canonical in MyPosAPI.
 */
export function canonicalBusinessType(raw: string | null | undefined): string | null {
  let text = (raw ?? '').trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!text) return null;
  text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
  if ((BUSINESS_TYPE_IDS as readonly string[]).includes(text)) return text;
  if (TYPE_ALIASES[text]) return TYPE_ALIASES[text];
  const words = text.split(' ');
  const known = BUSINESS_TYPE_IDS.find((t) => t !== 'other' && words.includes(t));
  if (known) return known;
  /* "صالون نسائي", "The barber shop", "مغسلة الأمل": a known alias inside the name (pairs of words first, then single
     words, with the Arabic article "ال" taken off). */
  const bare = words.map((w) => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : w));
  for (const list of [words, bare]) {
    for (let i = 0; i + 1 < list.length; i++) { const hit = TYPE_ALIASES[`${list[i]} ${list[i + 1]}`]; if (hit) return hit; }
    for (const w of list) if (TYPE_ALIASES[w]) return TYPE_ALIASES[w];
  }
  return 'other';
}

/** The industry for a sign-up business type ("Laundry", "barber"…); unknown or missing → null. */
export function industryFor(businessType: string | null | undefined): Industry | null {
  const type = canonicalBusinessType(businessType) ?? '';
  if (!type) return null;
  return INDUSTRIES.find((i) => i.types.includes(type)) ?? INDUSTRIES.find((i) => i.id === 'more')!;
}

const k = (id: IndustryId, part: string) => `help.industries.${id}.${part}` as TranslationKey;

/** The six industries as icon tiles with their 3–4 word line; the person's own one is outlined. */
export function IndustryTiles({ current, columns = 3, dense = false, className }: { current?: IndustryId | null; columns?: 2 | 3; dense?: boolean; className?: string }) {
  const { t } = useTranslation();
  return (
    <ul className={cn('grid gap-2', columns === 3 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2', className)} data-testid="industry-tiles">
      {INDUSTRIES.map((industry, i) => {
        const Icon = industry.icon;
        const mine = industry.id === current;
        return (
          <li
            key={industry.id}
            className={cn(
              'flex items-center gap-2 rounded-xl border border-dashed bg-white/80 backdrop-blur-[1px] motion-safe:animate-[fadeUp_.6s_ease-out_both]',
              dense ? 'px-2 py-1.5' : 'px-2.5 py-2',
              mine ? 'border-solid border-[#1e3a8a] ring-1 ring-[#1e3a8a]/20' : 'border-ink-300',
            )}
            style={{ animationDelay: `${120 + i * 80}ms` }}
          >
            <span className={cn('grid shrink-0 place-items-center rounded-md', dense ? 'h-6 w-6' : 'h-7 w-7', industry.tint)}>
              <Icon aria-hidden className={dense ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
            </span>
            <span className="min-w-0">
              <span className={cn('block font-semibold leading-tight text-ink-900', dense ? 'text-2xs' : 'text-xs')}>{t(k(industry.id, 'name'))}</span>
              <span className={cn('block leading-tight text-ink-500', dense ? 'text-[10px] leading-tight' : 'text-2xs')}>{t(k(industry.id, 'short'))}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** "Made for laundry & dry cleaning": three things that matter to this kind of business. */
export function MadeForCard({ industry, className }: { industry: Industry; className?: string }) {
  const { t } = useTranslation();
  const Icon = industry.icon;
  return (
    <div className={cn('rounded-xl border border-[#1e3a8a]/20 bg-[#1e3a8a]/[0.05] p-3.5', className)} data-testid={`made-for-${industry.id}`}>
      <div className="flex items-center gap-2.5">
        <span className={cn('grid h-8 w-8 place-items-center rounded-lg', industry.tint)}><Icon aria-hidden className="h-4 w-4" /></span>
        <p className="text-sm font-semibold text-[#1e3a8a]">
          {industry.id === 'more' ? t('help.madeForYou') : t('help.madeFor', { name: t(k(industry.id, 'name')) })}
        </p>
      </div>
      <ul className="mt-2.5 space-y-1.5">
        {(['p1', 'p2', 'p3'] as const).map((p) => (
          <li key={p} className="flex items-start gap-2 text-sm text-ink-700">
            <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
            {t(k(industry.id, p))}
          </li>
        ))}
      </ul>
    </div>
  );
}
