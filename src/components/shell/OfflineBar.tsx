import { useEffect, useState } from 'react';
import { AlertTriangle, CloudOff, RefreshCw, Trash2 } from 'lucide-react';
import { SERVER_CORE } from '@/config/env';
import { useTranslation } from '@/i18n';
import { Button, ConfirmModal } from '@/components/ui';
import { discardFailed, flushOutbox, onOutbox, outboxItems, outboxStatus, retryFailed } from '@/services/hybrid/outbox';
import { formatCurrency } from '@/lib/format';

/**
 * One line above every page when it matters: offline, orders waiting to be sent, orders the server refused, or the
 * app and server needing an update. Silent otherwise.
 */
export function OfflineBar() {
  const { t, language } = useTranslation();
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [s, setS] = useState(outboxStatus());
  const [showFailed, setShowFailed] = useState(false);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    const off = onOutbox(setS);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); off(); };
  }, []);

  if (!SERVER_CORE) return null;
  if (online && !s.waiting && !s.failed && !s.blocked) return null;

  const failed = outboxItems().filter((i) => i.status === 'failed');
  const tone = s.blocked || s.failed ? 'border-danger-200 bg-danger-50 text-danger-800' : 'border-warning-200 bg-warning-50 text-warning-800';

  return (
    <div role="status" className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2 text-sm sm:px-5 ${tone}`} data-testid="offline-bar">
      {s.blocked ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <CloudOff className="h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1">
        {s.blocked
          ? s.blocked
          : !online
            ? t('offline.offline', { count: s.waiting })
            : s.waiting
              ? t('offline.waiting', { count: s.waiting })
              : null}
        {s.failed > 0 && <span className="ms-1 font-medium">{t('offline.failed', { count: s.failed })}</span>}
      </span>
      {online && s.waiting > 0 && !s.blocked && (
        <Button size="sm" variant="outline" loading={s.syncing} leadingIcon={<RefreshCw />} onClick={() => void flushOutbox()}>{t('offline.syncNow')}</Button>
      )}
      {s.failed > 0 && <Button size="sm" variant="outline" onClick={() => setShowFailed(true)}>{t('offline.review')}</Button>}

      <ConfirmModal
        open={showFailed}
        title={t('offline.reviewTitle')}
        description={t('offline.reviewBody')}
        confirmLabel={t('offline.retry')}
        variant="warning"
        onCancel={() => setShowFailed(false)}
        onConfirm={() => { retryFailed(); setShowFailed(false); }}
      >
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
          {failed.map((i) => (
            <li key={i.key} className="flex items-start gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink-900">
                  {new Date(i.at).toLocaleString(language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })} · {formatCurrency(i.sale.totalH, { language })}
                </span>
                <span className="block text-xs text-danger-700">{i.error}</span>
              </span>
              <button type="button" aria-label={t('offline.discard')} title={t('offline.discard')} onClick={() => discardFailed(i.key)} className="rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-danger-700">
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      </ConfirmModal>
    </div>
  );
}
