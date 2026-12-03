import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Clock, CloudOff, Loader2, Server, ShieldAlert, Wrench, X } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui';
import { useSession } from '@/contexts/SessionContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { zatcaSetupService } from '@/services/zatcaSetupService';
import type { ZatcaDocStatus, ZatcaDocument, ZatcaSide, ZatcaStatusSummary } from '@/types/zatca';

/* ------------------------------------------------------------------ status shared by dashboard, quick links, pages */

let cached: ZatcaStatusSummary | null = null;
let loadedAt = 0;
let inflight: Promise<ZatcaStatusSummary | null> | null = null;
const listeners = new Set<(s: ZatcaStatusSummary | null) => void>();

async function fetchStatus(force = false): Promise<ZatcaStatusSummary | null> {
  if (!force && cached && Date.now() - loadedAt < 60_000) return cached;
  inflight ??= zatcaSetupService.status()
    .then((s) => { cached = s; loadedAt = Date.now(); listeners.forEach((l) => l(s)); return s; })
    .catch(() => cached)
    .finally(() => { inflight = null; });
  return inflight;
}

if (typeof window !== 'undefined') window.addEventListener('nazad:zatca-changed', () => { void fetchStatus(true); });

/** ZATCA's overall state for this business (null while loading, or when the person may not see ZATCA). */
export function useZatcaStatus(): ZatcaStatusSummary | null {
  const { can } = useSession();
  const allowed = can('zatca.view');
  const [status, setStatus] = useState<ZatcaStatusSummary | null>(allowed ? cached : null);
  useEffect(() => {
    if (!allowed) return;
    listeners.add(setStatus);
    void fetchStatus();
    const timer = window.setInterval(() => void fetchStatus(true), 120_000);
    return () => { listeners.delete(setStatus); window.clearInterval(timer); };
  }, [allowed]);
  return allowed ? status : null;
}

/** Something a person should do: set ZATCA up, or look at what went wrong. */
export function zatcaNeedsAction(s: ZatcaStatusSummary | null): 'setup' | 'attention' | null {
  if (!s || s.optedOut) return null;
  if (s.state === 'attention') return 'attention';
  if (s.state === 'not_started' || s.state === 'in_progress') return 'setup';
  return null;
}

/* ------------------------------------------------------------------ badges */

export const STATUS_TONE: Record<ZatcaDocStatus, BadgeTone> = {
  unsigned: 'danger', queued: 'info', sending: 'info', retrying: 'warning', reported: 'success', cleared: 'success',
  warning: 'warning', rejected: 'danger', blocked: 'danger',
};

export function DocStatusBadge({ status }: { status: ZatcaDocStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]} dot data-testid={`zatca-status-${status}`}>{t(`zatca2.status.${status}` as TranslationKey)}</Badge>;
}

const SIDE_ICON: Record<ZatcaSide, typeof Server> = { ours: Wrench, zatca: Server, network: CloudOff, setup: ShieldAlert };
const SIDE_TONE: Record<ZatcaSide, string> = {
  ours: 'bg-danger-50 text-danger-700 ring-danger-100',
  zatca: 'bg-warning-50 text-warning-700 ring-warning-100',
  network: 'bg-warning-50 text-warning-700 ring-warning-100',
  setup: 'bg-danger-50 text-danger-700 ring-danger-100',
};

