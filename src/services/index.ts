export {
  API_BASE_URL,
  HttpError,
  createResourceService,
  http,
  safeCall,
  type RequestOptions,
} from './http';

export {
  catalogService,
  categoryService,
  staffService,
  type CatalogListQuery,
  type CatalogSummary,
} from './catalogService';

export {
  customerService,
  returnsService,
  salesService,
  type CommitSaleInput,
  type CustomerInput,
  type RecordPaymentInput,
  type ReturnInput,
} from './salesService';

export { branchService, roleService, userService } from './userService';

export {
  inventoryService,
  purchaseService,
  vendorService,
  type ReceiveStockInput,
  type RecordMovementInput,
  type VendorInput,
} from './inventoryService';
export { discountService, type ResolvedDiscount } from './discountService';
export { kitchenService } from './kitchenService';
export { ingredientService } from './ingredientService';
export { billTemplateService, companyService } from './companyService';
export { currencySymbolService } from './currencySymbolService';
export { notificationService } from './notificationService';
export { printGroupService, printService } from './printService';
export { printerService, type PrintSaleInput } from './printerService';
export { settingsService } from './settingsService';
export { taxService, describeTax } from './taxService';
export { credit, debit, ledgerService, type LedgerQuery, type PostInput } from './ledgerService';
export { expenseCategoryService, expenseService, type ExpenseInput } from './expenseService';
export {
  drawerService,
  settlementService,
  type CloseDrawerInput,
  type OpenDrawerInput,
} from './cashService';
export {
  restaurantSessionService,
  type CashMovementInput,
  type CloseSessionInput,
  type HistoryFilter,
  type OpenSessionInput,
  type SessionActor,
} from './restaurantSessionService';
export { recurringService, type RecurringInput } from './recurringService';
export {
  commissionService,
  openingBalanceService,
  payrollService,
} from './payrollService';
export {
  balancePeriodService,
  type ClosePeriodInput,
  type OpenPeriodInput,
} from './balancePeriodService';

/*
 * Development-only test handle. Acceptance scripts drive the same service
 * instances the app uses (importing the module URL directly would load a
 * second copy with its own state). Stripped from production builds.
 */
if (import.meta.env.DEV && typeof window !== 'undefined') {
  void Promise.all([
    import('./restaurantSessionService'),
    import('./salesService'),
    import('./catalogService'),
    import('@/types/permissions'),
    import('./kitchenService'),
    import('./taxService'),
    import('./printerService'),
    import('./discountService'),
    import('./expenseService'),
    import('./ledgerService'),
    import('./userService'),
    import('./hybrid/outbox'),
    import('./inventoryService'),
    import('./cashService'),
    import('./settingsService'),
    import('./ledgerReconcile'),
    import('./printDefaults'),
    import('../lib/printLayout'),
    import('../lib/sellerIdentity'),
    import('../lib/receipt'),
    import('./sessionScope'),
    import('../lib/printTransports'),
    import('./menuConfigService'),
  ]).then(([rs, sales, catalog, perms, kitchen, tax, printers, discounts, expenses, ledger, users, outbox, inventory, cash, settings, reconcile, printDefaults, printLayout, sellerIdentity, receipt, sessionScope, printTransports, menuConfig]) => {
    (window as unknown as Record<string, unknown>).__pos = {
      restaurantSessionService: rs.restaurantSessionService,
      salesService: sales.salesService,
      salesSnapshot: sales.salesSnapshot,
      catalogService: catalog.catalogService,
      categoryService: catalog.categoryService,
      ALL_PERMISSIONS: perms.ALL_PERMISSIONS,
      kitchenService: kitchen.kitchenService,
      taxService: tax.taxService,
      printerService: printers.printerService,
      printTransports,
      menuConfigService: menuConfig.menuConfigService,
      discountService: discounts.discountService,
      returnsService: sales.returnsService,
      expenseService: expenses.expenseService,
      ledgerService: ledger.ledgerService,
      userService: users.userService,
      outbox,
      customerService: sales.customerService,
      inventoryService: inventory.inventoryService,
      drawerService: cash.drawerService,
      settingsService: settings.settingsService,
      saleLedgerLines: sales.saleLedgerLines,
      reconcile,
      printDefaults,
      printLayout,
      sellerIdentity,
      receipt,
      sessionScope,
    };
  });
}
