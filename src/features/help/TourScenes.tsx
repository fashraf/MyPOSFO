import {
  BarChart3, Boxes, ChefHat, Check, CircleHelp, Coffee, Croissant, CupSoda, Landmark, PackagePlus, QrCode, ShieldCheck,
  ShoppingCart, Sparkles, Truck, Users,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';
import { useTicker } from './FlowAnimation';
import { INDUSTRIES } from './industries';
import type { TranslationKey } from '@/i18n';

/*
 * Small animated scenes for the welcome tour. Each one acts out its feature slowly (about 1.5 s a beat) on a white
 * card over the navy panel. Words come from the locale files; the figures are illustrations, not data.
 */

const card = 'rounded-xl bg-white shadow-lg shadow-black/10';
const ease = 'transition-all duration-700 ease-out';

function Welcome() {
  const { t } = useTranslation();
  const phase = useTicker(7, 600, 2600);
  const mods = [
    [ShoppingCart, t('auth.pillars.pos')], [Truck, t('auth.pillars.logistics')], [Boxes, t('auth.pillars.inventory')],
    [Users, t('auth.pillars.team')], [BarChart3, t('auth.pillars.finance')], [Landmark, t('auth.pillars.zatca')],
  ] as const;
  return (
    <div className="relative h-full w-full">
      <div className={cn(card, 'absolute left-1/2 top-1/2 z-[1] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 px-5 py-4')}>
        <img src="/nazad-mark.svg" alt="" aria-hidden className="h-10 w-10 rounded-lg" />
        <span className="text-xs font-semibold text-ink-900">{t('auth.moreThanPos')}</span>
      </div>
      {mods.map(([Icon, label], i) => {
        const angle = (i / mods.length) * Math.PI * 2 - Math.PI / 2;
        const shown = phase > i;
        return (
          <div
            key={label}
            className={cn(card, ease, 'absolute flex items-center gap-1.5 px-2 py-1.5 text-2xs font-medium text-ink-700', shown ? 'opacity-100' : 'scale-75 opacity-0')}
            style={{ left: `calc(50% + ${Math.cos(angle) * 33}% )`, top: `calc(50% + ${Math.sin(angle) * 34}%)`, transform: `translate(-50%,-50%) ${shown ? '' : 'scale(.75)'}` }}
          >
            <Icon aria-hidden className="h-3.5 w-3.5 text-[#1e3a8a]" />
            <span className="whitespace-nowrap">{label}</span>
          </div>
        );
      })}
    </div>
  );
}

function Industries() {
  const { t } = useTranslation();
  const phase = useTicker(INDUSTRIES.length, 1300, 1300);
  return (
    <div className="flex h-full w-full items-center justify-center px-1">
      <div className="grid w-full max-w-sm grid-cols-3 gap-2">
        {INDUSTRIES.map((industry, i) => {
          const Icon = industry.icon;
          const on = phase === i;
          return (
            <div key={industry.id} className={cn(card, ease, 'flex flex-col items-center gap-1 px-1.5 py-3 text-center', on ? 'scale-105 ring-2 ring-sky-300' : 'opacity-80')}>
              <span className={cn('grid h-9 w-9 place-items-center rounded-lg transition-transform duration-700', industry.tint, on && 'scale-110')}>
                <Icon aria-hidden className="h-5 w-5" />
              </span>
              <span className="text-[11px] font-semibold leading-tight text-ink-900">{t(`help.industries.${industry.id}.name` as TranslationKey)}</span>
              <span className={cn('text-[10px] leading-tight text-ink-500 transition-opacity duration-500', on ? 'opacity-100' : 'opacity-0')}>
                {t(`help.industries.${industry.id}.short` as TranslationKey)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Sell() {
  const phase = useTicker(6, 1300, 2400);
  const items = [[Coffee, 'Latte', 18], [Croissant, 'Croissant', 12], [CupSoda, 'Lemonade', 15]] as const;
  const inCart = Math.min(phase, 3);
  const total = items.slice(0, inCart).reduce((sum, [, , p]) => sum + p, 0);
  return (
    <div className="flex h-full w-full items-center justify-center gap-3 px-2" dir="ltr">
      <div className="grid grid-cols-1 gap-2">
        {items.map(([Icon, name], i) => (
          <div key={name} className={cn(card, ease, 'flex w-28 items-center gap-2 px-2.5 py-2', phase === i + 1 && 'scale-105 ring-2 ring-emerald-400')}>
            <Icon aria-hidden className="h-4 w-4 text-[#1e3a8a]" />
            <span className="text-xs font-medium text-ink-800">{name}</span>
          </div>
        ))}
      </div>
      <div className={cn(card, 'relative w-40 p-3')}>
        <div className="mb-2 flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide text-ink-400"><ShoppingCart aria-hidden className="h-3 w-3" /> Order #12</div>
        <div className="min-h-[66px] space-y-1">
          {items.slice(0, inCart).map(([, name, price]) => (
            <div key={name} className="flex justify-between text-xs text-ink-700 motion-safe:animate-[fadeUp_.5s_ease-out_both]"><span>{name}</span><span className="numeric">{price}.00</span></div>
          ))}
        </div>
        <div className="mt-2 flex justify-between border-t border-dashed border-ink-200 pt-2 text-sm font-bold text-ink-900"><span>Total</span><span className="numeric">{total}.00</span></div>
        <div className={cn(ease, 'absolute inset-0 grid place-items-center rounded-xl bg-white/85', phase >= 4 ? 'opacity-100' : 'pointer-events-none opacity-0')}>
          <span className={cn(ease, 'flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white', phase >= 4 ? 'scale-100' : 'scale-50')}>
            <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={3} /> Paid · QR
          </span>
        </div>
      </div>
    </div>
  );
}

function Kitchen() {
  const phase = useTicker(4, 1700, 2000);
  const cols = ['New', 'Preparing', 'Ready'];
  const col = Math.min(phase, 2);
  return (
    <div className="flex h-full w-full items-center justify-center px-2" dir="ltr">
      <div className="relative grid w-full max-w-sm grid-cols-3 gap-2">
        {cols.map((name, i) => (
          <div key={name} className="rounded-xl bg-white/10 p-2">
            <div className="mb-2 text-center text-2xs font-semibold uppercase tracking-wide text-white/70">{name}</div>
            <div className="h-24" />
            {i === 2 && phase === 3 && (
              <div className="absolute -bottom-1 right-0 flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-2xs font-bold text-amber-950 motion-safe:animate-[fadeUp_.5s_ease-out_both]">
                <Truck aria-hidden className="h-3 w-3" /> Driver
              </div>
            )}
          </div>
        ))}
        <div
          className={cn(card, 'absolute top-8 w-[calc(33.333%-0.75rem)] p-2 transition-[left] duration-[1200ms] ease-in-out')}
          style={{ left: `calc(${col * 33.333}% + 0.25rem)` }}
        >
          <div className="flex items-center justify-between text-2xs font-bold text-ink-900"><span>#12</span><ChefHat aria-hidden className="h-3 w-3 text-[#1e3a8a]" /></div>
          <div className="mt-1 space-y-0.5 text-2xs text-ink-600"><div>1 × Latte</div><div>1 × Croissant</div></div>
          <div className={cn('mt-1.5 h-1 rounded-full transition-colors duration-700', col === 0 ? 'bg-sky-400' : col === 1 ? 'bg-amber-400' : 'bg-emerald-500')} />
        </div>
      </div>
    </div>
  );
}

function Stock() {
  const phase = useTicker(4, 1600, 2200);
  const levels = [[72, 40, 40, 85], [55, 55, 30, 30], [64, 30, 30, 70]];
  return (
    <div className="flex h-full w-full items-center justify-center" dir="ltr">
      <div className={cn(card, 'w-60 p-3')}>
        <div className="mb-2 flex items-center justify-between text-2xs font-semibold uppercase tracking-wide text-ink-400">
          <span className="flex items-center gap-1"><Boxes aria-hidden className="h-3 w-3" /> Stock</span>
          {phase === 3 && <span className="flex items-center gap-1 rounded bg-emerald-50 px-1.5 text-emerald-700 motion-safe:animate-[fadeUp_.4s_ease-out_both]"><PackagePlus aria-hidden className="h-3 w-3" /> +Received</span>}
        </div>
        {['Coffee beans', 'Milk', 'Flour'].map((name, i) => {
          const level = levels[i]![phase]!;
          const low = level < 35;
          return (
            <div key={name} className="mb-2">
              <div className="mb-0.5 flex justify-between text-2xs text-ink-600"><span>{name}</span>{low && <span className="font-semibold text-rose-600">Low</span>}</div>
              <div className="h-2 overflow-hidden rounded-full bg-ink-100">
                <div className={cn('h-full rounded-full transition-all duration-[1100ms] ease-in-out', low ? 'bg-rose-500' : 'bg-[#1e3a8a]')} style={{ width: `${level}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Team() {
  const phase = useTicker(5, 1100, 2400);
  const people = [['Owner', 'bg-[#1e3a8a]', 'NA'], ['Manager', 'bg-violet-500', 'SM'], ['Cashier', 'bg-emerald-500', 'KH'], ['Kitchen', 'bg-amber-500', 'RA']];
  return (
    <div className="flex h-full w-full items-center justify-center" dir="ltr">
      <div className={cn(card, 'w-60 space-y-1.5 p-3')}>
        {people.map(([role, tone, initials], i) => (
          <div key={role} className={cn(ease, 'flex items-center gap-2 rounded-lg px-1.5 py-1', phase > i ? 'translate-x-0 opacity-100' : '-translate-x-3 opacity-0')}>
            <span className={cn('grid h-7 w-7 place-items-center rounded-full text-2xs font-bold text-white', tone)}>{initials}</span>
            <span className="flex-1 text-xs font-medium text-ink-800">{role}</span>
            <ShieldCheck aria-hidden className={cn('h-4 w-4 transition-colors duration-500', phase > i ? 'text-emerald-500' : 'text-ink-200')} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Money() {
  const phase = useTicker(3, 1800, 2600);
  const path = 'M4 70 L40 58 L76 62 L112 40 L148 44 L184 22 L220 12';
  return (
    <div className="flex h-full w-full items-center justify-center gap-3" dir="ltr">
      <div className={cn(card, 'w-56 p-3')}>
        <div className="flex items-baseline justify-between">
          <span className="text-2xs font-semibold uppercase tracking-wide text-ink-400">Profit</span>
          <span className={cn(ease, 'numeric text-lg font-bold text-emerald-600', phase >= 1 ? 'opacity-100' : 'opacity-0')}>+18.4%</span>
        </div>
        <svg viewBox="0 0 224 80" className="mt-1 h-20 w-full" aria-hidden>
          <path d={path} fill="none" stroke="#e5e7eb" strokeWidth="2" />
          <path
            d={path}
            fill="none"
            stroke="#1e3a8a"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray="260"
            strokeDashoffset={phase === 0 ? 260 : 0}
            style={{ transition: phase === 0 ? 'none' : 'stroke-dashoffset 1.6s ease-in-out' }}
          />
        </svg>
      </div>
      <div className={cn(card, ease, 'flex flex-col items-center gap-1 p-3', phase >= 2 ? 'scale-100 opacity-100' : 'scale-75 opacity-0')}>
        <QrCode aria-hidden className="h-10 w-10 text-ink-900" />
        <span className="flex items-center gap-1 text-2xs font-bold text-emerald-600"><Check aria-hidden className="h-3 w-3" strokeWidth={3} /> ZATCA</span>
      </div>
    </div>
  );
}

function Help() {
  const phase = useTicker(3, 1500, 2600);
  return (
    <div className="flex h-full w-full items-center justify-center" dir="ltr">
      <div className={cn(card, 'relative h-40 w-72 overflow-hidden')}>
        <div className="flex h-9 items-center justify-end gap-1.5 border-b border-ink-100 px-2">
          <span className="h-5 w-16 rounded bg-ink-100" />
          <span className="grid h-6 w-6 place-items-center rounded-md border border-ink-200"><Sparkles aria-hidden className="h-3 w-3 text-ink-400" /></span>
          <span className={cn('relative grid h-6 w-6 place-items-center rounded-md bg-[#1e3a8a] text-white', phase === 0 && 'motion-safe:animate-pulse')}>
            <CircleHelp aria-hidden className="h-3.5 w-3.5" />
            {phase === 0 && <span className="absolute inset-0 animate-ping rounded-md bg-[#1e3a8a]/40" />}
          </span>
        </div>
        <div className={cn('absolute bottom-0 right-0 top-9 w-40 border-l border-ink-100 bg-white p-2 transition-transform duration-700 ease-out', phase >= 1 ? 'translate-x-0' : 'translate-x-full')}>
          <div className="mb-2 flex gap-1 text-[9px] font-semibold">
            <span className={cn('rounded px-1.5 py-0.5 transition-colors duration-500', phase === 1 ? 'bg-[#1e3a8a] text-white' : 'bg-ink-100 text-ink-500')}>This page</span>
            <span className={cn('rounded px-1.5 py-0.5 transition-colors duration-500', phase === 2 ? 'bg-[#1e3a8a] text-white' : 'bg-ink-100 text-ink-500')}>Everything</span>
          </div>
          {[0, 1, 2].map((i) => <div key={i} className="mb-1.5 h-2 rounded bg-ink-100" style={{ width: `${90 - i * 18}%` }} />)}
          <div className="mt-2 flex items-center gap-1">
            {[0, 1, 2, 3].map((i) => <span key={i} className={cn('h-3 w-3 rounded-full transition-colors duration-500', i <= phase ? 'bg-[#1e3a8a]' : 'bg-ink-200')} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

export const TOUR_STEPS = ['welcome', 'industries', 'sell', 'kitchen', 'stock', 'team', 'money', 'help'] as const;
export type TourStep = (typeof TOUR_STEPS)[number];

export const TOUR_SCENES: Record<TourStep, () => JSX.Element> = {
  welcome: Welcome, industries: Industries, sell: Sell, kitchen: Kitchen, stock: Stock, team: Team, money: Money, help: Help,
};
