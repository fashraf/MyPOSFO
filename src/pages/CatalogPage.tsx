import { useFoodService, useIngredientsOn } from '@/services/menuConfigService';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Box, FileUp, Package, Plus, Wrench } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ROUTES } from '@/routes/paths';
import {
  Button,
  ConfirmDialog,
  CurrencyDisplay,
  KpiCard,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  Tabs,
} from '@/components/ui';
import { ItemWizard } from '@/features/catalog/wizard/ItemWizard';
import { CatalogTable } from '@/features/catalog/CatalogTable';
import { CategoriesPanel } from '@/features/catalog/CategoriesPanel';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useToast } from '@/contexts/ToastContext';
import { useI18n, useTranslation } from '@/i18n';
import { formatNumber } from '@/lib/format';
import {
  catalogService,
  categoryService,
  printGroupService,
  staffService,
  vendorService,
  type CatalogSummary,
} from '@/services';
import { safeCall } from '@/services';
import { useSession } from '@/contexts/SessionContext';
import { ItemInUseError } from '@/services/catalogService';
import { DeactivationBlocked } from '@/services/api';
import { useDataVersion } from '@/services/dataVersion';
import type { PrintGroup } from '@/types/printing';
import type {
  CatalogItem,
  CatalogItemInput,
  CatalogItemKind,
  Category,
  StaffMember,
  Vendor,
} from '@/types/catalog';
import type { RecordStatus } from '@/types';
import type { StockLevel } from '@/types/catalog';

const PAGE_SIZE = 25;

type TabValue = 'all' | 'products' | 'services' | 'bundles' | 'categories';

