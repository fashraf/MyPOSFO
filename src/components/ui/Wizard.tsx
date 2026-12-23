import { useMemo, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from './Button';
import { useTranslation } from '@/i18n';

export interface WizardStep {
  id: string;
  title: string;
  /** One line under the title explaining what this step is for. */
  description?: string;
  content: ReactNode;
  /**
   * Return null when the step is complete, or a message explaining what is
   * missing. The message is shown next to a disabled Next button, so nobody has
   * to guess why they cannot continue.
   */
  validate?: () => string | null;
  /** A count shown on the step tab, e.g. how many options were added. */
  badge?: number;
}

export interface WizardProps {
  steps: WizardStep[];
  currentIndex: number;
  onStepChange: (index: number) => void;
  onComplete: () => void;
  onCancel?: () => void;
  submitting?: boolean;
  /** Label for the final button. Defaults to "Create". */
  completeLabel?: string;
  /** What pressing the final button does, said next to it. */
  completeHint?: string;
  className?: string;
  /**
   * Called when Next is pressed on a step that is not complete. When given, Next stays pressable so the step can
   * show every missing field in place (instead of a greyed-out button).
   */
  onBlocked?: (index: number) => void;
}

/**
 * A linear wizard.
 *
 * The rules that make it feel easy rather than restrictive: you can always go
 * back; you can jump to any step you have already completed; and when you
 * cannot move forward, the reason is stated rather than left to be deduced from
 * a greyed-out button.
 */
export function Wizard({
  steps,
  currentIndex,
  onStepChange,
  onComplete,
  onCancel,
  submitting = false,
  completeLabel,
  completeHint,
  className,
  onBlocked,
}: WizardProps) {
  const { t } = useTranslation();

  const current = steps[currentIndex];
  const isLast = currentIndex === steps.length - 1;
  const blocker = useMemo(() => current?.validate?.() ?? null, [current]);

  function goNext() {
    if (blocker) {
      onBlocked?.(currentIndex);
      return;
    }
    if (isLast) {
      onComplete();
      return;
    }
    onStepChange(currentIndex + 1);
  }

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      {/* Step rail */}
      <ol className="flex shrink-0 items-center gap-1 pb-3">
        {steps.map((step, index) => {
          const done = index < currentIndex;
          const active = index === currentIndex;
          const reachable = index <= currentIndex;

          return (
            <li key={step.id} className="flex min-w-0 flex-1 items-center gap-1">
              <button
                type="button"
                disabled={!reachable || submitting}
                onClick={() => reachable && onStepChange(index)}
                aria-current={active ? 'step' : undefined}
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-start transition-colors',
                  reachable && !active && 'hover:bg-ink-100',
                  !reachable && 'cursor-default',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-2xs font-semibold transition-colors',
                    done && 'bg-success-500 text-white',
                    active && 'bg-info-50 text-info-700 ring-2 ring-info-200',
                    !done && !active && 'bg-ink-100 text-ink-400',
                  )}
                >
                  {done ? <Check className="h-3 w-3" /> : <span className="numeric">{index + 1}</span>}
                </span>

                <span
                  className={cn(
                    'hidden truncate text-sm font-medium sm:block',
                    active ? 'text-ink-900' : done ? 'text-ink-600' : 'text-ink-400',
                  )}
                >
                  {step.title}
                </span>
                {step.badge ? (
                  <span className="numeric hidden shrink-0 rounded-full bg-info-50 px-1.5 text-2xs font-semibold text-info-700 sm:inline">{step.badge}</span>
                ) : null}
              </button>

              {index < steps.length - 1 && (
                <span
                  aria-hidden
                  className={cn(
                    'h-px flex-1 shrink-0 sm:w-4 sm:flex-none',
                    done ? 'bg-success-300' : 'bg-ink-200',
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>

      {/* Step body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {current?.description && (
          <p className="pb-3 text-xs text-ink-500">{current.description}</p>
        )}
        {current?.content}
      </div>

      {/* Controls */}
      <div className="shrink-0 space-y-2 border-t border-ink-200 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            {currentIndex > 0 ? (
              <Button
                variant="ghost"
                onClick={() => onStepChange(currentIndex - 1)}
                disabled={submitting}
                leadingIcon={<ArrowLeft className="flip-rtl" />}
              >
                {t('common.back')}
              </Button>
            ) : (
              onCancel && (
                <Button variant="ghost" onClick={onCancel} disabled={submitting}>
                  {t('common.cancel')}
                </Button>
              )
            )}
          </div>

          <div className="flex min-w-0 items-center gap-3">
            {/* Always say what the button will do — or why it cannot yet. */}
            <p role="status" className={cn('min-w-0 text-end text-sm', blocker ? 'text-warning-800' : 'text-ink-500')}>
              {blocker ? (
                <>
                  <span className="font-semibold">{t('wizard.cannotContinue')}</span> {blocker}
                </>
              ) : isLast ? (
                completeHint ?? t('wizard.saveHint')
              ) : (
                <>
                  <span className="text-ink-400">{t('wizard.stepOf', { current: currentIndex + 1, total: steps.length })} · </span>
                  {t('wizard.nextIs')} <span className="font-medium text-ink-800">{steps[currentIndex + 1]?.title}</span>
                </>
              )}
            </p>

            <Button
              onClick={goNext}
              disabled={Boolean(blocker) && !onBlocked}
              data-tip={blocker ?? undefined}
              loading={submitting}
              trailingIcon={isLast ? undefined : <ArrowRight className="flip-rtl" />}
              leadingIcon={isLast ? <Check /> : undefined}
            >
              {isLast ? (completeLabel ?? t('common.create')) : t('common.next')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A labelled value row, for the review step at the end of a wizard. */
export function ReviewRow({
  label,
  value,
  muted = false,
}: {
  label: ReactNode;
  value: ReactNode;
  muted?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-sm text-ink-500">{label}</dt>
      <dd className={cn('text-end text-base', muted ? 'text-ink-400' : 'font-medium text-ink-900')}>
        {value}
      </dd>
    </div>
  );
}
