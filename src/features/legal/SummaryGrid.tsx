import { legalIcon } from './legalIcons';
import type { SummaryPoint } from '@/services/legalService';

/** The terms in ten points: an icon, a short title and one sentence each. */
export function SummaryGrid({ points, ar }: { points: SummaryPoint[]; ar: boolean }) {
  return (
    <ol className="grid gap-2.5 sm:grid-cols-2" data-testid="legal-summary">
      {points.map((p, i) => {
        const Icon = legalIcon(p.icon);
        return (
          <li key={i} className="flex gap-3 rounded-xl border border-ink-200 bg-surface p-3" data-icon={p.icon}>
            <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700">
              <Icon aria-hidden className="h-5 w-5" />
              <span className="numeric absolute -end-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-brand-600 px-1 text-[10px] font-semibold text-white">{i + 1}</span>
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink-900">{ar ? p.titleAr : p.titleEn}</span>
              <span className="mt-0.5 block text-sm leading-6 text-ink-600">{ar ? p.ar : p.en}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
