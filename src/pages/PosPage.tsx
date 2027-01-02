import { useFoodService, useWorkOrders } from '@/services/menuConfigService';
import { approvalService } from '@/services/approvalService';
import { kitchenItemsFor, kitchenRouteFor } from '@/features/pos/kitchenRouting';
import { useCheckoutRules } from '@/services/menuConfigService';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { logActivity, orderSignal } from '@/lib/appActivity';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, PencilLine, ScanLine, ShoppingBag, Vault, X } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { ModifierSheet } from '@/features/pos/ModifierSheet';
import { ComboSheet } from '@/features/pos/ComboSheet';
import { mealsFor } from '@/lib/combo';
import { ConfirmModal } from '@/components/ui';
import { formatCurrency } from '@/lib/format';
import { cn } from '@/lib/cn';
import { uuidV4 } from '@/lib/zatca';
import { CartPanel } from '@/features/pos/CartPanel';
import { CheckoutModal, type CheckoutResult } from '@/features/pos/CheckoutModal';
import { OrderComplete } from '@/features/pos/OrderComplete';
import { CategoryScroller } from '@/features/pos/CategoryScroller';
import { ProductGrid } from '@/features/pos/ProductGrid';
import { usePosCart } from '@/features/pos/usePosCart';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useToast } from '@/contexts/ToastContext';
import { useI18n, useTranslation } from '@/i18n';
import { ROUTES } from '@/routes/paths';
import {
  catalogService,
  categoryService,
  customerService,
  discountService,
  kitchenService,
  printGroupService,
  printService,
  printerService,
  settingsService,
  userService,
  safeCall,
  salesService,
} from '@/services';
import { isCombo, isProduct } from '@/types/catalog';
import type { CatalogItem, Category } from '@/types/catalog';
import type { Customer, Sale, SaleLineComponent, SaleLineModifier, SalePayment } from '@/types/sales';
import { buildPrintDocuments, groupsInOrder } from '@/types/printing';
import type { PrintGroup } from '@/types/printing';
import type { BranchSettings, KitchenRoute } from '@/types/settings';
import type { SaleOrderType } from '@/types/sales';
import type { PrintOutcome } from '@/types/printers';
import type { ReceiptSelection } from '@/features/printing/ReceiptChoice';
import type { User } from '@/types/permissions';
import { NO_APPROVAL, resolveAutomatic } from '@/types/discounts';
import type { DiscountApproval, DiscountableLine } from '@/types/discounts';
import type { ResolvedDiscount } from '@/services';
import { hybridSpace } from '@/services/hybrid/clientSpace';
import { useSession } from '@/contexts/SessionContext';
import { RestaurantClosedBanner } from '@/features/restaurant/RestaurantClosedBanner';
import { useBranchSession } from '@/features/restaurant/shared';

/** Match against name, SKU, and barcode — whatever the cashier types or scans. */
function itemMatches(item: CatalogItem, term: string): boolean {
  const needle = term.trim().toLocaleLowerCase();
  if (!needle) return true;

  const fields = [item.nameAr, item.nameEn];
  if (isProduct(item)) fields.push(item.sku, item.barcode);

  return fields.some((field) => field?.toLocaleLowerCase().includes(needle));
}

/** Kitchen ticket lines for a basket: plain items as they are, meals exploded into components. */
/** Was the POS opened from Sales → Edit order (then the saved draft is not loaded over it)? */
function editingFromSales(): boolean {
  try { return Boolean((window.history.state?.usr as { editSaleId?: string } | undefined)?.editSaleId); } catch { return false; }
}

/** The discount an order was sold with, as a choice in the discount list while editing it. */
function originalDiscount(sale: Sale): ResolvedDiscount {
  const now = new Date().toISOString();
  return {
    discount: {
      id: `original:${sale.id}`, nameAr: `الخصم الأصلي (فاتورة ${sale.invoiceNumber})`, nameEn: `Original discount (invoice ${sale.invoiceNumber})`,
      description: '', type: 'fixed', value: sale.discountH, maxAmountH: 0, minOrderH: 0, applicability: 'all', appliesToIds: [], branchIds: [],
      allowedRoleIds: [], requiresApprovalAboveH: 0, isAutomatic: false, createdAt: now, updatedAt: now,
    } as unknown as ResolvedDiscount['discount'],
    eligibility: { eligible: true, amountH: sale.discountH, capped: false, requiresApproval: false } as unknown as ResolvedDiscount['eligibility'],
  };
}

