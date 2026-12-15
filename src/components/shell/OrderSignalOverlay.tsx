import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { orderSignal, type OrderSignal } from '@/lib/appActivity';
import { appFeedback } from '@/lib/nativeApp';
import { cn } from '@/lib/cn';

/**
 * In the app: a big green tick when an order is placed, a red cross when it is refused, with a vibration and sound
 * from the phone. The tick goes by itself after 1.6 s; the cross stays until tapped, so the reason is read.
 */
export function OrderSignalOverlay() {
  const [signal, setSignal] = useState<(OrderSignal & { key: number }) | null>(null);
  useEffect(() => orderSignal.subscribe((s) => {
    setSignal({ ...s, key: Date.now() });
    void appFeedback(s.ok ? 'success' : 'error');
  }), []);
  useEffect(() => {
    if (!signal?.ok) return;
    const t = setTimeout(() => setSignal(null), 1600);
    return () => clearTimeout(t);
  }, [signal]);
  if (!signal) return null;
  return (
    <div key={signal.key} role="alert" aria-live="assertive" onClick={() => setSignal(null)} data-testid="order-signal" data-ok={signal.ok}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-6 animate-in fade-in">
      <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-2xl bg-surface p-6 text-center shadow-xl">
        <span className={cn('grid h-20 w-20 place-items-center rounded-full text-white', signal.ok ? 'bg-success-600' : 'bg-danger-600')}>
          {signal.ok ? <Check className="h-12 w-12" strokeWidth={3} /> : <X className="h-12 w-12" strokeWidth={3} />}
        </span>
        <p className="text-lg font-semibold text-ink-900">{signal.title}</p>
        {signal.detail && <p className="text-sm text-ink-600">{signal.detail}</p>}
      </div>
    </div>
  );
}
