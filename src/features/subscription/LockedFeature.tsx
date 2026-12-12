import { Link } from 'react-router-dom';
import { Check, Lock } from 'lucide-react';
import { Button, Card, CardBody } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ROUTES } from '@/routes/paths';

/** Shown instead of a page whose feature is not in the plan. */
export function LockedFeature({ feature }: { feature: string }) {
  const { t } = useTranslation();
  const tk = (k: string) => t(`subscription.${k}` as TranslationKey);
  return (
    <div className="mx-auto max-w-lg py-10" data-testid="locked-feature" data-feature={feature}>
      <Card><CardBody className="space-y-4 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-brand-50 text-brand-700"><Lock className="h-6 w-6" /></span>
        <h1 className="text-lg font-semibold text-ink-900">{tk(`feature.${feature}`)}</h1>
        <p className="text-sm text-ink-600">{tk('lockedText')}</p>
        <p className="flex items-center justify-center gap-2 text-sm text-ink-700"><Check className="h-4 w-4 text-success-600" />{tk(feature === 'inventory_expenses' || feature === 'owner_summary' ? 'inBasic' : 'inManagement')}</p>
        <Link to={ROUTES.subscription}><Button className="w-full">{tk('seePlans')}</Button></Link>
      </CardBody></Card>
    </div>
  );
}