export default function PosPage() {
  const { t } = useTranslation();
  const { language } = useI18n();
  const toast = useToast();
  const food = useFoodService();
  /* OPS-P0-05: no kitchen but a Collection screen (a laundry): the order is work to be done, tracked on Collection as
     "In progress" until someone marks it ready, then handed over. Before, nothing was created, so there was no Ready step. */
  const workOrders = useWorkOrders();
  const navigate = useNavigate();

  const { role, activeBranch, user, can } = useSession();
  /* No open business session, no orders. The service refuses too; this just
     says so up front instead of at the payment screen. */
  const restaurant = useBranchSession();
  const restaurantClosed = !restaurant.loading && !restaurant.open;
  /* An accountant may open the till to look; only roles that sell may take payment. */
  const canSell = can('pos.create_sale');
  const sellerName = user ? (language === 'ar' ? user.nameAr : user.nameEn) : '—';
  /* Narrow screens show one pane at a time, switched by the bottom bar. */
  const [mobilePane, setMobilePane] = useState<'items' | 'cart'>('items');
  const [modifierItem, setModifierItem] = useState<CatalogItem | null>(null);
  const [comboItem, setComboItem] = useState<CatalogItem | null>(null);
  /* Editing an earlier order: what it was, and what was already paid on it. */
  const location = useLocation();
  const [editing, setEditing] = useState<Sale | null>(null);
  const [refundConfirm, setRefundConfirm] = useState(false);
  const paidBeforeH = editing ? editing.payments.reduce((sum, p) => sum + p.amountH, 0) : 0;
  /* One key per checkout attempt; a double-tapped Pay commits once. */
  const idempotencyKey = useRef<string>(uuidV4());
  /* The unpaid cart is kept per business, branch and person; an order being edited is not (it is reopened from Sales). */
  const draftKey = user && activeBranch ? `pos.draft.${hybridSpace()}.${activeBranch.id}.${user.id}` : undefined;
  /* NQA-01: stock is checked on every path that grows a line (tile, +, typed quantity, option sheets). An order being
     edited already took its own units from stock, so they count as available again. */
  const itemsRef = useRef<CatalogItem[]>([]);
  const editingRef = useRef<Sale | null>(null);
  const negativeRef = useRef(false);
  const cart = usePosCart({
    draftKey: editingFromSales() ? undefined : draftKey,
    stock: {
      limitOf: (itemId) => {
        if (negativeRef.current) return null;
        const item = itemsRef.current.find((i) => i.id === itemId);
        if (!item || !isProduct(item) || !item.trackInventory) return null;
        const own = editingRef.current?.lines.filter((l) => l.itemId === itemId).reduce((sum, l) => sum + l.quantity, 0) ?? 0;
        return Math.max(0, item.stockQuantity + own);
      },
      onLimit: () => toast.warning(t('pos.toast.maxStock')),
    },
  });
  const payment = useDisclosure();
  const scanRef = useRef<HTMLInputElement>(null);

  const [items, setItems] = useState<CatalogItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [completedChangeH, setCompletedChangeH] = useState(0);
  const [sentToKitchen, setSentToKitchen] = useState(false);
  const [routedTo, setRoutedTo] = useState<KitchenRoute>('kitchen');
  const [printOutcome, setPrintOutcome] = useState<PrintOutcome | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printSelection, setPrintSelection] = useState<ReceiptSelection | null>(null);
  const [orderType, setOrderType] = useState<SaleOrderType>('takeaway');
  const [printGroups, setPrintGroups] = useState<PrintGroup[]>([]);
  const [savedSettings, setSettings] = useState<BranchSettings | null>(null);
  itemsRef.current = items;
  editingRef.current = editing;
  negativeRef.current = savedSettings?.allowNegativeStock === true;
  /* The business type decides what the checkout asks for (Ayn → Menu by business type → Checkout): which order
     types exist (a barber has none), whether a customer is needed (laundry) and who did the work (barber). The
     owner's own choices still narrow it: an order type they switched off stays off. */
  const rules = useCheckoutRules();
  const settings = useMemo<BranchSettings | null>(() => {
    if (!savedSettings) return null;
    const own = savedSettings.enabledOrderTypes ?? [];
    const narrowed = rules.orderTypes.filter((type) => own.includes(type));
    const enabledOrderTypes = narrowed.length ? narrowed : [...rules.orderTypes];
    const defaultOrderType = enabledOrderTypes.includes(savedSettings.defaultOrderType as never) ? savedSettings.defaultOrderType
      : enabledOrderTypes.includes(rules.defaultOrderType) ? rules.defaultOrderType : (enabledOrderTypes[0] ?? 'takeaway');
    return {
      ...savedSettings,
      enabledOrderTypes,
      defaultOrderType,
      /* Ayn's off or required is firm; optional leaves it to the owner. */
      servedBy: rules.servedBy === 'optional' ? savedSettings.servedBy : rules.servedBy,
    };
  }, [savedSettings, rules]);
  useEffect(() => {
    if (settings) setOrderType(settings.defaultOrderType ?? 'takeaway');
  }, [settings?.defaultOrderType, settings?.enabledOrderTypes.join(',')]);
  const [staff, setStaff] = useState<User[]>([]);
  const [completedLines, setCompletedLines] = useState<typeof cart.lines>([]);
  const [completedDiscountId, setCompletedDiscountId] = useState<string | null>(null);
  const [discounts, setDiscounts] = useState<ResolvedDiscount[]>([]);
  const [approval, setApproval] = useState<DiscountApproval>(NO_APPROVAL);
  const [discountCapped, setDiscountCapped] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);

    const [itemResult, categoryResult, customerResult, printGroupResult, staffResult] =
      await Promise.all([
      safeCall(() => catalogService.posItems()),
      safeCall(() => categoryService.list()),
      safeCall(() => customerService.list()),
      safeCall(() => printGroupService.list()),
      safeCall(() => userService.list()),
    ]);

    if (itemResult.ok) setItems(itemResult.data);
    if (categoryResult.ok) setCategories(categoryResult.data);
    if (customerResult.ok) setCustomers(customerResult.data);
    if (printGroupResult.ok) setPrintGroups(printGroupResult.data);
    /* P-01: active people of this branch only (an inactive or other-branch person is never offered as "Served by"). */
    if (staffResult.ok) setStaff(staffResult.data.filter((user) => user.status === 'active' && (!activeBranch || user.branchIds.length === 0 || user.branchIds.includes(activeBranch.id))));

    if (activeBranch) {
      const settingsResult = await safeCall(() => settingsService.get(activeBranch.id));
      if (settingsResult.ok) {
        setSettings(settingsResult.data);
      }
    }

    setLoading(false);
  }, [activeBranch]);

  useEffect(() => {
    void load();
  }, [load]);

  /* Ready before the first sale: business details, QR size and the app's printer info are fetched now, so the first
     receipt prints as fast as the rest. Also finds out whether this till has a drawer to show the button for. */
  const [canDrawer, setCanDrawer] = useState(false);
  useEffect(() => {
    printerService.warm();
    const branchId = activeBranch?.id ?? null;
    /* In the app, a USB printer plugged into this till is set up by itself (receipts + cash drawer). */
    void printerService.autoSetupUsb(branchId)
      .then((added) => { if (added) toast.success(t('pos.usbReady', { name: added.usbName ?? added.name })); })
      .catch(() => undefined)
      .finally(() => void printerService.canOpenDrawer(branchId).then(setCanDrawer));
  }, [activeBranch]);

  /* Keep focus in the scan field: a hardware scanner is a keyboard, and it types
     wherever the caret happens to be. */
  /* Only with a mouse/keyboard (a desktop till with a scanner). On a phone or tablet, focusing the field opened the
     keyboard over the products every time POS opened: search is focused only when the cashier taps it. */
  useEffect(() => {
    if (payment.isOpen) return;
    if (typeof window !== 'undefined' && !window.matchMedia('(pointer: fine)').matches) return;
    scanRef.current?.focus();
  }, [payment.isOpen, items.length]);

  /* The basket, reduced to what a discount rule needs to reason about. */
  const discountableLines: DiscountableLine[] = useMemo(
    () =>
      cart.lines.map((line) => {
        const item = items.find((candidate) => candidate.id === line.itemId);
        return {
          itemId: line.itemId,
          categoryId: item?.categoryId ?? null,
          kind: line.kind,
          grossH: line.unitPriceH * line.quantity - line.discountH,
        };
      }),
    [cart.lines, items],
  );

  const basketGrossH = cart.totals.grossH;

  /* Re-resolve on every basket change: eligibility depends on what is in it, so
     a discount can become available part-way through a sale. */
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const result = await safeCall<ResolvedDiscount[]>(() =>
        discountService.resolveForCart({
          lines: discountableLines,
          basketTotalH: basketGrossH,
          roleId: role?.id ?? null,
          branchId: activeBranch?.id ?? null,
        }),
      );
      if (cancelled || !result.ok) return;
      /* Editing an order that had a discount: offer that same discount, at the amount it was sold with. */
      const original = editing && editing.discountH > 0 ? originalDiscount(editing) : null;
      setDiscounts(original ? [original, ...result.data] : result.data);
      if (cart.discountId?.startsWith('original:')) return;

      /* Automatic discounts apply themselves. The cashier is told which one
         and why, but is never asked to remember it exists. */
      const auto = resolveAutomatic(result.data);
      if (auto && cart.discountId !== auto.discount.id) {
        const manualChosen =
          cart.discountId !== null &&
          result.data.find((entry) => entry.discount.id === cart.discountId)?.discount
            .isAutomatic === false;

        /* A manual choice outranks an automatic one — the cashier made a
           deliberate decision and should not have it overwritten. */
        if (!manualChosen) {
          cart.setDiscount(auto.eligibility.amountH, auto.discount.id);
          setDiscountCapped(auto.eligibility.capped);
          setApproval(
            auto.eligibility.requiresApproval ? { ...NO_APPROVAL, state: 'pending' } : NO_APPROVAL,
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [discountableLines, basketGrossH, role?.id, activeBranch?.id, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Keep the applied amount honest as the basket changes.
   *
   * If the selected discount stops qualifying — an item was removed and the
   * basket dropped below the minimum — it is cleared rather than silently
   * left applied at a stale amount. Any approval is voided at the same time,
   * because it was granted for a different number.
   */
  useEffect(() => {
    if (!cart.discountId || cart.discountId.startsWith('original:')) return;

    const entry = discounts.find((candidate) => candidate.discount.id === cart.discountId);

    if (!entry || !entry.eligibility.eligible) {
      cart.setDiscount(0, null);
      setApproval(NO_APPROVAL);
      setDiscountCapped(false);
      return;
    }

    if (entry.eligibility.amountH !== cart.discountH) {
      cart.setDiscount(entry.eligibility.amountH, cart.discountId);
      setDiscountCapped(entry.eligibility.capped);
      /* The approved figure no longer matches, so approval must be sought again. */
      if (approval.state === 'approved') setApproval({ ...NO_APPROVAL, state: 'pending' });
    }
  }, [discounts, cart.discountId, cart.discountH, cart, approval.state]);

  /* Only categories that actually hold sellable items get a pill — an empty
     filter is a dead end the cashier has to back out of. */
  const categoryOptions = useMemo(() => {
    const used = new Set(items.map((item) => item.categoryId).filter(Boolean));

    return [
      { value: '', label: t('pos.allItems') },
      { value: 'products', label: t('pos.productsOnly') },
      { value: 'services', label: t('pos.servicesOnly') },
      ...(items.some((item) => isCombo(item)) ? [{ value: 'bundles', label: t('pos.bundlesOnly') }] : []),
      ...categories
        .filter((category) => used.has(category.id))
        .map((category) => ({
          value: category.id,
          label: language === 'ar' ? category.nameAr : category.nameEn,
        })),
    ];
  }, [items, categories, language, t]);

  /* Grid follows the category order set in the back office (Meals first in a
     burger shop), then name — so tiles stay where the cashier's hand expects. */
  const visibleItems = useMemo(() => {
    const rank = new Map(categories.map((category, index) => [category.id, category.sortOrder ?? index]));
    const order = (id: string | null) => (id ? rank.get(id) ?? 999 : 1000);
    return items.filter((item) => {
      if (!itemMatches(item, search)) return false;
      if (filter === '') return true;
      /* K-05: Products and Services show their own kind; bundles (service-only or mixed) have their own scope. */
      if (filter === 'products') return item.kind === 'product' && !isCombo(item);
      if (filter === 'services') return item.kind === 'service' && !isCombo(item);
      if (filter === 'bundles') return isCombo(item);
      return item.categoryId === filter;
    }).sort((a, b) => order(a.categoryId) - order(b.categoryId));
  }, [items, search, filter, categories]);

  const selectedCustomer = useMemo(
    () => customers.find((candidate) => candidate.id === cart.customerId) ?? null,
    [customers, cart.customerId],
  );

  function addItem(item: CatalogItem) {
    if (restaurantClosed) {
      toast.warning(t('rs.closedBanner'));
      return;
    }
    /* Refuse to oversell a tracked product rather than letting the cart go
       negative and failing at commit time. */
    if (isProduct(item) && item.trackInventory && !negativeRef.current) {
      const own = editing?.lines.filter((l) => l.itemId === item.id).reduce((sum, l) => sum + l.quantity, 0) ?? 0;
      if (cart.quantityOf(item.id) >= item.stockQuantity + own) {
        toast.warning(t('pos.toast.maxStock'));
        return;
      }
    }
    /* A meal opens the meal builder. */
    if (isCombo(item)) {
      setComboItem(item);
      return;
    }
    /* Size, milk, extras — or the chance to make it a meal: ask once, in a sheet. */
    if ((item.modifierGroups && item.modifierGroups.length > 0) || mealsFor(item, items).length > 0) {
      setModifierItem(item);
      return;
    }
    cart.add(item);
  }

  function addWithModifiers(item: CatalogItem, modifiers: SaleLineModifier[], quantity: number) {
    cart.add(item, modifiers, { quantity });
  }

  function addCombo(combo: CatalogItem, components: SaleLineComponent[], quantity: number) {
    cart.add(combo, [], { components, quantity });
  }

  /* Opened from Sales → "Edit order": load the order into the cart. */
  useEffect(() => {
    const editId = (location.state as { editSaleId?: string } | null)?.editSaleId;
    if (!editId) return;
    void (async () => {
      const result = await safeCall(() => salesService.get(editId));
      if (!result.ok) return;
      if (await kitchenService.hasStarted(result.data.invoiceNumber)) {
        toast.warning(t('posEdit.kitchenStarted'));
        return;
      }
      cart.load(result.data.lines, result.data.customerId, {
        discountH: result.data.discountH, discountId: result.data.discountH > 0 ? `original:${result.data.id}` : null,
      });
      setEditing(result.data);
      setMobilePane('cart');
    })();
    /* Consume the request so a reload does not re-open it. */
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  function cancelEditing() {
    setEditing(null);
    cart.clear();
    setMobilePane('items');
  }

  /**
   * A scanner ends its transmission with Enter. An exact barcode match adds the
   * item straight away and clears the field, so scanning ten items is ten scans
   * and nothing else.
   */
  function handleScanSubmit(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();

    const term = search.trim();
    if (!term) return;

    /* NQA-22: a code shared by two items is ambiguous — nothing is added; the matches stay on screen to pick from. */
    const exact = items.filter(
      (item) => isProduct(item) && (item.barcode === term || item.sku === term),
    );
    if (exact.length > 1) {
      toast.warning(t('pos.toast.ambiguousCode', { code: term, count: exact.length }));
      return;
    }
    const target = exact[0] ?? (visibleItems.length === 1 ? visibleItems[0] : null);

    if (target) {
      addItem(target);
      setSearch('');
    }
  }

  /**
   * Commit the sale.
   *
   * Everything that has to happen together — the sale, the stock movement, the
   * kitchen ticket, the discount usage, and any balance settlement — is
   * sequenced here so no caller can perform half of it.
   */
  async function handleCheckout(result: CheckoutResult): Promise<boolean> {
    const payments: SalePayment[] = [];
    if (result.cardH > 0) payments.push({ method: 'card', amountH: result.cardH });
    if (result.cashH > 0) payments.push({ method: 'cash', amountH: result.cashH });
    if (result.creditH > 0) payments.push({ method: 'credit', amountH: result.creditH });

    const common = {
      /* HR-P0-04: each service line carries who performed it (its own pick, else the order's "Served by"). */
      lines: cart.lines.map((line) => {
        const who = result.lineProviders?.[line.id];
        return who ? { ...line, servedByUserId: who.userId, servedByName: who.name } : line;
      }),
      customerId: cart.customerId,
      servedByUserId: result.servedByUserId ?? Object.values(result.lineProviders ?? {})[0]?.userId ?? null,
      servedByName: result.servedByName ?? Object.values(result.lineProviders ?? {})[0]?.name ?? null,
      delivery: result.delivery ?? null,
      discountH: cart.discountH,
      discountId: cart.discountId,
      discountApprovalToken: approval.state === 'approved' ? approval.token ?? null : null,
      tenderedH: result.tenderedH,
      cashierName: sellerName,
      branchId: activeBranch?.id ?? null,
      idempotencyKey: idempotencyKey.current,
      orderType,
      /* R4: the same routing rule as the kitchen ticket (a salon has no kitchen: the invoice says none). */
      kitchenRoute: (workOrders ? 'collection' : kitchenRouteFor(food, settings?.kitchenRouting, orderType)) as 'kitchen' | 'collection' | 'none',
      /* A VAT-registered customer: the invoice becomes a standard tax invoice (ZATCA clears it). */
      ...(selectedCustomer?.vatNumber
        ? {
            buyer: {
              name: selectedCustomer.nameAr || selectedCustomer.nameEn, vatNumber: selectedCustomer.vatNumber, crNumber: selectedCustomer.crNumber,
              street: selectedCustomer.street, buildingNumber: selectedCustomer.buildingNumber, district: selectedCustomer.district,
              city: selectedCustomer.city, postalCode: selectedCustomer.postalCode,
            },
          }
        : {}),
    };
    const dueNowH = Math.max(0, cart.totals.totalH - paidBeforeH);

    const saveStarted = performance.now();
    const saleResult = await safeCall(() =>
      editing
        ? salesService.replaceOrder(editing.id, { ...common, topUp: payments }, sellerName)
        : salesService.commit({
            ...common,
            payments: payments.length > 0 ? payments : [{ method: 'cash', amountH: dueNowH }],
          }),
    );

    if (!saleResult.ok) {
      toast.error(t('pos.toast.failed'), saleResult.error.message);
      logActivity('order', t('activityLog.orderFail'), { ok: false, detail: saleResult.error.message });
      orderSignal.emit({ ok: false, title: t('activityLog.orderFail'), detail: saleResult.error.message });
      return false;
    }

    const sale = saleResult.data;
    const saveMs = performance.now() - saveStarted;

    /* The bill and the drawer first: the moment the sale is saved, before anything else. Neither blocks the till. */
    if (result.cashH > 0 && settings?.autoOpenDrawer !== false) void openDrawer(sale.invoiceNumber, null, true);
    const choice = result.print ?? { kind: 'receipt' as const, printerId: null };
    setPrintSelection(choice);
    setPrintOutcome(null);
    if (choice.kind !== 'none') void runPrint(sale, choice, saveMs);
    {
      const detail = t('activityLog.orderOkDetail', { no: sale.invoiceNumber, total: `${(sale.totalH / 100).toFixed(2)} SAR` });
      logActivity('order', t('activityLog.orderOk'), { detail: `${detail}${editing ? ' (edited)' : ''}` });
      orderSignal.emit({ ok: true, title: t('activityLog.orderOk'), detail });
    }

    if (cart.discountId && !cart.discountId.startsWith('original:')) await discountService.recordUsage(cart.discountId);

    /* Settling an existing balance is a separate collection, not part of the
       sale — it must land on the customer statement as its own line. */
    if (result.settleH > 0 && cart.customerId) {
      await safeCall(() =>
        customerService.recordPayment({
          customerId: cart.customerId!,
          amountH: result.settleH,
          method: result.cardH > 0 ? 'card' : 'cash',
          note: `Settled with ${sale.invoiceNumber}`,
          receivedBy: sellerName,
          cashTo: 'drawer',
          branchId: activeBranch?.id ?? null,
        }),
      );
    }

    /* What the kitchen sees. A meal is broken into what is cooked and what is
       handed over, each with its changes, and labelled with the meal so the
       bagging station knows they travel together. */
    const prepItems = workOrders
      ? cart.lines.filter((line) => line.kind !== 'product' || items.find((i) => i.id === line.itemId)?.requiresPreparation === true).map((line) => ({
          productId: line.itemId, nameAr: line.nameAr, nameEn: line.nameEn, quantity: line.quantity, note: '',
          baseAr: line.nameAr, baseEn: line.nameEn, mods: [] as { ar: string; en: string }[],
        }))
      : kitchenItemsFor(cart.lines, items, language);
    /* Settings & Tax → Orders & kitchen decides where each order type goes:
       the kitchen screen, straight to collection as ready, or nowhere. */
    /* R2-02: a business without a kitchen (salon, retail…) never routes to one, whatever an old setting or item says. */
    const route: KitchenRoute = workOrders ? 'collection' : kitchenRouteFor(food, settings?.kitchenRouting, orderType);

    if (prepItems.length > 0 && route !== 'none') {
      /* Not awaited: the cashier sees the done screen at once; the ticket reaches the kitchen in the background. */
      void kitchenService.createFromSale({
        orderNumber: sale.invoiceNumber,
        customerName: selectedCustomer ? selectedCustomer.nameEn : null,
        totalH: sale.totalH,
        items: prepItems,
        orderType,
        ticketNo: sale.orderNo,
        ...(editing ? { replacesOrder: editing.invoiceNumber, replacesTicketNo: editing.orderNo } : {}),
        startAs: route === 'collection' && !workOrders ? 'ready' : 'open',
      }).catch((error: unknown) => toast.error(t('pos.toast.failed'), error instanceof Error ? error.message : String(error)));
    }
    const prepLines = route === 'none' ? [] : prepItems;
    setRoutedTo(route);

    /* The customer's receipt already went out above (what the cashier chose at checkout). */
    if (route === 'kitchen' && prepItems.length > 0 && settings?.autoPrintGroupTickets) {
      void printerService.defaultFor('kitchen', sale.branchId).then((p) => {
        if (p && p.connection !== 'preview') void printerService.printSale({ sale, kind: 'kitchen', printerId: p.id, branchName: branchLabel, customer: selectedCustomer, language: language === 'ar' ? 'ar' : 'en' });
      });
    }

    setCompletedLines(cart.lines);
    setCompletedDiscountId(cart.discountId);
    setCompletedSale(sale);
    setCompletedChangeH(result.changeH + (sale.refundH ?? 0));
    setEditing(null);
    setSentToKitchen(prepLines.length > 0);
    payment.close();
    /* WEB-03: the basket is paid, so it is emptied now (and its saved draft with it). Leaving through "View order"
       used to keep the paid lines, and coming back restored them as if unpaid. */
    cart.clear();
    idempotencyKey.current = uuidV4();
    toast.success(t('pos.toast.completed', { invoice: sale.invoiceNumber }));

    await load();
    return true;
  }

  function selectDiscount(discountId: string | null) {
    if (!discountId) {
      cart.setDiscount(0, null);
      setApproval(NO_APPROVAL);
      setDiscountCapped(false);
      return;
    }

    const entry = discounts.find((candidate) => candidate.discount.id === discountId);
    if (!entry || !entry.eligibility.eligible) return;

    cart.setDiscount(entry.eligibility.amountH, discountId);
    setDiscountCapped(entry.eligibility.capped);
    setApproval(
      entry.eligibility.requiresApproval
        ? { ...NO_APPROVAL, state: 'pending' }
        : NO_APPROVAL,
    );
  }

  /**
   * DIS-01: a manager approves on this till with their own passkey (or password). The server checks them (holds
   * "Approve discounts", works here, is not the cashier) and returns a token the sale must carry; the sale is refused
   * without it. (This replaced a simulated approval that said yes after a second, for anyone.)
   */
  async function requestApproval(reason: string, identifier: string, secret: string): Promise<boolean> {
    const pick = discounts.find((entry) => entry.discount.id === cart.discountId);
    if (!pick || !cart.discountId) return false;
    setApproval({ state: 'pending', approverName: null, reason, requestedAt: new Date().toISOString(), decidedAt: null });
    try {
      const ok = await approvalService.approveDiscount({
        identifier, secret, discountId: cart.discountId, amountH: cart.discountH, branchId: activeBranch?.id ?? null, reason,
      });
      setApproval({ state: 'approved', approverName: ok.approverName, reason, requestedAt: new Date().toISOString(), decidedAt: new Date().toISOString(), token: ok.token, amountH: cart.discountH });
      toast.success(t('posDiscount.approval.approvedBy', { name: ok.approverName }));
      return true;
    } catch (error) {
      setApproval({ ...NO_APPROVAL, state: 'pending', reason });
      toast.error((error as Error).message || t('posDiscount.approval.rejected'));
      return false;
    }
  }

  /** Item id -> print group, so the split can be computed without the catalog. */
  const itemGroupIds = useMemo(
    () =>
      Object.fromEntries(items.map((item) => [item.id, item.printGroupId ?? null])) as Record<
        string,
        string | null
      >,
    [items],
  );

  const orderGroups = useMemo(
    () => groupsInOrder(completedLines, printGroups, itemGroupIds),
    [completedLines, printGroups, itemGroupIds],
  );

  const branchLabel = activeBranch ? (language === 'ar' ? activeBranch.nameAr : activeBranch.nameEn) : '';

  async function runPrint(sale: Sale, choice: ReceiptSelection, saveMs?: number) {
    if (choice.kind === 'none') return;
    setPrinting(true);
    const outcome = await printerService.printSale({
      sale, kind: choice.kind, printerId: choice.printerId, branchName: branchLabel,
      customer: customers.find((c) => c.id === sale.customerId) ?? null, language: language === 'ar' ? 'ar' : 'en', saveMs,
    });
    setPrinting(false);
    setPrintOutcome(outcome);
    setPrintSelection(choice);
  }

  /** Open the cash drawer: on a cash sale, or by hand ("no sale", with a reason). A failure is said at once. */
  async function openDrawer(invoiceNo: string | null, reason: string | null, auto = false) {
    const res = await printerService.openDrawer({ branchId: activeBranch?.id ?? null, invoiceNo, reason });
    if (!res.ok && !(auto && res.errorCode === 'NO_DRAWER')) toast.error(t('pos.drawer.failed'), res.error ?? '');
    else if (res.ok && !auto) toast.success(t('pos.drawer.opened'));
    setCanDrawer(res.ok || res.errorCode !== 'NO_DRAWER');
  }

  async function printDocument(documentId: string) {
    const documents = buildPrintDocuments(completedLines, printGroups, itemGroupIds);
    const target = documents.find((document) => document.id === documentId);
    if (!target) return;
    await printService.print(target.id);
  }

  async function printEverything() {
    const documents = buildPrintDocuments(completedLines, printGroups, itemGroupIds);
    /* Sequential: each document is a separate physical print job, and firing
       them together would interleave on a single-roll printer. */
    for (const document of documents) {
      await printService.print(document.id);
    }
  }

  function startNewSale() {
    idempotencyKey.current = uuidV4();
    setEditing(null);
    setMobilePane('items');
    cart.clear();
    setApproval(NO_APPROVAL);
    setDiscountCapped(false);
    setCompletedSale(null);
    setCompletedChangeH(0);
    setCompletedLines([]);
    setCompletedDiscountId(null);
    setSentToKitchen(false);
    payment.close();
    setSearch('');
  }

  /* Fills the main region exactly (the shell gives it a definite height). No
     page scrolling — only the product grid and the cart scroll, internally.
     The 30 rem minimum is for tablets up only: on a phone the bars above (offline banner) leave less than that, and a
     fixed minimum pushed the View cart / Charge bar under the bottom navigation (OFF-04). */
  return (
    <div className="flex h-full flex-col gap-2 md:min-h-[30rem]" data-testid="pos-root">
      {restaurantClosed && <RestaurantClosedBanner onOpened={restaurant.reload} />}
      {!canSell && (
        <div className="flex shrink-0 items-center gap-2 rounded-md border border-ink-200 bg-surface px-3 py-2 text-sm text-ink-600">
          <Eye aria-hidden className="h-4 w-4 text-ink-400" />
          <span className="font-medium text-ink-900">{t('demo.readOnlyTill')}</span>
          <span className="hidden sm:inline">· {t('demo.readOnlyTillBody')}</span>
        </div>
      )}
      {/* Scan bar and today's running totals */}
      {/* Search and categories share one row: search takes 5 of 12 columns,
          the rail takes the rest and scrolls. Stacking them cost a whole row
          of product grid for no benefit. */}
      {/* Phone cart pane: search and categories belong to the items pane, and
          on a 740px screen the cart needs every pixel of that row. */}
      <header className={cn('grid shrink-0 grid-cols-12 items-center gap-2', mobilePane === 'cart' && 'max-md:hidden')}>
        <div className="col-span-12 flex gap-2 sm:col-span-5">
          {canDrawer && (
            <Button variant="outline" className="shrink-0" onClick={() => void openDrawer(null, 'no_sale')} aria-label={t('pos.drawer.open')} title={t('pos.drawer.open')} data-testid="pos-open-drawer">
              <Vault className="h-4 w-4" aria-hidden />
            </Button>
          )}
          <Input
            className="min-w-0 flex-1"
            ref={scanRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={handleScanSubmit}
            placeholder={t('pos.scanPlaceholder')}
            aria-label={t('pos.scanPlaceholder')}
            leadingAddon={<ScanLine aria-hidden />}
            autoComplete="off"
          />
        </div>

        <div className="col-span-12 min-w-0 sm:col-span-7" data-kb-hide>
          <CategoryScroller options={categoryOptions} value={filter} onChange={setFilter} />
        </div>
      </header>

      {/* Grid + cart. The cart is a fixed rail on desktop and stacks below on
          narrow screens, where the whole page scrolls instead. */}
      <div className="grid min-h-0 flex-1 gap-2 md:grid-cols-[minmax(0,1fr)_17.5rem] lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_23rem]">
        <div
          aria-disabled={restaurantClosed || undefined}
          className={cn('min-h-0 md:flex md:flex-col', mobilePane === 'cart' ? 'hidden' : 'flex flex-col', restaurantClosed && 'pointer-events-none select-none opacity-50')}
        >
        <ProductGrid
          items={visibleItems}
          loading={loading}
          searching={search.trim() !== ''}
          quantityOf={cart.quantityOf}
          onSelect={addItem}
          onOpenCatalog={() => navigate(ROUTES.catalog)}
          catalog={items}
        />
        </div>

        <div className={cn('min-h-0 flex-col md:flex md:h-full', mobilePane === 'items' ? 'hidden' : 'flex h-full')}>
          <button
            type="button"
            onClick={() => setMobilePane('items')}
            className="mb-2 flex h-11 shrink-0 items-center gap-2 self-start rounded-md pe-3 ps-1 text-md font-medium text-ink-700 active:bg-ink-100 md:hidden"
          >
            <ArrowLeft aria-hidden className="flip-rtl h-5 w-5" />
            {t('posModifiers.backToItems')}
          </button>
          {editing && (
            <div className="mb-2 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
              <PencilLine aria-hidden className="h-4 w-4 shrink-0 text-amber-700" />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-ink-900">
                  {t('posEdit.banner', { invoice: editing.invoiceNumber })}
                </span>
                <span className="block text-xs text-ink-600">
                  {t('posEdit.paid', { amount: formatCurrency(paidBeforeH, { language }) })}
                  {' · '}
                  {cart.totals.totalH >= paidBeforeH
                    ? t('posEdit.collect', { amount: formatCurrency(cart.totals.totalH - paidBeforeH, { language }) })
                    : t('posEdit.giveBack', { amount: formatCurrency(paidBeforeH - cart.totals.totalH, { language }) })}
                </span>
              </span>
              <button type="button" onClick={cancelEditing} aria-label={t('posEdit.stop')}
                className="grid h-9 w-9 place-items-center rounded-md text-ink-500 hover:bg-amber-100 hover:text-ink-900">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1">
          <CartPanel
            cart={cart}
            onCheckout={() => {
              /* Nothing more to collect on an edit: confirm the give-back instead of a payment screen. */
              if (editing && cart.totals.totalH <= paidBeforeH) setRefundConfirm(true);
              else payment.open();
            }}
            discounts={discounts}
            selectedDiscountId={cart.discountId}
            onSelectDiscount={selectDiscount}
            discountApproval={approval}
            onRequestApproval={requestApproval}
            discountCapped={discountCapped}
            checkoutBlocked={approval.state === 'pending' || !canSell || restaurantClosed}
            paidBeforeH={editing ? paidBeforeH : undefined}
          />
          </div>
        </div>
      </div>

      {/* Phone / handheld: a thumb-height bar that flips to the cart. */}
      {mobilePane === 'items' && !cart.isEmpty && (
        <div className="flex shrink-0 gap-2 md:hidden" data-testid="phone-cart-bar" data-kb-hide>
          <button
            type="button"
            onClick={() => setMobilePane('cart')}
            className="flex h-14 min-w-0 flex-1 items-center gap-3 rounded-xl border border-ink-200 bg-surface px-4 text-ink-900 shadow-sm transition-transform active:scale-[0.99]"
          >
            <span className="relative">
              <ShoppingBag aria-hidden className="h-5 w-5" />
              <span className="numeric absolute -end-2 -top-2 grid h-4 min-w-4 place-items-center rounded-full bg-ink-900 px-1 text-[10px] font-bold text-white">
                {cart.totals.itemCount}
              </span>
            </span>
            <span className="truncate text-md font-semibold">{t('posModifiers.viewCart')}</span>
          </button>
          {/* Straight to payment: on a busy counter, the cart review is optional. */}
          <button
            type="button"
            disabled={restaurantClosed || !canSell || approval.state === 'pending'}
            onClick={() => {
              if (editing && cart.totals.totalH <= paidBeforeH) setRefundConfirm(true);
              else payment.open();
            }}
            data-testid="phone-charge"
            className="flex h-14 shrink-0 flex-col items-center justify-center rounded-xl bg-brand-600 px-5 text-brand-fg shadow-md transition-transform active:scale-[0.99] disabled:opacity-50"
          >
            <span className="text-xs font-medium opacity-80">{t('pos.cart.charge')}</span>
            <span className="numeric text-md font-bold">{formatCurrency(cart.totals.totalH, { language })}</span>
          </button>
        </div>
      )}

      <ModifierSheet
        item={modifierItem}
        onClose={() => setModifierItem(null)}
        onAdd={addWithModifiers}
        meals={modifierItem ? mealsFor(modifierItem, items) : []}
        catalog={items}
        onChooseMeal={(meal) => {
          setModifierItem(null);
          setComboItem(meal);
        }}
      />

      <CheckoutModal
        open={payment.isOpen}
        onClose={payment.close}
        lines={cart.lines}
        totals={cart.totals}
        customers={customers}
        customerId={cart.customerId}
        onCustomerChange={cart.setCustomer}
        customerRule={rules.customer}
        onCustomerCreated={(created) => { setCustomers((list) => [created, ...list]); cart.setCustomer(created.id); }}
        settings={settings}
        orderType={orderType}
        onOrderTypeChange={setOrderType}
        staff={staff}
        appliedDiscount={
          discounts.find((entry) => entry.discount.id === completedDiscountId)?.discount ?? null
        }
        onConfirm={handleCheckout}
        alreadyPaidH={paidBeforeH}
        alreadyPaidLabel={editing ? t('posEdit.paidOn', { invoice: editing.invoiceNumber }) : undefined}
      />

      <ConfirmModal
        open={refundConfirm}
        title={t('posEdit.confirmTitle')}
        description={
          paidBeforeH - cart.totals.totalH > 0
            ? t('posEdit.confirmRefund', { amount: formatCurrency(paidBeforeH - cart.totals.totalH, { language }) })
            : t('posEdit.confirmEven')
        }
        confirmLabel={t('posEdit.confirmSave')}
        variant="primary"
        onConfirm={async () => {
          setRefundConfirm(false);
          await handleCheckout({
            mode: 'cash', servedByUserId: null, cashH: 0, cardH: 0, creditH: 0, tenderedH: null, changeH: 0, settleH: 0,
          } as CheckoutResult);
        }}
        onCancel={() => setRefundConfirm(false)}
      />

      <ComboSheet combo={comboItem} catalog={items} onClose={() => setComboItem(null)} onAdd={addCombo} />

      <OrderComplete
        open={Boolean(completedSale)}
        sale={completedSale}
        discount={
          discounts.find((entry) => entry.discount.id === cart.discountId)?.discount ?? null
        }
        changeH={completedChangeH}
        sentToKitchen={sentToKitchen}
        routedTo={routedTo}
        printGroups={orderGroups}
        onPrint={(id) => void printDocument(id)}
        onPrintAll={() => void printEverything()}
        onView={() => navigate(ROUTES.sales)}
        onNewSale={startNewSale}
        onClose={startNewSale}
        refundH={completedSale?.refundH ?? 0}
        printOutcome={printOutcome}
        printing={printing}
        printSelection={printSelection}
        onReprint={(sel) => completedSale && void runPrint(completedSale, sel)}
        billLater={Boolean(completedSale?.orderType && settings?.receiptTiming?.[completedSale.orderType] === 'on_completion' && routedTo !== 'none')}
      />
    </div>
  );
}