/** Whose side a problem is on, in a word, with what happens next. */
export function SideBadge({ side, withHint = false }: { side: ZatcaSide; withHint?: boolean }) {
  const { t } = useTranslation();
  const Icon = SIDE_ICON[side];
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-semibold ring-1', SIDE_TONE[side])} data-testid={`zatca-side-${side}`}>
      <Icon className="h-3 w-3" aria-hidden />
      {t(`zatca2.side.${side}` as TranslationKey)}
      {withHint && <span className="font-normal opacity-80">· {t(`zatca2.sideHint.${side}` as TranslationKey)}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ setup step bar (per branch) */

export type StepState = 'done' | 'current' | 'failed' | 'todo';

export function StepBar({ steps }: { steps: { label: string; state: StepState }[] }) {
  return (
    <ol className="flex items-start" data-testid="zatca-stepbar">
      {steps.map((s, i) => (
        <li key={s.label} className="relative flex flex-1 flex-col items-center text-center" data-state={s.state}>
          {i > 0 && (
            <span className={cn('absolute top-3.5 h-0.5 w-full -translate-x-1/2 rtl:translate-x-1/2', s.state === 'todo' ? 'border-t-2 border-dashed border-ink-200' : 'bg-success-400')}
              style={{ insetInlineStart: 0 }} aria-hidden />
          )}
          <span className={cn('relative z-10 flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ring-4 ring-surface',
            s.state === 'done' && 'bg-success-500 text-white',
            s.state === 'current' && 'bg-brand-600 text-white',
            s.state === 'failed' && 'bg-danger-500 text-white',
            s.state === 'todo' && 'bg-ink-100 text-ink-500')}>
            {s.state === 'done' ? <Check className="h-4 w-4" /> : s.state === 'failed' ? <X className="h-4 w-4" /> : i + 1}
          </span>
          <span className={cn('mt-1.5 px-1 text-2xs font-medium leading-tight', s.state === 'todo' ? 'text-ink-400' : s.state === 'failed' ? 'text-danger-700' : 'text-ink-700')}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ document pipeline: where it is, where it stopped */

type PipeState = 'done' | 'active' | 'warn' | 'fail' | 'todo';

export function pipeline(d: Pick<ZatcaDocument, 'status'>): PipeState[] {
  switch (d.status) {
    case 'unsigned': return ['fail', 'todo', 'todo', 'todo'];
    case 'queued': return ['done', 'active', 'todo', 'todo'];
    case 'sending': return ['done', 'done', 'active', 'todo'];
    case 'retrying': return ['done', 'done', 'warn', 'todo'];
    case 'blocked': return ['done', 'done', 'fail', 'todo'];
    case 'rejected': return ['done', 'done', 'done', 'fail'];
    case 'warning': return ['done', 'done', 'done', 'warn'];
    default: return ['done', 'done', 'done', 'done'];
  }
}

const PIPE_KEYS = ['signed', 'queued', 'sent', 'answered'] as const;

export function Pipeline({ doc, labels = false }: { doc: Pick<ZatcaDocument, 'status'>; labels?: boolean }) {
  const { t } = useTranslation();
  const states = pipeline(doc);
  return (
    <div className={cn('flex items-center', labels ? 'gap-0' : 'gap-0.5')} data-testid="zatca-pipeline" aria-label={states.map((s, i) => `${t(`zatca2.pipe.${PIPE_KEYS[i]}` as TranslationKey)}: ${s}`).join(', ')}>
      {states.map((s, i) => (
        <div key={PIPE_KEYS[i]} className={cn('flex items-center', labels && 'flex-1 flex-col')}>
          <div className="flex w-full items-center">
            {i > 0 && <span className={cn('h-0.5', labels ? 'flex-1' : 'w-3', s === 'todo' ? 'bg-ink-200' : s === 'fail' ? 'bg-danger-300' : s === 'warn' ? 'bg-warning-300' : 'bg-success-400')} />}
            <span title={t(`zatca2.pipe.${PIPE_KEYS[i]}` as TranslationKey)} data-state={s}
              className={cn('flex shrink-0 items-center justify-center rounded-full', labels ? 'h-6 w-6' : 'h-4 w-4',
                s === 'done' && 'bg-success-500 text-white', s === 'active' && 'bg-brand-500 text-white', s === 'warn' && 'bg-warning-500 text-white',
                s === 'fail' && 'bg-danger-500 text-white', s === 'todo' && 'bg-ink-200 text-ink-400')}>
              {s === 'done' ? <Check className={labels ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5'} /> : s === 'active' ? <Loader2 className={cn('animate-spin', labels ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5')} />
                : s === 'warn' ? <Clock className={labels ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5'} /> : s === 'fail' ? <AlertTriangle className={labels ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5'} /> : null}
            </span>
            {labels && i < states.length - 1 && <span className={cn('h-0.5 flex-1', states[i + 1] === 'todo' ? 'bg-ink-200' : 'bg-success-400')} />}
          </div>
          {labels && <span className={cn('mt-1 text-2xs', s === 'fail' ? 'font-semibold text-danger-700' : s === 'warn' ? 'font-semibold text-warning-700' : 'text-ink-600')}>{t(`zatca2.pipe.${PIPE_KEYS[i]}` as TranslationKey)}</span>}
        </div>
      ))}
    </div>
  );
}

/** A block of XML or JSON with copy and download. */
export function CodeBlock({ text, name }: { text: string; name: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg border border-ink-200">
      <div className="flex items-center justify-between gap-2 border-b border-ink-200 bg-ink-50 px-3 py-1.5 text-2xs text-ink-600">
        <span className="font-mono" dir="ltr">{name}</span>
        <span className="flex gap-3">
          <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}>
            {copied ? t('zatca2.copied') : t('zatca2.copy')}
          </button>
          <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => {
            const url = URL.createObjectURL(new Blob([text], { type: name.endsWith('.xml') ? 'application/xml' : 'text/plain' }));
            const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
          }}>{t('zatca2.download')}</button>
        </span>
      </div>
      <pre className="max-h-80 overflow-auto bg-surface p-3 font-mono text-2xs leading-relaxed text-ink-800" dir="ltr">{text}</pre>
    </div>
  );
}

/** Pretty-print a JSON string when it is one. */
export function pretty(text: string | null | undefined): string {
  if (!text) return '';
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
