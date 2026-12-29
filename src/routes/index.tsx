import { isRemovedPath } from '@/config/features';
import { Suspense, type ReactNode } from 'react';
import { lazyPage } from '@/lib/lazyPage';
import { createBrowserRouter } from 'react-router-dom';
import { AppLayout } from '@/components/layout';
import { LoadingState } from '@/components/ui';
import { RouteErrorBoundary } from './RouteErrorBoundary';
import { ProtectedRoute, PublicOnlyRoute } from './ProtectedRoute';
import { ROUTES } from './paths';
import { HomeRedirect, RequireAccess } from './RequireAccess';
import { BASE_PATH } from '@/config/env';

/**
 * Routes are code-split so a page's dependencies load only when someone visits
 * it. The dashboard pulls in the charting library, which is large; without this
 * every cashier would download it just to open the till.
 */
const DashboardPage = lazyPage(() => import('@/pages/DashboardPage'));
const ReportsPage = lazyPage(() => import('@/features/reports/ReportsPage'));
const ReportRunPage = lazyPage(() => import('@/features/reports/ReportRunPage'));
const ReportBuilderPage = lazyPage(() => import('@/features/reports/ReportBuilderPage'));
const PosPage = lazyPage(() => import('@/pages/PosPage'));
const SalesPage = lazyPage(() => import('@/pages/SalesPage'));
const CatalogPage = lazyPage(() => import('@/pages/CatalogPage'));
const MenuImportPage = lazyPage(() => import('@/features/catalog/import/MenuImportPage'));
const CustomersPage = lazyPage(() => import('@/pages/CustomersPage'));
const InventoryPage = lazyPage(() => import('@/pages/InventoryPage'));
const IngredientsPage = lazyPage(() => import('@/pages/IngredientsPage'));
const VendorsPage = lazyPage(() => import('@/pages/VendorsPage'));
const RestockPage = lazyPage(() => import('@/pages/inventory/RestockPage'));
const KitchenPage = lazyPage(() => import('@/pages/KitchenPage'));
const DispatchPage = lazyPage(() => import('@/pages/DispatchPage'));
const RestaurantDashboardPage = lazyPage(() => import('@/pages/restaurant/RestaurantDashboardPage'));
const OpenRestaurantPage = lazyPage(() => import('@/pages/restaurant/OpenRestaurantPage'));
const CurrentSessionPage = lazyPage(() => import('@/pages/restaurant/CurrentSessionPage'));
const CloseRestaurantPage = lazyPage(() => import('@/pages/restaurant/CloseRestaurantPage'));
const SessionHistoryPage = lazyPage(() => import('@/pages/restaurant/SessionHistoryPage'));
const SessionReportPage = lazyPage(() => import('@/pages/restaurant/SessionReportPage'));
const CashMovementsPage = lazyPage(() => import('@/pages/restaurant/CashMovementsPage'));
const ProfilePage = lazyPage(() => import('@/pages/ProfilePage'));
const CompanyProfilePage = lazyPage(() => import('@/pages/company/CompanyProfilePage'));
const BillBuilderPage = lazyPage(() => import('@/pages/company/BillBuilderPage'));
const BillsPage = lazyPage(() => import('@/pages/company/BillsPage'));
const SettingsPage = lazyPage(() => import('@/pages/SettingsPage'));
const SubscriptionPage = lazyPage(() => import('@/features/subscription/SubscriptionPage'));
const ActivityPage = lazyPage(() => import('@/features/activity/ActivityPage'));
const AuditPage = lazyPage(() => import('@/pages/AuditPage'));
const BranchesPage = lazyPage(() => import('@/pages/BranchesPage'));
const DevicesPage = lazyPage(() => import('@/pages/devices/DevicesPage'));
const DeviceFormPage = lazyPage(() => import('@/pages/devices/DeviceFormPage'));
const DeviceDetailPage = lazyPage(() => import('@/pages/devices/DeviceDetailPage'));
const ApiPerformancePage = lazyPage(() => import('@/pages/ApiPerformancePage'));
const FinanceOverviewPage = lazyPage(() => import('@/pages/finance/FinanceOverviewPage'));
const ExpensesPage = lazyPage(() => import('@/pages/finance/ExpensesPage'));
const LedgerPage = lazyPage(() => import('@/pages/finance/LedgerPage'));
const CashPage = lazyPage(() => import('@/pages/finance/CashPage'));
const SettlementsPage = lazyPage(() => import('@/pages/finance/SettlementsPage'));
const RecurringPage = lazyPage(() => import('@/pages/finance/RecurringPage'));
const ReceivablesPage = lazyPage(() => import('@/pages/finance/ReceivablesPage'));
const CollectionPage = lazyPage(() => import('@/pages/finance/CollectionPage'));
const PayablesPage = lazyPage(() => import('@/pages/finance/PayablesPage'));
const PayrollPage = lazyPage(() => import('@/pages/finance/PayrollPage'));
const CommissionRulesPage = lazyPage(() => import('@/pages/finance/CommissionRulesPage'));
const PayrollListPage = lazyPage(() => import('@/pages/finance/PayrollListPage'));
const CommissionSummaryPage = lazyPage(() => import('@/pages/finance/CommissionSummaryPage'));
const CreditPage = lazyPage(() => import('@/pages/finance/CreditPage'));
const BranchComparisonPage = lazyPage(() => import('@/pages/finance/BranchComparisonPage'));
const OpeningBalancesPage = lazyPage(() => import('@/pages/finance/OpeningBalancesPage'));
const BalancePeriodsPage = lazyPage(() => import('@/pages/finance/BalancePeriodsPage'));
const BalancePeriodPage = lazyPage(() => import('@/pages/finance/BalancePeriodPage'));
const ProfitLossPage = lazyPage(() => import('@/pages/finance/ProfitLossPage'));
const DiscountsPage = lazyPage(() => import('@/pages/discounts/DiscountsPage'));
const DiscountFormPage = lazyPage(() => import('@/pages/discounts/DiscountFormPage'));
const UsersPage = lazyPage(() => import('@/pages/access/UsersPage'));
const UserFormPage = lazyPage(() => import('@/pages/access/UserFormPage'));
const RolesPage = lazyPage(() => import('@/pages/access/RolesPage'));
const RoleFormPage = lazyPage(() => import('@/pages/access/RoleFormPage'));
const ZatcaPage = lazyPage(() => import('@/features/zatca/ZatcaSetupPage'));
const ZatcaDetailPage = lazyPage(() => import('@/features/zatca/ZatcaDetailPage'));
const NotFoundPage = lazyPage(() => import('@/pages/NotFoundPage'));

