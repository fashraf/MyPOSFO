import { useHiddenMenu } from '@/services/menuConfigService';
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Zap } from 'lucide-react';
import { Dropdown } from '@/components/ui/Dropdown';
import { visibleNavigation, type NavItem } from '@/config/navigation';
import { ROUTES } from '@/routes/paths';
import { useSession } from '@/contexts/SessionContext';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { useZatcaStatus, zatcaNeedsAction } from '@/features/zatca/shared';

/** The pages people jump between all day, in this order. Only those the person may open are shown. */
const QUICK = ['pos', 'kitchen', 'collection', 'sales', 'restaurant', 'dashboard', 'catalog', 'inventory', 'discounts', 'customers', 'finance', 'zatca', 'zatcaLog', 'settings'];

export function QuickLinks({ className }: { className?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { permissions } = useSession();
  const hiddenMenu = useHiddenMenu();
  /* ZATCA not set up, or something needs a person: the ZATCA entry says so and the button carries a dot. */
  const zatca = zatcaNeedsAction(useZatcaStatus());

  const items = useMemo(() => {
    const allowed = new Map<string, NavItem>(
      visibleNavigation(permissions, hiddenMenu).flatMap((section) => section.items).map((item) => [item.id, item]),
    );
    return QUICK.flatMap((id) => {
      const item = allowed.get(id);
      if (!item) return [];
      const Icon = item.icon;
      const to = item.id === 'restaurant' ? ROUTES.restaurantSession : item.to;
      const flagged = zatca && (item.id === 'zatca' ? zatca === 'setup' : item.id === 'zatcaLog' ? zatca === 'attention' : false);
      return [{
        key: item.id,
        label: flagged ? (
          <span className="flex items-center gap-2" data-testid={`quick-${item.id}-flag`}>
            {t(item.labelKey as never)}
            <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-bold', zatca === 'attention' ? 'bg-danger-100 text-danger-700' : 'bg-warning-100 text-warning-800')}>
              {zatca === 'attention' ? t('zatca2.quick.attention') : t('zatca2.quick.setup')}
            </span>
          </span>
        ) : t(item.labelKey as never),
        icon: Icon ? <Icon /> : undefined,
        onSelect: () => navigate(to),
        ...(item.id === 'zatca' ? { separated: true } : {}),
      }];
    });
  }, [permissions, hiddenMenu, navigate, t, zatca]);

  if (items.length === 0) return null;

  return (
    <Dropdown
      align="end"
      className={className}
      panelClassName="max-h-[70vh] w-56 overflow-y-auto"
      trigger={
        <button
          type="button"
          data-testid="quick-links"
          aria-label={t('quickLinks.pages')}
          title={t('quickLinks.pages')}
          className="relative inline-flex h-9 w-9 items-center justify-center rounded-md border border-ink-200 bg-surface text-ink-600 shadow-xs transition-colors hover:border-ink-300 hover:text-ink-900 max-md:h-10 max-md:w-10 max-md:border-0 max-md:shadow-none"
        >
          {/* Icon only: the tooltip and the label for screen readers carry the name. */}
          <Zap aria-hidden className="h-4 w-4 shrink-0" />
          {zatca && (
            <span className={cn('absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface', zatca === 'attention' ? 'bg-danger-500' : 'bg-warning-500')}
              data-testid="quick-links-zatca-dot" aria-label={t(zatca === 'attention' ? 'zatca2.quick.attention' : 'zatca2.quick.setup')} />
          )}
        </button>
      }
      items={items}
    />
  );
}
