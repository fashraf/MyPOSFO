import { useEffect, useState } from 'react';
import { Check, Pause, Play, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useTranslation } from '@/i18n';

/** True when the person asked the system for less motion. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A slow, looping counter: 0, 1, … count-1, then a rest on the last step, then again.
 * Paused (or reduced motion) holds on the last step so every part stays visible.
 */
export function useTicker(count: number, stepMs = 1700, restMs = 2200, paused = false): number {
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    setPhase(0);
  }, [count]);
  useEffect(() => {
    if (paused || prefersReducedMotion()) {
      setPhase(count - 1);
      return;
    }
    const timer = window.setTimeout(() => setPhase((p) => (p + 1) % count), phase === count - 1 ? restMs : stepMs);
    return () => window.clearTimeout(timer);
  }, [phase, count, stepMs, restMs, paused]);
  return phase;
}

export interface FlowStep {
  icon: LucideIcon;
  label: string;
}

/**
 * The workflow of a screen, in slow motion: each step lights up in turn along a track that fills behind it, with
 * the current step's name written large underneath. Loops; pause holds everything visible.
 */
export function FlowAnimation({ steps, className }: { steps: FlowStep[]; className?: string }) {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  const active = useTicker(steps.length, 1800, 2400, paused);
  const fill = steps.length > 1 ? (active / (steps.length - 1)) * 100 : 100;

  return (
    <div className={cn('relative rounded-xl border border-[#1e3a8a]/15 bg-gradient-to-br from-[#1e3a8a]/[0.06] to-transparent p-4', className)} data-testid="help-flow">
      <button
        type="button"
        onClick={() => setPaused((p) => !p)}
        aria-label={paused ? t('help.play') : t('help.pause')}
        title={paused ? t('help.play') : t('help.pause')}
        className="absolute end-2 top-2 grid h-7 w-7 place-items-center rounded-md text-ink-400 transition-colors hover:bg-white hover:text-ink-700"
      >
        {paused ? <Play aria-hidden className="h-3.5 w-3.5" /> : <Pause aria-hidden className="h-3.5 w-3.5" />}
      </button>

      <div className="relative mx-auto mt-2 flex max-w-md items-start justify-between">
        {/* The track runs between the first and last node centres. */}
        <div aria-hidden className="absolute inset-x-[22px] top-[21px] h-[3px] rounded-full bg-ink-200">
          <div
            className="absolute inset-y-0 start-0 rounded-full bg-[#1e3a8a] transition-[width] duration-[1200ms] ease-in-out"
            style={{ width: `${fill}%` }}
          />
        </div>
        {steps.map((step, i) => {
          const Icon = step.icon;
          const done = i < active;
          const now = i === active;
          return (
            <div key={i} className="relative z-[1] flex w-[22%] flex-col items-center text-center">
              <span
                className={cn(
                  'relative grid h-11 w-11 place-items-center rounded-full border-2 transition-all duration-700 ease-out',
                  now && 'scale-110 border-[#1e3a8a] bg-[#1e3a8a] text-white shadow-[0_0_0_6px_rgba(30,58,138,0.15)]',
                  done && 'border-[#1e3a8a] bg-white text-[#1e3a8a]',
                  !now && !done && 'border-ink-200 bg-white text-ink-300',
                )}
              >
                <Icon aria-hidden className="h-5 w-5" />
                {done && (
                  <span className="absolute -end-1 -top-1 grid h-4 w-4 place-items-center rounded-full bg-emerald-500 text-white">
                    <Check aria-hidden className="h-2.5 w-2.5" strokeWidth={3} />
                  </span>
                )}
                {now && <span aria-hidden className="absolute inset-0 animate-ping rounded-full bg-[#1e3a8a]/20 [animation-duration:1.8s]" />}
              </span>
              <span className={cn('mt-2 text-2xs font-medium leading-tight transition-colors duration-500', now ? 'text-ink-900' : 'text-ink-400')}>
                {step.label}
              </span>
            </div>
          );
        })}
      </div>

      <p key={active} className="mt-4 text-center text-sm font-semibold text-[#1e3a8a] motion-safe:animate-[fadeUp_.5s_ease-out_both]" aria-live="polite">
        <span className="numeric me-1.5 rounded bg-[#1e3a8a] px-1.5 py-0.5 text-2xs text-white">{active + 1}</span>
        {steps[active]?.label}
      </p>
    </div>
  );
}
