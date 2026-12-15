import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Share2, Trash2 } from 'lucide-react';
import { Button, Card, Input, PageHeader } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { activityLog, type ActivityEntry } from '@/lib/appActivity';
import { downloadInApp, isNativeApp } from '@/lib/nativeApp';
import { cn } from '@/lib/cn';

/** The device's activity log (src/lib/appActivity.ts): newest first, problems in red, shareable with support. */
export default function ActivityPage() {
  const { t, language } = useTranslation();
  const tk = (k: string, v?: Record<string, string | number>) => t(`activityLog.${k}` as TranslationKey, v);
  const entries = useSyncExternalStore(activityLog.subscribe, activityLog.all);
  const [filter, setFilter] = useState<'all' | 'problems'>('all');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (copied) { const x = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(x); } }, [copied]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => (filter === 'all' || !e.ok) && (!q || `${e.title} ${e.detail ?? ''} ${e.kind}`.toLowerCase().includes(q)));
  }, [entries, filter, query]);
  const share = async () => {
    const text = activityLog.text();
    if (isNativeApp()) { await downloadInApp(`activity-${new Date().toISOString().slice(0, 10)}.txt`, 'text/plain', text).catch(() => undefined); return; }
    await navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => undefined);
  };
  const time = (iso: string) => new Date(iso).toLocaleString(language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'short', timeStyle: 'medium' });

  return (
    <div className="space-y-3" data-testid="activity-page">
      <PageHeader title={tk('title')} description={tk('description')} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-ink-200 bg-white p-0.5">
          {(['all', 'problems'] as const).map((f) => (
            <button key={f} type="button" onClick={() => setFilter(f)} data-filter={f}
              className={cn('rounded-md px-3 py-1.5 text-sm', filter === f ? 'bg-brand-600 font-semibold text-white' : 'text-ink-700')}>{tk(f)}</button>
          ))}
        </div>
        <Input inputSize="sm" className="min-w-0 flex-1" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tk('search')} />
        <Button size="sm" variant="outline" leadingIcon={<Share2 />} onClick={() => void share()} data-testid="activity-share">{copied ? tk('copied') : tk('share')}</Button>
        <Button size="sm" variant="ghost" leadingIcon={<Trash2 />} onClick={() => { if (window.confirm(tk('clearConfirm'))) activityLog.clear(); }}>{tk('clear')}</Button>
      </div>
      <Card className="divide-y divide-ink-100">
        {shown.length === 0 ? <p className="p-4 text-sm text-ink-500">{tk('empty')}</p> : shown.map((e) => <Row key={e.id} e={e} kind={tk(`kind.${e.kind}`)} time={time(e.at)} ms={e.ms != null ? tk('ms', { ms: e.ms }) : null} />)}
      </Card>
    </div>
  );
}

function Row({ e, kind, time, ms }: { e: ActivityEntry; kind: string; time: string; ms: string | null }) {
  const { t } = useTranslation();
  const title = e.title.startsWith('activityLog.') ? t(e.title as TranslationKey) : e.title;
  return (
    <div className="flex gap-3 p-3 text-sm" data-testid="activity-row" data-kind={e.kind} data-ok={e.ok}>
      {e.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success-600" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-600" />}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className={cn('font-medium', e.ok ? 'text-ink-900' : 'text-danger-700')}>{title}</span>
          <span className="rounded bg-ink-100 px-1.5 text-[11px] text-ink-600">{kind}</span>
          {ms && <span className="numeric text-[11px] text-ink-500">{ms}</span>}
        </p>
        {e.detail && <p className="mt-0.5 break-words text-xs text-ink-600">{e.detail}</p>}
      </div>
      <span className="numeric shrink-0 text-[11px] text-ink-500">{time}</span>
    </div>
  );
}
