import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Clock, Lock, X } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { ROUTES } from '@/routes/paths';
import { useSubscription, type SubWarning } from '@/services/billingService';
import { onPlanBlock, type PlanBlock } from '@/services/planBlock';

const TONE: Record<Exclude<SubWarning, 'none'>, string> = {
  trial_ending: 'border-warning-200 bg-warning-50 text-warning-900',
  expiring: 'border-warning-200 bg-warning-50 text-warning-900',
  sales_cap_near: 'border-warning-200 bg-warning-50 text-warning-900',
  expired: 'border-danger-200 bg-danger-50 text-danger-900',
  sales_cap_reached: 'border-danger-200 bg-danger-50 text-danger-900',
  suspended: 'border-danger-200 bg-danger-50 text-danger-900',
};

/**
 * A clear line under the header when the subscription needs attention: trial ending, ending soon, ended (no new
 * shifts), Free sales nearly or fully used, suspended. Dismissible for the day except when it blocks selling.
 * Also shows the server's reason when it refuses something because of the plan (402).
 */
export function SubscriptionBanner() {
  const { t, language } = useTranslation();
  const s = useSubscription();
  const tk = (k: string, v?: Record<string, string | number>) => t(`subscription.${k}` as TranslationKey, v);
  const today = new Date().toISOString().slice(0, 10);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem('sub.banner.hidden') === today; } catch { return false; } });
  const [block, setBlock] = useState<PlanBlock | null>(null);
  useEffect(() => onPlanBlock(setBlock), []);

  const w = s?.warning ?? 'none';
  const blocking = w === 'expired' || w === 'sales_cap_reached' || w === 'suspended';
  const show = s && w !== 'none' && (blocking || !hidden);
  const date = s?.endsUtc ? new Date(s.endsUtc).toLocaleDateString(language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium' }) : '';
  const plan = s ? (language === 'ar' ? s.planNameAr : s.planNameEn) : '';

  return (
    <>
      {show && (
        <div role="status" data-testid="sub-banner" data-warning={w}
          className={cn('mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm sm:mx-5', TONE[w as Exclude<SubWarning, 'none'>])}>
          {blocking ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <Clock className="h-4 w-4 shrink-0" />}
          <span className="min-w-0 flex-1">
            {tk(`warn.${w === 'expired' && !(s!.graceUntilUtc && new Date(s!.graceUntilUtc) > new Date()) ? 'expired_done' : w}`, { days: Math.max(0, s!.daysLeft ?? 0), date, plan, used: s!.salesThisYear ?? 0, cap: s!.limits.salesPerYear ?? 0, hours: s!.graceHours })}
          </span>
          <Link to={ROUTES.subscription} className="rounded-md bg-white/70 px-2 py-1 font-semibold underline-offset-2 hover:underline" data-testid="sub-banner-cta">
            {tk(w === 'trial_ending' || w.startsWith('sales_cap') ? 'cta.choose' : 'cta.renew')}
          </Link>
          {!blocking && (
            <button type="button" aria-label={tk('hide')} className="rounded p-1 hover:bg-black/5"
              onClick={() => { setHidden(true); try { localStorage.setItem('sub.banner.hidden', today); } catch { /* private mode */ } }}>
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
      <Modal open={!!block} onClose={() => setBlock(null)} title={tk(`block.${block?.code === 'plan_required' || block?.code === 'plan_limit' ? 'upgrade' : 'title'}`)} size="sm"
        footer={<>
          <Button variant="outline" onClick={() => setBlock(null)}>{tk('later')}</Button>
          <Link to={ROUTES.subscription} onClick={() => setBlock(null)}><Button leadingIcon={<Lock />} data-testid="block-plans">{tk('seePlans')}</Button></Link>
        </>}>
        <p className="text-sm text-ink-700" data-testid="plan-block">{language === 'ar' ? block?.messageAr : block?.messageEn}</p>
      </Modal>
    </>
  );
}