const Login = lazyPage(() => import('@/features/auth/pages/Login'));
const Register = lazyPage(() => import('@/features/auth/pages/Register'));
const ForgotPassword = lazyPage(() => import('@/features/auth/pages/ForgotPassword'));
const OtpPage = lazyPage(() => import('@/features/auth/pages/OtpPage'));
const RegistrationSuccess = lazyPage(() => import('@/features/auth/pages/RegistrationSuccess'));

/** Every lazy page needs a boundary; this keeps the route table readable. */
function Page({ children }: { children: ReactNode }) {
  return <Suspense fallback={<LoadingState className="py-24" />}>{children}</Suspense>;
}

/**
 * Application routes.
 *
 * Public routes sit outside the app shell. Everything else is behind
 * <ProtectedRoute>, so adding a page cannot accidentally leave it unguarded.
 */
/** Drops the routes of features switched off in config/features.ts. */
function withoutRemoved<T extends { path?: string }>(routes: T[]): T[] {
  return routes.filter((route) => !route.path || !isRemovedPath(route.path));
}

export const router = createBrowserRouter([
  {
    element: <PublicOnlyRoute />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { path: 'login', element: <Page><Login /></Page> },
      { path: 'login/otp', element: <Page><OtpPage purpose="login" /></Page> },
      { path: 'register', element: <Page><Register /></Page> },
      { path: 'forgot-password', element: <Page><ForgotPassword /></Page> },
      { path: 'register/verify', element: <Page><OtpPage purpose="register" /></Page> },
      { path: 'register/success', element: <Page><RegistrationSuccess /></Page> },
    ],
  },
  {
    element: <ProtectedRoute />,
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        path: '/',
        element: <AppLayout />,
        children: [{ element: <RequireAccess />, children: [
          ...withoutRemoved([
          { index: true, element: <HomeRedirect /> },
          { path: ROUTES.zatca.slice(1), element: <Page><ZatcaPage /></Page> },
          { path: ROUTES.zatcaLog.slice(1), element: <Page><ZatcaDetailPage /></Page> },
          { path: ROUTES.dashboard.slice(1), element: <Page><DashboardPage /></Page> },
          { path: ROUTES.pos.slice(1), element: <Page><PosPage /></Page> },
          { path: ROUTES.sales.slice(1), element: <Page><SalesPage /></Page> },
          { path: ROUTES.catalog.slice(1), element: <Page><CatalogPage /></Page> },
          { path: ROUTES.catalogImport.slice(1), element: <Page><MenuImportPage /></Page> },
          { path: ROUTES.inventory.slice(1), element: <Page><InventoryPage /></Page> },
          { path: ROUTES.ingredients.slice(1), element: <Page><IngredientsPage /></Page> },
          { path: ROUTES.vendors.slice(1), element: <Page><VendorsPage /></Page> },
          { path: 'inventory/restock', element: <Page><RestockPage /></Page> },
          { path: ROUTES.kitchen.slice(1), element: <Page><KitchenPage /></Page> },
          { path: ROUTES.collection.slice(1), element: <Page><DispatchPage /></Page> },
          { path: 'restaurant', element: <Page><RestaurantDashboardPage /></Page> },
          { path: 'restaurant/open', element: <Page><OpenRestaurantPage /></Page> },
          { path: 'restaurant/session', element: <Page><CurrentSessionPage /></Page> },
          { path: 'restaurant/close', element: <Page><CloseRestaurantPage /></Page> },
          { path: 'restaurant/history', element: <Page><SessionHistoryPage /></Page> },
          { path: 'restaurant/history/:id', element: <Page><SessionReportPage /></Page> },
          { path: 'restaurant/cash', element: <Page><CashMovementsPage /></Page> },
          { path: ROUTES.profile.slice(1), element: <Page><ProfilePage /></Page> },
          { path: ROUTES.company.slice(1), element: <Page><CompanyProfilePage /></Page> },
          { path: 'bills', element: <Page><BillsPage /></Page> },
          { path: 'bills/new', element: <Page><BillBuilderPage mode="create" /></Page> },
          { path: 'bills/:id/edit', element: <Page><BillBuilderPage mode="edit" /></Page> },
          { path: ROUTES.finance.slice(1), element: <Page><FinanceOverviewPage /></Page> },
          { path: 'finance/expenses', element: <Page><ExpensesPage /></Page> },
          { path: 'finance/ledger', element: <Page><LedgerPage /></Page> },
          { path: 'finance/cash', element: <Page><CashPage /></Page> },
          { path: 'finance/settlements', element: <Page><SettlementsPage /></Page> },
          { path: 'finance/recurring', element: <Page><RecurringPage /></Page> },
          { path: 'finance/receivables', element: <Page><ReceivablesPage /></Page> },
          { path: 'finance/receivables/:id/collect', element: <Page><CollectionPage /></Page> },
          { path: 'finance/payables', element: <Page><PayablesPage /></Page> },
          { path: 'finance/payroll', element: <Page><PayrollListPage /></Page> },
          { path: 'finance/payroll/run', element: <Page><PayrollPage /></Page> },
          { path: 'finance/commission', element: <Page><CommissionSummaryPage /></Page> },
          { path: 'finance/commission-rules', element: <Page><CommissionRulesPage /></Page> },
          { path: 'finance/credit', element: <Page><CreditPage /></Page> },
          { path: 'finance/branches', element: <Page><BranchComparisonPage /></Page> },
          { path: 'finance/opening', element: <Page><OpeningBalancesPage /></Page> },
          { path: 'finance/periods', element: <Page><BalancePeriodsPage /></Page> },
          { path: 'finance/periods/new', element: <Page><BalancePeriodPage mode="create" /></Page> },
          { path: 'finance/periods/:id', element: <Page><BalancePeriodPage mode="view" /></Page> },
          { path: 'finance/profit-loss', element: <Page><ProfitLossPage /></Page> },
          { path: ROUTES.settings.slice(1), element: <Page><SettingsPage /></Page> },
          { path: ROUTES.subscription.slice(1), element: <Page><SubscriptionPage /></Page> },
          { path: 'activity', element: <Page><ActivityPage /></Page> },
          { path: ROUTES.audit.slice(1), element: <Page><AuditPage /></Page> },
          { path: 'reports', element: <Page><ReportsPage /></Page> },
          { path: 'reports/generic', element: <Page><ReportsPage /></Page> },
          { path: 'reports/custom', element: <Page><ReportsPage /></Page> },
          { path: 'reports/scheduled', element: <Page><ReportsPage /></Page> },
          { path: 'reports/history', element: <Page><ReportsPage /></Page> },
          { path: 'reports/audit', element: <Page><ReportsPage /></Page> },
          { path: 'reports/custom/new', element: <Page><ReportBuilderPage /></Page> },
          { path: 'reports/custom/:id', element: <Page><ReportBuilderPage /></Page> },
          { path: 'reports/run/:kind/:key', element: <Page><ReportRunPage /></Page> },
          { path: ROUTES.branches.slice(1), element: <Page><BranchesPage /></Page> },
          { path: ROUTES.devices.slice(1), element: <Page><DevicesPage /></Page> },
          { path: ROUTES.deviceNew.slice(1), element: <Page><DeviceFormPage /></Page> },
          { path: ROUTES.deviceDetail.slice(1), element: <Page><DeviceDetailPage /></Page> },
          { path: ROUTES.apiPerformance.slice(1), element: <Page><ApiPerformancePage /></Page> },
          { path: ROUTES.customers.slice(1), element: <Page><CustomersPage /></Page> },
          { path: ROUTES.discounts.slice(1), element: <Page><DiscountsPage /></Page> },
          { path: 'discounts/new', element: <Page><DiscountFormPage mode="create" /></Page> },
          { path: 'discounts/:id/edit', element: <Page><DiscountFormPage mode="edit" /></Page> },
          { path: ROUTES.users.slice(1), element: <Page><UsersPage /></Page> },
          { path: 'users/new', element: <Page><UserFormPage mode="create" /></Page> },
          { path: 'users/:id/edit', element: <Page><UserFormPage mode="edit" /></Page> },
          { path: ROUTES.roles.slice(1), element: <Page><RolesPage /></Page> },
          { path: 'roles/new', element: <Page><RoleFormPage mode="create" /></Page> },
          { path: 'roles/:id/edit', element: <Page><RoleFormPage mode="edit" /></Page> },
          { path: '*', element: <Page><NotFoundPage /></Page> },
          ]),
        ] }],
      },
    ],
  },
], {
  /* Served from a sub-path on GitHub Pages; `/` everywhere else. */
  basename: BASE_PATH.replace(/\/$/, '') || '/',
  future: {
    v7_relativeSplatPath: true,
    v7_fetcherPersist: true,
    v7_normalizeFormMethod: true,
    v7_partialHydration: true,
    v7_skipActionErrorRevalidation: true,
  },
});