export default function CatalogPage() {
  const { t } = useTranslation();
  const food = useFoodService();
  const ingredientsOn = useIngredientsOn();
  const { language } = useI18n();
  const toast = useToast();

  /* ---- reference data, loaded once ---- */
  const [categories, setCategories] = useState<Category[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [printGroups, setPrintGroups] = useState<PrintGroup[]>([]);

  /* ---- list state ---- */
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  /* Reloads when a save elsewhere changes what this page shows.
     Search, filters and paging are separate state, so the user keeps
     their place. */
  const dataVersion = useDataVersion('catalog');
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<CatalogSummary | null>(null);

  /* ---- query state ---- */
  const [tab, setTab] = useState<TabValue>('all');
  /* `?q=` lets the global search land here already filtered. */
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [categoryId, setCategoryId] = useState('all');
  const [status, setStatus] = useState<RecordStatus | 'all'>('all');
  const [stockLevel, setStockLevel] = useState<StockLevel | 'all'>('all');
  const [feature, setFeature] = useState<'all' | 'combo' | 'options' | 'recipe' | 'norecipe'>('all');
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search, 300);

  /* ---- editor state ---- */
  const form = useDisclosure();
  const [editing, setEditing] = useState<CatalogItem | null>(null);
  const [defaultKind, setDefaultKind] = useState<CatalogItemKind>('product');
  const [pendingToggle, setPendingToggle] = useState<CatalogItem | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CatalogItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { can } = useSession();
  const [toggling, setToggling] = useState(false);

  const kindFilter: CatalogItemKind | 'bundle' | 'all' =
    tab === 'products' ? 'product' : tab === 'services' ? 'service' : tab === 'bundles' ? 'bundle' : 'all';

  const isFiltered =
    debouncedSearch.trim() !== '' || categoryId !== 'all' || status !== 'all' || kindFilter !== 'all';

  const loadReference = useCallback(async () => {
    const [categoryResult, vendorResult, staffResult, usageResult, printGroupResult] =
      await Promise.all([
      safeCall(() => categoryService.list()),
      safeCall(() => vendorService.list()),
      safeCall(() => staffService.list()),
      safeCall(() => categoryService.usage()),
      safeCall(() => printGroupService.list()),
    ]);

    if (categoryResult.ok) setCategories(categoryResult.data);
    if (vendorResult.ok) setVendors(vendorResult.data);
    if (staffResult.ok) setStaff(staffResult.data);
    if (usageResult.ok) setUsage(usageResult.data);
    if (printGroupResult.ok) setPrintGroups(printGroupResult.data);
  }, []);

  const loadSummary = useCallback(async () => {
    const result = await safeCall(() => catalogService.summary());
    if (result.ok) setSummary(result.data);
  }, []);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);

    const result = await safeCall(() =>
      catalogService.list({
        page,
        pageSize: PAGE_SIZE,
        search: debouncedSearch,
        sortBy: language === 'ar' ? 'nameAr' : 'nameEn',
        filters: { kind: kindFilter, categoryId, status, stockLevel, feature },
      }),
    );

    if (result.ok) {
      setItems(result.data.items);
      setTotal(result.data.total);
    } else {
      setError(result.error.message);
      setItems([]);
      setTotal(0);
    }

    setLoading(false);
  }, [page, debouncedSearch, kindFilter, categoryId, status, stockLevel, feature, language]);

  useEffect(() => {
    void loadReference();
    void loadSummary();
  }, [loadReference, loadSummary, dataVersion]);

  useEffect(() => {
    if (tab === 'categories') return;
    void loadItems();
  }, [loadItems, tab, dataVersion]);

  /* Any filter change invalidates the current page number. */
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, kindFilter, categoryId, status, stockLevel, feature]);

  async function refreshAll() {
    await Promise.all([loadItems(), loadSummary(), loadReference()]);
  }

  function openCreate(kind: CatalogItemKind) {
    setEditing(null);
    setDefaultKind(kind);
    form.open();
  }

  function openEdit(item: CatalogItem) {
    setEditing(item);
    form.open();
  }

  /* ?edit=<id> opens that item's editor (the import's "Customise" links). */
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const editId = params.get('edit');
  useEffect(() => {
    if (!editId) return;
    void safeCall(() => catalogService.get(editId)).then((r) => {
      if (r.ok) openEdit(r.data);
      setParams((p) => { p.delete('edit'); return p; }, { replace: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  /**
   * Returns true on success so the form knows whether to close. Validation
   * errors are re-thrown so the form can map them onto its fields.
   */
  async function handleSubmit(input: CatalogItemInput): Promise<boolean> {
    try {
      if (editing) {
        await catalogService.update(editing.id, input);
        toast.success(t('catalog.toast.updated'));
      } else {
        await catalogService.create(input);
        toast.success(t('catalog.toast.created'));
      }
      await refreshAll();
      return true;
    } catch (caught) {
      const failure = caught as { fieldErrors?: Record<string, string[]>; message?: string };
      if (failure.fieldErrors) throw caught;
      toast.error(t('catalog.toast.saveFailed'), failure.message);
      return false;
    }
  }

  async function confirmToggle() {
    if (!pendingToggle) return;
    setToggling(true);

    const target = pendingToggle;
    const result = await safeCall(() =>
      target.status === 'active'
        ? catalogService.deactivate(target.id)
        : catalogService.activate(target.id),
    );

    if (result.ok) {
      toast.success(
        target.status === 'active' ? t('catalog.toast.deactivated') : t('catalog.toast.activated'),
      );
      await refreshAll();
    } else if (result.error.cause instanceof DeactivationBlocked) {
      /*
       * A refusal, not a failure.
       *
       * The server checked and said no, and its message names what is in the
       * way — a category holding live items, a customer who still owes money.
       * Showing "could not save" would discard the one sentence that tells the
       * person what to do next.
       */
      toast.warning(t('catalog.toast.cannotDeactivate'), result.error.message);
    } else {
      toast.error(t('catalog.toast.saveFailed'), result.error.message);
    }

    setToggling(false);
    setPendingToggle(null);
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await catalogService.remove(pendingDelete.id);
      toast.success(t('catalog.toast.deleted'));
      await refreshAll();
    } catch (error) {
      const use = error instanceof ItemInUseError ? error.use : null;
      toast.warning(t('catalog.toast.cannotDelete'), use ? t(`catalog.toast.inUse.${use}`) : (error as Error).message);
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }

  function handleToggleRequest(item: CatalogItem) {
    /* Activating is harmless, so it does not need a confirmation step. */
    if (item.status !== 'active') {
      setPendingToggle(item);
      void (async () => {
        const result = await safeCall(() => catalogService.activate(item.id));
        if (result.ok) {
          toast.success(t('catalog.toast.activated'));
          await refreshAll();
        }
        setPendingToggle(null);
      })();
      return;
    }
    setPendingToggle(item);
  }

  const categoryOptions = useMemo(
    () => [
      { value: 'all', label: t('catalog.filters.allCategories') },
      { value: 'none', label: t('catalog.filters.uncategorized') },
      ...categories.map((category) => ({
        value: category.id,
        label: language === 'ar' ? category.nameAr : category.nameEn,
      })),
    ],
    [categories, language, t],
  );

  const lowStockTotal = (summary?.lowStock ?? 0) + (summary?.outOfStock ?? 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('catalog.title')}
        description={t('catalog.description')}
        actions={
          <>
            {/* Photos of a printed menu or an Excel file → checked, matched, then saved (catalog/import). */}
            <Button variant="outline" leadingIcon={<FileUp />} onClick={() => navigate(ROUTES.catalogImport)} data-testid="catalog-import">
              {t('catalogImport.button')}
            </Button>
            <Button variant="outline" leadingIcon={<Wrench />} onClick={() => openCreate('service')}>
              {t('catalog.addService')}
            </Button>
            <Button leadingIcon={<Plus />} onClick={() => openCreate('product')}>
              {t('catalog.addProduct')}
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KpiCard
          label={t('catalog.summary.totalItems')}
          value={<span className="numeric">{formatNumber(summary?.total ?? 0, { language })}</span>}
          icon={<Package />}
        />
        <KpiCard
          label={t('catalog.summary.products')}
          value={<span className="numeric">{formatNumber(summary?.products ?? 0, { language })}</span>}
          icon={<Box />}
        />
        <KpiCard
          label={t('catalog.summary.services')}
          value={<span className="numeric">{formatNumber(summary?.services ?? 0, { language })}</span>}
          icon={<Wrench />}
        />
        <KpiCard
          label={t('catalog.summary.inventoryValue')}
          value={<CurrencyDisplay amount={summary?.inventoryValueH ?? 0} />}
          icon={<AlertTriangle />}
          changeLabel={
            lowStockTotal > 0
              ? t('catalog.summary.lowStockCount', {
                  count: formatNumber(lowStockTotal, { language }),
                })
              : undefined
          }
        />
      </div>

      <Tabs
        value={tab}
        onChange={(value) => setTab(value as TabValue)}
        aria-label={t('catalog.title')}
        items={[
          { value: 'all', label: t('catalog.tabs.all'), count: summary?.total },
          { value: 'products', label: t('catalog.tabs.products'), count: summary?.products },
          { value: 'services', label: t('catalog.tabs.services'), count: summary?.services },
          { value: 'bundles', label: t('catalog.tabs.bundles'), count: summary?.bundles },
          { value: 'categories', label: t('catalog.tabs.categories'), count: categories.length },
        ]}
      />

      {tab === 'categories' ? (
        <div className="space-y-4">
          <CategoriesPanel
            categories={categories}
            usage={usage}
            onCreate={async (input) => {
              const result = await safeCall(() => categoryService.create(input));
              if (result.ok) {
                toast.success(t('catalog.toast.categoryCreated'));
                await loadReference();
                return true;
              }
              toast.error(t('catalog.toast.saveFailed'), result.error.message);
              return false;
            }}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <SearchInput
              className="sm:max-w-xs"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
            />

            <div className="flex flex-1 flex-wrap items-center gap-3">
              <Select
                selectSize="md"
                className="sm:max-w-[12rem]"
                value={categoryId}
                onChange={(value) => setCategoryId(value)}
                options={categoryOptions}
              />

              <Select
                selectSize="md"
                className="sm:max-w-[11rem]"
                value={stockLevel}
                onChange={(value) => setStockLevel(value as StockLevel | 'all')}
                options={[
                  { value: 'all', label: t('catalog.filters.allStock') },
                  { value: 'in_stock', label: t('catalog.filters.inStock') },
                  { value: 'low_stock', label: t('catalog.filters.lowStock') },
                  { value: 'out_of_stock', label: t('catalog.filters.outOfStock') },
                  { value: 'not_tracked', label: t('catalog.filters.notTracked') },
                ]}
              />

              <Select
                selectSize="md"
                className="sm:max-w-[12rem]"
                value={feature}
                onChange={(value) => setFeature(value as typeof feature)}
                options={[
                  { value: 'all', label: t('catalog.filters.allTypes') },
                  { value: 'combo', label: food ? t('catalog.filters.combos') : t('bundle.filter') },
                  { value: 'options', label: t('catalog.filters.withOptions') },
                  /* Recipes exist only where ingredients are in use (salon sweep, R2-01). */
                  ...(ingredientsOn
                    ? [
                        { value: 'recipe', label: t('catalog.filters.withRecipe') },
                        { value: 'norecipe', label: t('catalog.filters.noRecipe') },
                      ]
                    : []),
                ]}
              />

              <Select
                selectSize="md"
                className="sm:max-w-[11rem]"
                value={status}
                onChange={(value) => setStatus(value as RecordStatus | 'all')}
                options={[
                  { value: 'all', label: t('catalog.filters.allStatuses') },
                  { value: 'active', label: t('common.active') },
                  { value: 'inactive', label: t('common.inactive') },
                ]}
              />
            </div>
          </div>

          <CatalogTable
            items={items}
            categories={categories}
            loading={loading}
            error={error}
            filtered={isFiltered}
            onRetry={() => void loadItems()}
            onEdit={openEdit}
            onToggleStatus={handleToggleRequest}
            onDelete={can('products.delete') ? setPendingDelete : undefined}
            onCreate={() => openCreate('product')}
          />

          {total > PAGE_SIZE && (
            <div className="overflow-hidden rounded-lg border border-ink-200 bg-surface">
              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={total}
                onPageChange={setPage}
                className="border-t-0"
              />
            </div>
          )}
        </div>
      )}

      <ItemWizard
        open={form.isOpen}
        onClose={form.close}
        item={editing}
        defaultKind={defaultKind}
        categories={categories}
        printGroups={printGroups}
        vendors={vendors}
        staff={staff}
        onSubmit={handleSubmit}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        loading={deleting}
        title={t('catalog.confirm.deleteTitle')}
        description={t('catalog.confirm.deleteDescription')}
        confirmLabel={t('catalog.actions.delete')}
      />

      <ConfirmDialog
        open={Boolean(pendingToggle) && pendingToggle?.status === 'active'}
        onClose={() => setPendingToggle(null)}
        onConfirm={confirmToggle}
        loading={toggling}
        title={t('catalog.confirm.deactivateTitle')}
        description={t('catalog.confirm.deactivateDescription')}
        confirmLabel={t('catalog.actions.deactivate')}
      />
    </div>
  );
}
