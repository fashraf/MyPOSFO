import { useEffect, useMemo, useState } from 'react';
import { Lock, RotateCcw, Save } from 'lucide-react';
import { Button, Card, CardBody, Select, Switch } from '@/components/ui';
import { NAVIGATION } from '@/config/navigation';
import { BUSINESS_TYPES, defaultOn, MENU_TOGGLES, minimalOverrides, type MenuToggle } from '@/config/menuByType';
import { industryFor } from '@/features/help/industries';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { menuConfigService, useMenuConfig } from '@/services/menuConfigService';

const TOGGLES = new Set<string>(MENU_TOGGLES);

/**
 * Settings → Menu: what kind of business this is, and which menu entries it uses. The type sets sensible defaults
 * (a barber has no kitchen screen); every switch can still be changed. Saved for the whole business, so everyone's
 * menu follows it. Changing the type starts the switches again from that type's defaults.
 */
export function MenuTypePanel() {
  const { t } = useTranslation();
  const { can } = useSession();
  const toast = useToast();
  const config = useMenuConfig();
  const canEdit = can('settings.edit');

  const [type, setType] = useState<string>(config.businessType ?? '');
  const [wanted, setWanted] = useState<Record<MenuToggle, boolean>>(() => resolve(config.businessType, config.overrides));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setType(config.businessType ?? '');
    setWanted(resolve(config.businessType, config.overrides));
  }, [config]);

  const saved = resolve(config.businessType, config.overrides);
  const dirty = type !== (config.businessType ?? '') || MENU_TOGGLES.some((e) => wanted[e] !== saved[e]);
  const industry = industryFor(type);

  /* The toggleable entries, in the order and groups of the real menu. */
  const sections = useMemo(
    () => NAVIGATION.map((s) => ({ ...s, items: s.items.filter((i) => TOGGLES.has(i.id)) })).filter((s) => s.items.length > 0),
    [],
  );
  const always = NAVIGATION.flatMap((s) => s.items).filter((i) => !TOGGLES.has(i.id));

  function changeType(next: string) {
    setType(next);
    /* A new kind of business starts from its own recommended menu. */
    setWanted(resolve(next, {}));
  }

  async function save() {
    setSaving(true);
    try {
      await menuConfigService.save({ businessType: type || null, overrides: minimalOverrides(type, wanted) });
      toast.success(t('menuType.saved'));
    } catch (error) {
      toast.error(t('menuType.saveFailed'), error instanceof Error ? error.message : undefined);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="menu-type-panel">
      <Card>
        <CardBody className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-ink-900">{t('menuType.typeTitle')}</h2>
            <p className="text-sm text-ink-500">{t('menuType.typeHint')}</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Select
              className="sm:w-72"
              aria-label={t('menuType.typeTitle')}
              value={type}
              onChange={changeType}
              disabled={!canEdit}
              placeholder={t('menuType.choose')}
              options={BUSINESS_TYPES.map((b) => ({ value: b, label: t(`auth.businessTypes.${b}` as TranslationKey) }))}
            />
            {industry && (
              <span className="inline-flex items-center gap-2 text-sm text-ink-600">
                <span className={cn('grid h-7 w-7 place-items-center rounded-md', industry.tint)}><industry.icon aria-hidden className="h-4 w-4" /></span>
                {t(`help.industries.${industry.id}.name` as TranslationKey)} · {t(`help.industries.${industry.id}.short` as TranslationKey)}
              </span>
            )}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardBody className="space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-ink-900">{t('menuType.menuTitle')}</h2>
            <p className="text-sm text-ink-500">{t('menuType.menuHint')}</p>
          </div>

          {sections.map((section) => (
            <section key={section.id}>
              {section.labelKey && <h3 className="mb-1.5 text-2xs font-semibold uppercase tracking-wider text-ink-400">{t(section.labelKey)}</h3>}
              <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
                {section.items.map((item) => {
                  const entry = item.id as MenuToggle;
                  const recommended = defaultOn(type, entry);
                  const changed = wanted[entry] !== recommended;
                  const Icon = item.icon;
                  return (
                    <li key={item.id} className="flex items-center gap-3 px-3 py-2.5" data-testid={`menu-row-${item.id}`}>
                      <Icon aria-hidden className={cn('h-4 w-4 shrink-0', wanted[entry] ? 'text-ink-700' : 'text-ink-300')} />
                      <div className="min-w-0 flex-1">
                        <p className={cn('text-sm font-medium', wanted[entry] ? 'text-ink-900' : 'text-ink-400')}>{t(item.labelKey)}</p>
                        <p className="text-2xs text-ink-400">
                          {recommended ? t('menuType.recommended') : t('menuType.notNeeded')}
                          {changed && <span className="ms-1.5 rounded bg-amber-50 px-1 font-semibold text-amber-700">{t('menuType.changed')}</span>}
                        </p>
                      </div>
                      <Switch
                        checked={wanted[entry]}
                        onCheckedChange={(on) => setWanted((w) => ({ ...w, [entry]: on }))}
                        disabled={!canEdit}
                        aria-label={t(item.labelKey)}
                        data-testid={`menu-toggle-${item.id}`}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          <p className="flex items-start gap-2 rounded-lg bg-ink-50 p-3 text-xs text-ink-500">
            <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t('menuType.always', { list: always.map((i) => t(i.labelKey)).join(' · ') })}</span>
          </p>

          {canEdit ? (
            <div className="flex flex-wrap justify-end gap-2 border-t border-ink-100 pt-3">
              <Button variant="outline" size="sm" leadingIcon={<RotateCcw />} onClick={() => setWanted(resolve(type, {}))} data-testid="menu-reset">
                {t('menuType.reset')}
              </Button>
              <Button size="sm" leadingIcon={<Save />} disabled={!dirty} loading={saving} onClick={save} data-testid="menu-save">
                {t('common.saveChanges')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-ink-400">{t('menuType.readOnly')}</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function resolve(type: string | null | undefined, overrides: Partial<Record<MenuToggle, boolean>>): Record<MenuToggle, boolean> {
  return Object.fromEntries(MENU_TOGGLES.map((e) => [e, overrides[e] ?? defaultOn(type, e)])) as Record<MenuToggle, boolean>;
}
