import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface PageHeaderProps {
  /** Small uppercase label above the title. Use for section context. */
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Primary and secondary actions for the page. */
  actions?: ReactNode;
  /** "Back to …": shown on the same line as the title (never on a line of its own). */
  back?: { label: ReactNode; onClick: () => void };
  className?: string;
}

export function PageHeader({ eyebrow, title, description, actions, back, className }: PageHeaderProps) {
  return (
    <header className={cn('flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between', className)}>
      <div className="flex min-w-0 items-center gap-3">
        {back && (
          <button
            type="button"
            onClick={back.onClick}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-ink-200 bg-surface px-2.5 text-sm font-semibold text-ink-700 transition-colors hover:bg-ink-50 hover:text-ink-900"
            data-testid="page-back"
          >
            <ArrowLeft aria-hidden className="flip-rtl h-4 w-4" />
            <span className="hidden max-w-[10rem] truncate sm:inline">{back.label}</span>
          </button>
        )}
        <div className="min-w-0 space-y-0.5">
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h1 className="truncate text-2xl font-semibold tracking-tight text-ink-900">{title}</h1>
          {description && <p className="max-w-2xl truncate text-sm text-ink-500 sm:whitespace-normal">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
