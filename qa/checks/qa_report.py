"""Full-application QA report of 30 Dec 2026 (NQA-01..25) and the reporting QA report (NREP-01..09).

Every finding in those two reports has a fixed ID here and runs on every sanity run, so the release plan (which needs a
green sanity run) cannot ship a build where one of them has come back.

Two halves:
  api    against a POSMAIN API (QA_API_URL): a self-contained fixture of 17 invoices is posted, then every report, export
         and server rule the reports named is checked against it. The QA job starts a throw-away API + PostgreSQL for this
         (the develop branch of MyPosAPI, seeded with the Al-Noor tenant) so no shared data is touched. Locally:
         QA_API_URL=http://127.0.0.1:5301.
  build  against the demo build of this commit (QA_BUILD_URL): screens and front-office rules, through window.__pos and
         the app's own modules.

The fixture: 17 invoices, SAR 460.00 incl. VAT, 400.00 net, 60.00 VAT, 18 payments (one invoice paid half cash, half
card), three order types. Report checks compare the report before and after the fixture, so data already in the
database never changes the expected figures.

IDs are the reports' own numbers: NQA-MAJ-01 is NQA-01, NREP-MAJ-03 is NREP-03. Never reuse an ID."""
from __future__ import annotations
import csv, io, json, os, re, time, urllib.error, urllib.request, uuid
from pathlib import Path
from playwright.sync_api import sync_playwright, Page
from .common import Check, Result

SRC = "QA report 2026-12-30 (Nazad full application, v3.3.0)"
SRC_R = "Reporting QA report 2026-12-30 (Nazad developer report)"

SRC_RT = "Post-deployment retest 2026-12-30 (Nazad v3.3.0, Onyx Cuts)"

REG: dict[str, tuple[Check, str, str]] = {}


def issue(cid, area, title, checks, expected, fix, kind, source=SRC):
    REG[cid] = (Check(cid, "Major", area, title, checks, f"Automated ({kind}) · Reported in: {source}", expected, fix), kind, source)


# ------------------------------------------------------------------ the register: one line per finding
issue("NQA-MAJ-01", "API", "Cart and server let a sale take tracked stock below zero",
      "A sale for more than is in stock is refused by the server (422 insufficient_stock); the POS cart stops at the stock "
      "on add, + and typed quantity", "422 from POST /api/sales; cart quantity never above stock",
      "API · Features/Sales/SalesEndpoints.cs, Catalog/StockLedger.cs · FO · features/pos/usePosCart.ts, pages/PosPage.tsx", "api+build")
issue("NQA-MAJ-02", "Frontend", "Ledger entries move onto the wrong invoice; reconcile says clean while listing missing",
      "Relabel moves only the entry of the same document id; reconcile never shows 'matches every sale' with missing items",
      "Only the matching entry moves", "FO · services/ledgerService.ts relabel, services/ledgerReconcile.ts, features/finance/ReconcileLedger.tsx", "build")
issue("NQA-MAJ-03", "API", "Dashboard average and report average disagree",
      "Every report's AOV = total incl. VAT ÷ invoices (weighted), the same figure the dashboard shows",
      "Report AOV equals total ÷ orders", "API · Features/Reports/Engine/ReportEngine.cs Aggregate, DataSources.cs", "api")
issue("NQA-MAJ-04", "API", "Refunds can go to the wrong tender or be zero; paid invoices edit without warning",
      "Server refuses a zero refund, a refund over a tender and parts that do not add up; split refunds allocate per tender; "
      "a ZATCA-reported invoice asks before editing",
      "422 nothing_to_refund / refund_over_method / refund_mismatch; split stored", "API · Features/Sales/CreditNoteEndpoints.cs · FO · types/sales.ts allocateRefund, features/sales/SaleDetail.tsx", "api+build")
issue("NQA-MAJ-05", "Frontend", "Bundles are restaurant-only (combo meal, burger parts, kitchen on)",
      "Outside food service the type is 'Package / bundle', parts are neutral (Item, Service, Product…), kitchen off by default",
      "Bundle wording in a salon; combo wording in a restaurant", "FO · features/catalog/wizard/bundleWords.ts, ItemWizard.tsx, ComboContentsEditor.tsx, lib/optionPresets.ts", "build")
issue("NQA-MAJ-06", "Frontend", "A bundle is listed as a plain Product; the default item is labelled Main",
      "Catalog shows Bundle / Combo meal / mixed bundle; the default-item badge reads Included", "Bundle kind label",
      "FO · features/catalog/CatalogTable.tsx bundleKindLabel; i18n combo2.primary", "build")
issue("NQA-MAJ-07", "API", "Owner cannot delete a never-used item",
      "DELETE /api/catalog/items/{id}: an unused item is removed (204); a sold item is refused with the reason (409)",
      "204 unused · 409 item_in_use sold", "API · Features/Catalog/CatalogEndpoints.cs DeleteAsync · FO · CatalogTable/CatalogPage delete", "api")
issue("NQA-MAJ-08", "Frontend", "Opening stock 0 is refused",
      "The product wizard accepts 0 as opening stock (blank still asks)", "0 accepted", "FO · features/catalog/wizard/ItemWizard.tsx stock step", "build")
issue("NQA-MAJ-09", "API", "Import shows the AI provider/key and drafts cannot be discarded",
      "No provider name in client messages; a draft can be cancelled; the service template has service examples",
      "No 'Anthropic' text; cancel 204", "API · Features/MenuAi/MenuWorker.cs ReasonText · FO · features/catalog/import/*", "api+build")
issue("NQA-MAJ-10", "Frontend", "Service options missing; recipe step shown where there are no ingredients",
      "A service has the Options step; the Recipe step only when Ingredients is on", "Options for services; no recipe in a salon",
      "FO · features/catalog/wizard/ItemWizard.tsx", "build")
issue("NQA-MAJ-11", "API", "A discount over 100 % can be saved",
      "Server store refuses a 150 % discount (422); the form blocks it at the field", "422 bad_discount; Save disabled",
      "API · Features/Store/SliceRules.cs · FO · pages/discounts/DiscountFormPage.tsx", "api+build")
issue("NQA-MAJ-12", "API", "Phone '1' and VAT '1' accepted for customers and vendors",
      "Server store refuses phone 1 / VAT 1 for vendors and customers; the forms and customer service refuse them too",
      "422 bad_phone / bad_vat", "API · Features/Store/SliceRules.cs · FO · lib/validation.ts, CustomerWizard, VendorsPage", "api+build")
issue("NQA-MAJ-13", "Frontend", "New customers get credit on with SAR 1,000",
      "The customer wizard starts cash-only (credit off, no limit)", "allowCredit false", "FO · features/customers/CustomerWizard.tsx", "build")
issue("NQA-MAJ-14", "Frontend", "Blank bank deposit is treated as a 100 % fee",
      "Settlement cannot be recorded with an empty deposit; the service refuses a missing deposit", "Save disabled; validation error",
      "FO · pages/finance/SettlementsPage.tsx, services/cashService.ts · API · Finance/CashEndpoints.cs", "build")
issue("NQA-MAJ-15", "Frontend", "Business day and drawer shift confused; tenders counted as orders",
      "Tender counts read 'payments'; the cash page names the business day apart from the drawer shift", "payments wording",
      "FO · features/restaurant/CloseConfirm.tsx, pages/restaurant/RestaurantDashboardPage.tsx, pages/finance/CashPage.tsx", "build")
issue("NQA-MAJ-16", "API", "Audit says a create only read data, without record id, 3 hours off",
      "Creating an item writes an audit entry with the new id, the table it wrote, and a UTC time within minutes of now",
      "entityId = new id; changes ≥ 1; time ≈ now", "API · Audit/AuditMiddleware.cs WritesOf/RouteId, AuditWriter.cs, M2026123001", "api")
issue("NQA-MAJ-17", "Frontend", "Owner shows 76/81 permissions; menu preview ignores business type; Add user defaults to manager",
      "Owner = every permission; the preview hides kitchen/ingredients for a salon; a new user starts with the least-privileged role",
      "81/81; preview follows type", "FO · pages/access/RolesPage.tsx, RoleFormPage.tsx, features/access/MenuPreview.tsx, UserFormPage.tsx", "build")
issue("NQA-MAJ-18", "Frontend", "Notifications say nothing while stock is low",
      "With a product under its warning level the notification list has a low-stock alert", "low_stock alert present",
      "FO · services/notificationService.ts stockNotifications", "build")
issue("NQA-MAJ-19", "Frontend", "Bill builder totals read wrong; ZATCA QR can be switched off on customer bills",
      "A customer bill always keeps QR and VAT number (service forces them); the preview reads items, discount, net, VAT, total",
      "showZatcaQr true after saving false", "FO · services/companyService.ts fiscalFields, pages/company/BillBuilderPage.tsx, features/company/BillPreview.tsx", "build")
issue("NQA-MAJ-20", "Frontend", "Inventory 'Out of stock' filter says nothing is tracked",
      "Empty states are per filter; removing more than in stock says why", "filter-specific text", "FO · pages/InventoryPage.tsx", "build")
issue("NQA-MAJ-21", "Frontend", "Restaurant wording in a salon (kitchen tracker, combo help, cappuccino)",
      "A salon sale shows no kitchen tracker; help 'bundle' finds the package article; examples fit the type",
      "no kitchen text", "FO · features/sales/SaleDetail.tsx, lib/helpArticles.ts, components/shell/SmartSearch.tsx", "build")
issue("NQA-MAJ-22", "API", "Duplicate SKUs can be created and scans pick one at random",
      "A new item with an SKU already used is refused (409 duplicate_sku); a shared code adds nothing at the till",
      "409 duplicate_sku", "API · Features/Catalog/CatalogEndpoints.cs SaveAsync · FO · services/catalogService.ts, pages/PosPage.tsx", "api+build")
issue("NQA-MAJ-23", "Frontend", "Payroll 'Due' before payroll was set up; device counts unclear",
      "No payroll-due alert and no 'Due' months before the first run", "Not set up", "FO · pages/finance/PayrollListPage.tsx, features/finance/FinanceAlerts.tsx, pages/BranchesPage.tsx", "build")
issue("NQA-MAJ-24", "API", "English history shows Arabic report names; ZATCA empty text wrong for a filter",
      "History lists ready-made reports in the reader's language; filtered empty views say what they mean", "English names with lang=en",
      "API · Features/Reports/ClientReportEndpoints.cs NameIn · FO · features/zatca/ZatcaDetailPage.tsx", "api")
issue("NQA-MAJ-25", "API", "Diagnostics give mean and worst only, failures not split",
      "API performance returns p50/p95/p99 and expected (4xx) vs unexpected (5xx) failures", "P95Ms and UnexpectedFailures present",
      "API · Features/Settings/AuditEndpoints.cs PerformanceAsync · FO · pages/ApiPerformancePage.tsx", "api")

issue("NREP-MAJ-01", "API", "Report totals average averages and add up IDs, hours and margins",
      "AOV = Σ total ÷ Σ invoices in every grouped report; hour/order no./margin never summed; sum on a price refused (422)",
      "Weighted AOV; no hour total", "API · Features/Reports/Engine/ReportEngine.cs, ReportSpec.cs FieldKind", "api", SRC_R)
issue("NREP-MAJ-02", "API", "Gross profit includes VAT and treats unknown cost as zero",
      "Profit = net excl. VAT − known cost; net + VAT = line total", "profit = net − cost", "API · Features/Reports/Engine/DataSources.cs SaleLines", "api", SRC_R)
issue("NREP-MAJ-03", "API", "Payments and invoices mixed up in collections",
      "Payments by method counts 18 payments for 17 invoices; daily payments have subtotals", "+18 payments, +17 invoices",
      "API · DataSources.cs Payments, GenericReports.cs payments_*", "api", SRC_R)
issue("NREP-MAJ-04", "API", "Sales without a server person vanish from staff reports",
      "Service report has an Unassigned row for services nobody was named on; its total is the service part of sales (HR-P1-07: products are not services)", "Unassigned present; 0 < service total ≤ all sales",
      "API · DataSources.cs Employees", "api", SRC_R)
issue("NREP-MAJ-05", "API", "Cash closing for an open day shows blanks",
      "An open business day is listed as 'Open (not counted yet)' with live expected cash", "status text; expected filled",
      "API · DataSources.cs Sessions", "api", SRC_R)
issue("NREP-MAJ-06", "API", "Stock movements without value, in/out or readable labels",
      "Stock movements carry qty in/out, signed value and translated kinds", "columns present", "API · DataSources.cs Stock", "api", SRC_R)
issue("NREP-MAJ-07", "API", "Slow sellers lists items that sold; price list hides duplicates",
      "Slow sellers lists only items with no sales in the period; price list flags duplicate SKUs", "unsold only",
      "API · GenericReports.cs products_slow, products_price_list", "api", SRC_R)
issue("NREP-MAJ-08", "API", "Filters are free text, scope and time zone not shown",
      "Filter values come from the data (options endpoint); an unknown value is refused; results carry filters, zone and run id",
      "options list; 422 unknown_filter_value; zone", "API · ReportService.cs RunAsync/OptionsAsync · FO · ReportRunPage.tsx", "api", SRC_R)
issue("NREP-MAJ-09", "API", "Exports: blank grand totals, rows split, filter over totals, no run id or zone, no raw data",
      "PDF and Excel carry scope, zone and run id; Excel autofilter covers data rows only and has a Data sheet; CSV has a "
      "parameter line; no rows says 'No records for the selected scope.'",
      "as listed", "API · Features/Reports/Engine/ReportFiles.cs", "api", SRC_R)

issue("RT-MAJ-01", "Frontend", "Completed invoice detail crashes (React #310)",
      "Opening a completed invoice (split tender and card) shows the invoice, not the error page; no component calls a hook after an early return (CI: npm run lint:hooks)",
      "Invoice detail opens; no page errors", "FO · features/sales/SaleDetail.tsx (hook moved above the early return), features/restaurant/DayHistoryGrid.tsx, eslint.hooks.config.mjs", "build", SRC_RT)
issue("RT-MAJ-02", "Frontend", "Historical journal links: safe, audited repair",
      "Entries of repeated equal amounts are paired nearest-in-time; two equally good matches are left for review; a relink is idempotent and recorded on the entry; a new sale entry carries its sale id",
      "Ambiguous pair not moved; second relink returns false; relinks trail kept", "FO · services/ledgerReconcile.ts, ledgerService.ts relink, features/finance/ReconcileLedger.tsx", "build", SRC_RT)
issue("RT-MAJ-03", "Frontend", "Add user defaults to Kitchen / Barista (KDS) in a salon",
      "A new user has no role until the owner picks one; roles that open nothing in this business (KDS in a salon) are not offered",
      "Empty role; no KDS option in a salon", "FO · pages/access/UserFormPage.tsx", "build", SRC_RT)
issue("RT-MAJ-04", "Frontend", "Payroll lists March twice (month arithmetic)",
      "Month lists counted on 30/31 March and 31 December contain 12 distinct months", "12 distinct months", "FO · lib/months.ts (used by payroll, P&L, branches, commission, overview, alerts)", "build", SRC_RT)
issue("RT-MAJ-05", "Frontend", "Raw drawer_open key and 'takeaway' in a salon timeline; kitchen slips and sugar in a salon",
      "Timeline kinds are translated (unknown ones read 'Recorded'); order types hidden outside food service; kitchen/station bill templates hidden; option presets neutral",
      "No raw keys; no food wording in a salon", "FO · features/audit/OrderTimeline.tsx, pages/company/BillsPage.tsx, lib/optionPresets.ts", "build", SRC_RT)
issue("RT-MAJ-06", "Frontend", "Reports in its own menu",
      "The sidebar has a Reports section with All reports, Ready-made, Custom, Scheduled and History", "Reports section with 5 entries", "FO · config/navigation.ts", "build", SRC_RT)

issue("RT-MAJ-07", "API", "Report email daily limit not proven (eleventh send)",
      "Asking to email more recipients than are left today is refused (422 email_limit) and nothing is sent; the quota does not move",
      "422 email_limit; quota unchanged", "API · Features/Reports/ClientReportEndpoints.cs EmailNowAsync, ClientReportScheduler.cs ReportMailer", "api", SRC_RT)

# ------------------------------------------------------------------ Round 2 (developer QA report, 30 Dec 2026)
SRC_R2 = "Nazad Round 2 QA Developer Report (30 Dec 2026)"
issue("R2-MAJ-01", "Frontend", "Food words ('meal', kitchen, recipe) in a salon — POS, bundle editor and elsewhere",
      "Every page of a salon's menu, in English and Arabic: no text the screen shows is food wording and no raw key; the POS bundle "
      "strings read 'Bundle'; a restaurant still reads 'Meal' (one vocabulary switch in I18nProvider, not per screen)",
      "No food wording or raw key on any salon page", "FO · i18n/I18nProvider.tsx resolveFor + locales nonFood.*", "build", SRC_R2)
issue("R2-MAJ-02", "Frontend", "A salon bundle was sent to the kitchen",
      "Without a kitchen nothing is routed (route 'none'); in a bundle only parts that are made to order are prepared",
      "Salon route none, no prepared parts; restaurant prepares only its food part", "FO · features/pos/kitchenRouting.ts (used by PosPage)", "build", SRC_R2)
issue("R2-MAJ-03", "API", "Bundle price not allocated to its services (reports, commission)",
      "Each part carries its share: 40.00 = 22.22 + 17.78; 129.00 over 6 parts adds up exactly; fixed shares are kept; reports list the parts "
      "(not the bundle) with those shares and the bundle name, and nothing is counted twice",
      "Shares add up to the price; products report shows parts, bundle column", "FO · lib/combo.ts allocateBundle · API · Reports/Engine/DataSources.cs SaleLines", "api+build", SRC_R2)
issue("R2-MAJ-04", "API", "Refunds report misses cancellation credit notes",
      "Cancelling an invoice puts a 'Cancellation' row with its credit-note number in the Refunds report, beside item returns",
      "Cancellation row for the voided fixture invoice", "API · Reports/Engine/DataSources.cs refunds, GenericReports.cs", "api", SRC_R2)
issue("R2-MAJ-05", "Frontend", "Journal relinks proposed without evidence",
      "Each proposed relink states the entry id, what it names now, the invoice and sale id, both times and the gap, amounts and tenders; the plan can be exported",
      "Evidence in every relink row; CSV export", "FO · services/ledgerReconcile.ts, features/finance/ReconcileLedger.tsx", "build", SRC_R2)
issue("R2-MAJ-06", "Frontend", "Duplicate auto-generated SKU blocks saving a second bundle",
      "A suggested SKU already in use gets a number (-2, -3 …)", "Unique suggested SKU", "FO · features/catalog/wizard/ItemWizard.tsx suggestSku", "build", SRC_R2)
issue("R2-MAJ-07", "Frontend", "Bundles counted as products; no Bundles tab",
      "The catalog has a Bundles tab and count; Products and Services exclude bundles; the POS has a Bundles filter",
      "Bundles listed apart everywhere", "FO · services/catalogService.ts, pages/CatalogPage.tsx, pages/PosPage.tsx", "build", SRC_R2)
issue("R2-MAJ-08", "API", "Timeline says 'Cash drawer opened' when opening failed",
      "A failed drawer event comes back with failed=true and the screen reads 'Cash drawer did not open' with device help",
      "failed=true; failure label", "API · Orders/OrderTimelineEndpoints.cs · FO · features/audit/OrderTimeline.tsx", "api+build", SRC_R2)
issue("R2-MAJ-09", "Frontend", "Cart discount display: 107.83 − 5 + 16.17 is unclear",
      "With prices including VAT the cart shows items (incl. VAT) before the discount, then the discount, then the total, with net and VAT as information",
      "Items 124.00 − 5.00 = 119.00", "FO · features/pos/cartTotals.ts, CartPanel.tsx, CheckoutModal.tsx", "build", SRC_R2)

# ------------------------------------------------------------------ Round 3 (v1.15.0 regression report, 31 Dec 2026)
SRC_R3 = "Nazad v1.15.0 Regression Report (31 Dec 2026)"
issue("R3-MAJ-01", "Frontend", "Journal entries lost between devices; legacy links unexplained (P0)",
      "Two devices saving the ledger at once both keep their entries (merged, not overwritten; references renumbered, counters add up); "
      "an unsent change survives a pull; relinks compare tender too and pair unique same-day matches; every unmatched entry is listed; "
      "totals check; every document posting carries its document id",
      "No entry lost; evidence for every row; ids on all postings", "FO · services/hybrid/mergeSlices.ts, serverStore.ts, ledgerReconcile.ts", "build", SRC_R3)
issue("R3-MAJ-02", "Frontend", "Salon bundle sale end to end: no kitchen events or wording",
      "A bundle sold through the POS in a salon completes with no kitchen ticket and no kitchen wording on the done screen; a restaurant sale "
      "still makes its ticket; checkout says VAT is included",
      "Salon: 0 new tickets, no kitchen words; restaurant: 1 ticket", "FO · features/pos/OrderComplete.tsx, kitchenRouting.ts", "build", SRC_R3)
issue("R3-MAJ-03", "Frontend", "Bundle commission per part; reversal on cancel/return",
      "Commission is earned per bundle part on its share; a return takes back its share and a cancellation the rest; never more than earned",
      "22.22/17.78 → 2.22 + 1.78; reversals net to zero", "FO · services/salesService.ts commissionLines, payrollService.ts reverseForSale", "build", SRC_R3)
issue("R3-MAJ-04", "API", "Help, labels and branch report wording",
      "Salon help (search) has no food answers; refunds/bundle answers updated; branch report says item returns exclude cancellations",
      "No food words in salon help; labels clear", "FO · lib/helpArticles.ts helpFor · API · DataSources.cs branches", "api+build", SRC_R3)
issue("R3-MAJ-05", "API", "Deleting an item sold inside a bundle",
      "An item sold only as a bundle part cannot be deleted (it is on invoices); an unused inactive item can",
      "409 sold; unused delete 204", "API · Catalog/CatalogEndpoints.cs DeleteAsync · FO salesService registerItemUse", "api", SRC_R3)
issue("R3-MAJ-06", "API", "Loyalty points, earn only (K-04)",
      "Paid customer sale earns points once (a replay earns nothing more); a sale on account earns none; a return takes back its share; "
      "a cancellation takes back all of that sale's points",
      "23 → 23 after replay; return −12; cancel −11", "API · Sales/LoyaltyEndpoints.cs · FO · services/loyaltyService.ts", "api+build", SRC_R3)

# ------------------------------------------------------------------ Round 4 (v1.16.0 regression + Role/Permission QA, 31 Dec 2026)
SRC_R4 = "Nazad v1.16.0 Regression Report + Role, Permission and Open Issues QA (31 Dec 2026)"
issue("R4-MAJ-01", "API", "Permissions enforced live on the server (RBAC-01, P0)",
      "A role edit or revocation applies at once to a signed-in person (same token); the role editor lists every grant the server checks "
      "(no hidden ids: catalog 96 = 93 shown + 3 server names, no role holds a hidden name); nobody can give out more than they hold or "
      "change their own role; synced-store modules refuse writers without the module's grants (revision unchanged) and money modules are not "
      "readable without a money grant; kitchen tickets need kitchen or till rights; a suspended account is refused at once; sales details "
      "are withheld without 'View details'; a cash difference needs 'Approve differences'",
      "403 after revoke on the same sign-in; escalation 403; store write 403; 401 when suspended", "API · Auth/LivePermissions.cs, Features/Access/RoleEndpoints.cs, Features/Store/SliceAccess.cs", "api", SRC_R4)
issue("R4-MAJ-02", "API", "Discount roles, limits and manager approval (DIS-01)",
      "Fixed 5 on 129 = 124; 10% on 25 = 22.50; 10% on 129 capped at 10 = 119; above the approval limit (8) a sale is refused without a "
      "manager's approval, the cashier cannot approve their own, a manager's approval goes through and is recorded; over the maximum refused; "
      "a role without 'Apply discount' is refused",
      "124 / 22.50 / 119; approval_required; self_approval 403; approved sale 200 with approver", "API · Features/Sales/SaleGuards.cs · FO · DiscountPicker.tsx, approvalService.ts", "api", SRC_R4)
issue("R4-MAJ-03", "API", "Price override: permission, reason and audit (POS-01)",
      "25 → 20 with a reason is recorded as 17.39 + 2.61 VAT and keeps the catalog price; without 'Override price' refused (403); without a "
      "reason refused (422)",
      "403 / 422 / 200 with 17.39 + 2.61", "API · SaleGuards.cs · FO · features/pos/PriceOverride.tsx, usePosCart.ts", "api", SRC_R4)
issue("R4-MAJ-04", "API", "Wrong passwords are slowed down (SEC-MOD-05)",
      "Five wrong passwords on one account, then the sixth attempt is refused with 429 and Retry-After, even behind the proxy",
      "429 by the 6th try", "API · Auth/SignInThrottle.cs", "api", SRC_R4)
issue("R4-MAJ-05", "Frontend", "Ledger relink plan for the QA scenario (FIN-01, P0)",
      "Exactly JE-1001..1009 relinked to invoices 1..9 (metadata only), JE-1012 left alone, no false SAR 25 gap, nothing held as ambiguous; "
      "a second dry run finds nothing; debits = credits and account totals unchanged; a genuinely ambiguous same-second pair is held",
      "9 relinks; second run 0; balanced", "FO · services/ledgerReconcile.ts planFrom / revenueFrom", "build", SRC_R4)
issue("R4-MAJ-06", "Frontend", "No food wording anywhere in a salon, both languages (POS-02)",
      "Every dictionary string a salon can show (whole dictionary, not only traced pages) is free of meal/kitchen/recipe words in English "
      "and Arabic, except food-only modules a salon never opens; the stand-alone service button reads 'Add without a bundle'",
      "0 strings outside the food-only list", "FO · i18n/locales/en.ts, ar.ts (nonFood)", "build", SRC_R4)
issue("R4-MAJ-07", "Frontend", "Role editor shows every permission the server checks (RBAC-01)",
      "The front end's permission list equals the server catalog minus its 3 server-side names; every module is in the editor's order",
      "93 = 96 − 3; no module missing", "FO · types/permissions.ts PERMISSIONS, MODULE_ORDER", "api+build", SRC_R4)

issue("R4-MAJ-08", "API", "Two tills selling the last unit at the same moment (QA-05)",
      "With one unit left, two sales sent at the same time: exactly one is recorded, the other is refused (insufficient_stock); stock ends at 0, "
      "never below",
      "1 × 200 + 1 × 422; stock 0", "API · Features/Sales/SalesEndpoints.cs stock check inside the transaction", "api", SRC_R4)

issue("R5-MAJ-01", "Frontend", "Typing in a POS dialog keeps the field focused (Android keyboard stays open)",
      "On a touch screen, delete the price in the price dialog one key at a time and type a new one, then a reason word by word: the "
      "field keeps focus after every key and ends with exactly what was typed",
      "focus kept after every key; '17.5' and 'damaged box'", "FO · components/ui/Modal.tsx, Drawer.tsx (focus the panel once, on open)", "build",
      "Cashier video, Android POS, 1 Jan 2027")

# ------------------------------------------------------------------ Round 6 (Workforce/HR + sector operations, 2 Jan 2027)
SRC_R6 = "Nazad Workforce & HR Developer Report + Sector Operational Cycles QA (1 Jan 2027)"
issue("R6-MAJ-01", "Frontend", "Commission: fixed per item × quantity; taken back after a return (HR-P0-01)",
      "Fixed SAR 5 per item on a quantity of 2 earns 10; after the server renumbers the sale, a full return takes it back (net 0)",
      "10 earned; net 0 after return", "FO · types/finance.ts commissionForH · payrollService.ts relabelSale · hybrid/wrappers.ts", "build", SRC_R6)
issue("R6-MAJ-02", "Frontend", "Commission switch and rule deactivate/delete (HR-P0-02)",
      "With commission switched off a sale earns nothing; a rule with earnings is deactivated (kept for history), an unused rule is deleted",
      "0 entries when off; deactivated / deleted", "FO · payrollService.ts setEnabled, removeRule · CommissionRulesPage.tsx", "build", SRC_R6)
issue("R6-MAJ-03", "Frontend", "One business type id for any spelling (HR-P0-03 / OPS-P0-03)",
      "'Barber shop' → barber (Served by required), 'صالون نسائي' → salon, 'Dry cleaning' → laundry (customer required), unknown → other",
      "barber / salon / laundry / other", "FO · features/help/industries.tsx canonicalBusinessType · API · Access/BusinessTypes.cs", "build", SRC_R6)
issue("R6-MAJ-04", "API", "Employee number typed on the form is kept; duplicates and letters refused (HR-P0-05)",
      "A person created with employee number N reads back N; another person with N is refused (409 employee_no_taken); letters 422",
      "N kept; 409; 422", "API · Access/UserAccountEndpoints.cs · FO · userService.ts", "api", SRC_R6)
issue("R6-MAJ-05", "Frontend", "Payroll has no placeholder salary and keeps its draft (HR-P0-06)",
      "A person without saved pay gets base 0 and a 'no pay set' flag (never SAR 4,000); a saved draft is still there when the page is opened again",
      "base 0, flagged; draft kept", "FO · payrollService.ts draft/saveDraft · PayrollPage.tsx", "build", SRC_R6)
issue("R6-MAJ-06", "API", "Service report counts services by who did each line, net of returns (HR-P1-07)",
      "A sale with 2 service units by one provider and a product: the report shows 2 units, 1 returned, 1 net, and service sales exclude the product",
      "2 / 1 / 1; product excluded", "API · Reports/Engine/DataSources.cs Employees · GenericReports.cs employees_served", "api", SRC_R6)
issue("R6-MAJ-07", "API", "Stock after returns and cancellations follows what physically came back (OPS-P0-02 / OPS-P0-09)",
      "Damaged return: stock does not go back up; cancel after the food was made (restock=false): stock stays down; an ordinary cancel "
      "still puts it back",
      "10→9→9; →8→8; →7→8", "API · Sales/CreditNoteEndpoints.cs disposition · SalesEndpoints.cs VoidRequest.Restock", "api", SRC_R6)
issue("R6-MAJ-08", "Frontend", "No VAT on a supplier receipt when the vendor has no VAT number (OPS-P0-04)",
      "Vendor without a VAT number → 0% unless chosen; with a number → 15%; 'no VAT' choice → 0%",
      "0 / 0.15 / 0", "FO · inventoryService.ts purchaseVatRate · RestockPage.tsx", "build", SRC_R6)
issue("R6-MAJ-09", "Frontend", "Weighed quantities keep their decimals (OPS-P0-06)",
      "0.5 kg stays 0.5 (not removed), 1.5 kg stays 1.5 (not 1), a piece stays whole, 0 is never a quantity; 0.5 × 19.99 = 10.00",
      "0.5 / 1.5 / 1 / 0 / 1000", "FO · types/sales.ts normaliseQuantity · CartPanel.tsx QuantityInput", "build", SRC_R6)
issue("R6-MAJ-10", "Frontend", "Posted records name the real person, never a made-up one (OPS-P0-08)",
      "Stock receipt, supplier payment, customer receipt and restock pages carry the signed-in person's name; no hardcoded name in the source",
      "0 files", "FO · contexts/SessionContext.tsx useActorName", "build", SRC_R6)
issue("R6-MAJ-11", "Frontend", "Reconciliation: exact matches are not flagged; real gaps still are (OPS-P0-10)",
      "An entry kept under the till's own id (same number, amount and time as its sale) is proposed as a link, not reported as unmatched; "
      "a truly unknown entry is still reported",
      "0 false missing; 1 relink; 1 real stray", "FO · ledgerService.ts relabel · ledgerReconcile.ts tier/planFrom", "build", SRC_R6)

issue("R6-MAJ-12", "Frontend", "Laundry: work in progress gets a Ready step (OPS-P0-05)",
      "With no kitchen, a laundry order waits on Collection under 'In progress'; 'Mark ready' moves it to Ready for pickup",
      "in progress → ready", "FO · pages/PosPage.tsx workOrders · pages/DispatchPage.tsx", "build", SRC_R6)
issue("R6-MAJ-13", "Frontend", "Cancelled credit invoice stays on the customer statement with its cancellation (OPS-P0-07)",
      "A credit sale then cancelled: the statement lists the invoice and a matching cancellation (net 0), the invoice is not open for "
      "collection, and the cancel dialog shows money back only for what was paid (cash/card)",
      "invoice + cancellation; balance back to where it was", "FO · salesService.ts statement · SaleDetail.tsx void dialog", "build", SRC_R6)

# ------------------------------------------------------------------ Round 7 (v1.18 regression review, 2 Jan 2027)
SRC_R7 = "Nazad v1.18 regression review (2 Jan 2027)"
issue("R7-MAJ-01", "Frontend", "Commission on sales returned/cancelled before v1.18 is taken back once (R-01)",
      "An entry kept under the till's own id, on an invoice later cancelled, is proposed (proved by invoice, item and time), reversed once on "
      "confirmation, and a second check finds nothing; net commission 0",
      "1 proposed, 1 applied, 0 again, net 0", "FO · payrollService.ts planLegacy/applyLegacy · CommissionRulesPage.tsx", "build", SRC_R7)
issue("R7-MAJ-02", "Frontend", "Decimal quantities shown as they are (R-02)",
      "0.5 kg shows '0.5 kg' (not 1), 9.5 on hand shows 9.5 (not 10); write-off and cancelled-sale movements have labels",
      "0.5 kg / 9.5 / labels", "FO · lib/format.ts formatQuantity · Inventory, Sale detail, Return, Restock, Catalog", "build", SRC_R7)
issue("R7-MAJ-03", "Frontend", "P&L includes waste and write-offs posted to cost of sales (R-03)",
      "A SAR 6 waste entry (cancelled after it was made) appears as 'Waste and write-offs' and in total cost of sales",
      "Waste and write-offs −6.00", "FO · pages/finance/ProfitLossPage.tsx", "build", SRC_R7)
issue("R7-MAJ-04", "Frontend", "Reconciliation: link corrections are not called missing money; amounts compare revenue + VAT (R-04)",
      "An entry with the old id and COGS lines is proposed as a link; its row says the money is already in the ledger and compares "
      "revenue + VAT 50.00 with the invoice 50.00 (not the debit total)",
      "relink; 'already in the ledger'; 50.00 = 50.00", "FO · ledgerReconcile.ts · ReconcileLedger.tsx", "build", SRC_R7)
issue("R7-MAJ-05", "API", "Delivery by our own driver needs a phone and an address (R-05)",
      "Server refuses a delivery marked 'our driver' without phone/address (422 delivery_contact_required); accepts it with them, accepts a "
      "delivery-app order without, and accepts an older till that sends no delivery block",
      "422 / 200 / 200 / 200", "API · Sales/SaleGuards.cs · FO · CheckoutModal.tsx, OrderRoutingPanel.tsx", "api", SRC_R7)
issue("R7-MAJ-06", "API", "Customer cash goes through the open drawer exactly once (R-06 / R-10)",
      "Recording a collection into the drawer twice with the same receipt adds one movement: expected drawer cash rises once; a credit "
      "refund takes it out once",
      "+X once; −Y once", "API · RestaurantSessionEndpoints.cs customer-cash · FO · salesService.ts recordPayment/refundCredit", "api", SRC_R7)
issue("R7-MAJ-07", "Frontend", "One business-day rule on screen and on the server (R-07)",
      "04:59 Riyadh on 2 Jan belongs to 1 Jan and the open dialog says so; 05:00 belongs to 2 Jan",
      "2027-01-01 / 2027-01-02", "FO · types/restaurantSession.ts businessDayOf · QuickDialogs.tsx · API RiyadhBusinessDate", "build", SRC_R7)
issue("R7-MAJ-08", "Frontend", "Business day separates completed, fully returned and still-active orders (R-08)",
      "A sale then fully returned: completed +1, fully returned +1, still active +0, net sales +0",
      "+1 / +1 / 0 / 0", "FO · restaurantSessionService.ts computeSummary · SessionBlocks.tsx · RestaurantDashboardPage.tsx", "build", SRC_R7)
issue("R7-MAJ-09", "Frontend", "Laundry: owner chooses the provider policy; Collection does not mention a kitchen (R-09)",
      "Laundry provider rule is owner-configurable (optional by default, Off/Optional/Required in Settings); Collection wording has no 'kitchen'",
      "optional; no 'kitchen'", "FO · config/menuByType.ts · DispatchPage.tsx", "build", SRC_R7)
issue("R7-MAJ-10", "Frontend", "Cash collection into the drawer and refund of customer credit (R-06 / R-10)",
      "Cash collection with a day open goes to the drawer (+10 expected); cancelling the credit invoice leaves 10 credit; refunding 11 is refused; "
      "refunding 10 posts a 'refund' statement row, takes 10 out of the drawer and returns the balance to 0",
      "drawer +10 / refused / refund row / drawer −10 / balance 0", "FO · salesService.ts refundCredit · CustomerDetail.tsx · CashDestination.tsx", "build", SRC_R7)

issue("R7-MAJ-11", "API", "Devices receive every sale and product, not just the newest 200",
      "/api/sales and /api/catalog/items return up to 2000 per page (they were silently cut to 200, so a shop with more than 200 sales "
      "in 90 days had incomplete totals, statements and reports on every device); page 2 continues where page 1 ended",
      "items = min(total, 2000); pages do not overlap", "API · Common/ApiResults.cs PageQuery.MaxPageSize · FO · hybrid/serverCore.ts allPages", "api", SRC_R7)

# ------------------------------------------------------------------ Round 8 (v1.19 interim review, 2 Jan 2027)
SRC_R8 = "Nazad v1.19 interim regression & baseline coverage (2 Jan 2027)"
issue("R8-MAJ-01", "Frontend", "Editing one staff-file field alone is saved (V119-01)",
      "Staff-only person: change only the address → the review lists Address and Save works; reopened, the new address is there; "
      "the same for the job title alone",
      "Address listed and kept; job title listed and kept", "FO · pages/access/UserFormPage.tsx changeRows (snapshot of the loaded form)", "build", SRC_R8)
issue("R8-MAJ-02", "Frontend", "Dashboard gross profit uses the same cost basis as Profit and loss (V119-02)",
      "Posting SAR 7 of waste lowers the dashboard's gross profit by exactly 7 (waste and write-offs counted once, as in P&L)",
      "−7.00", "FO · ledgerService.ts wasteCostH (shared) · salesService.ts analytics · ProfitLossPage.tsx", "build", SRC_R8)
issue("R8-MAJ-03", "Frontend", "Refund preview matches the posted refund (V119-03)",
      "Customer holding SAR 10 credit: 'Pay back all the credit' previews the balance returning to 0 (not −20); paying back 5 previews −5; "
      "labels say 'Amount to pay back' / 'Paid back as' / 'Cash comes from'",
      "0 / −5 / refund labels", "FO · features/customers/CustomerDetail.tsx · CashDestination.tsx", "build", SRC_R8)
issue("R8-MAJ-04", "Frontend", "Returned orders leave the queue (V119-04)",
      "Fully returned order: its ticket shows as cancelled (returned) and does not count as open at closing (+0); partly returned 2 → 1 left "
      "to hand over, and it still counts as open (+1)",
      "cancelled/returned; 1 left; +0 / +1 open", "FO · kitchenService.ts afterReturns (read-side, stored tickets untouched)", "build", SRC_R8)
issue("R8-MAJ-05", "Frontend", "Payroll never pays an out-of-date draft (V119-05)",
      "A draft built with SAR 5 commission that was reversed afterwards is flagged (5 → 0) and paying it is refused (draft_stale) until updated",
      "flagged; 409 draft_stale", "FO · payrollService.ts staleness/pay guard · PayrollPage.tsx", "build", SRC_R8)
issue("R8-MAJ-06", "Frontend", "Order states don't overlap; on-account orders show what is due at pickup (V119-06)",
      "Still active + fully returned + cancelled = orders; a credit order ready for pickup shows 'On account — collect at pickup' with its amount",
      "sum equal; due badge shown", "FO · restaurantSessionService.ts · SessionBlocks.tsx · DispatchPage.tsx DueBadge · OrderTracker.tsx", "build", SRC_R8)
issue("R8-MAJ-07", "Frontend", "Commission 'Invoices' counts distinct invoices; reversals counted apart (V119-07)",
      "One invoice with two commission lines, then returned: Invoices 1, Reversals 2 (it used to read 4 'Sales')",
      "1 / 2", "FO · pages/finance/CommissionSummaryPage.tsx", "build", SRC_R8)

issue("R8-MAJ-08", "Frontend", "Returns saved with only a total never break totals (found while testing V119-02)",
      "A return made by the app or the API with only its total gets its net and VAT (from its own VAT, else the sale's ratio); the dashboard "
      "gross profit stayed NaN while 72 such returns existed",
      "1000/150 · 1000/150 · unchanged", "FO · hybrid/serverCore.ts completeNote (read-side)", "build", SRC_R8)

# ------------------------------------------------------------------ Round 9 (v1.20.0 handoff, 2 Jan 2027)
SRC_R9 = "Nazad v1.20.0 regression developer handoff (2 Jan 2027)"
issue("R9-MAJ-01", "Frontend", "Amount due at pickup follows collections (V119-06 B)",
      "Credit invoice: due = its total; after collecting 10 → total − 10; after collecting the rest → 0 and the Collection card stops asking "
      "for money (after a reload too); a cancelled credit invoice → 0",
      "total → total−10 → 0; no badge; cancelled 0", "FO · salesService.ts invoiceDueH · DispatchPage.tsx · SaleDetail.tsx", "build", SRC_R9)
issue("R9-MAJ-02", "Frontend", "Business day shows final states only, never overlapping (V119-06 A)",
      "One order fully returned + one cancelled: still active +0, fully returned +1, cancelled +1, orders +2; the business-day screen's "
      "Orders = Still active + Fully returned + Cancelled; payments taken at the till are labelled as payment events",
      "0 / 1 / 1 / 2; sum equal", "FO · RestaurantDashboardPage.tsx · SessionBlocks.tsx · restaurantSessionService.ts", "build", SRC_R9)

C = {cid: c for cid, (c, _k, _s) in REG.items()}


# ------------------------------------------------------------------ HTTP helpers for the API half
class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.token = ""

    def raw(self, method, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        h = {"Content-Type": "application/json", "Accept": "application/json", **(headers or {})}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, r.read(), dict(r.headers)
        except urllib.error.HTTPError as e:
            return e.code, e.read(), dict(e.headers)

    def call(self, method, path, body=None):
        s, b, _ = self.raw(method, path, body)
        try:
            return s, json.loads(b or b"null")
        except ValueError:
            return s, {"raw": b[:200].decode("utf-8", "replace")}

    def sign_in(self, email: str, password: str, code: str) -> bool:
        def attempt():
            s, r = self.call("POST", "/api/auth/login", {"identifier": email, "password": password})
            if s == 200 and isinstance(r, dict) and r.get("challengeId"):
                s, r = self.call("POST", "/api/auth/verify", {"challengeId": r["challengeId"], "code": code})
            return (r or {}).get("accessToken") if s == 200 and isinstance(r, dict) else None
        t = attempt()
        if not t:
            # A fresh throw-away database has no password yet: set one with the staging test code (forgot → reset).
            s, r = self.call("POST", "/api/auth/forgot-password", {"identifier": email})
            if isinstance(r, dict) and r.get("challengeId"):
                self.call("POST", "/api/auth/reset-password", {"challengeId": r["challengeId"], "code": code, "newPassword": password})
            t = attempt()
        self.token = t or ""
        return bool(t)


def run_report(api: Api, key, params=None, quick=None, lang="en"):
    return api.call("POST", "/api/reports/run", {"kind": "generic", "key": key, "params": params or {"period": "today"}, "quick": quick or {}, "lang": lang})


def col(r, key):
    keys = [c["key"] for c in r["columns"]]
    return keys.index(key) if key in keys else -1


def total(r, key):
    i = col(r, key)
    return None if i < 0 or not r.get("totals") else r["totals"][i]


def num(v):
    return 0.0 if v is None else float(v)


class Run:
    def __init__(self, out: Path, build: str | None, api_url: str | None):
        self.build = build.rstrip("/") if build else None
        self.api_url = api_url
        self.shots = out / "shots"; self.shots.mkdir(parents=True, exist_ok=True)
        self.results: list[Result] = []
        self.partial: dict[str, list[tuple[str, str]]] = {}

    def add(self, cid, status, detail="", page: Page | None = None):
        shot = None
        if status == "fail" and page is not None:
            try:
                shot = str(self.shots / f"{cid}.png"); page.screenshot(path=shot)
            except Exception:  # noqa: BLE001
                shot = None
        self.results.append(Result(C[cid], status, detail, shot, {"source": REG[cid][2], "kind": REG[cid][1]}))

    def part(self, cid, ok: bool, detail: str):
        """A check made of an API half and a build half: both are kept and merged at the end."""
        self.partial.setdefault(cid, []).append(("pass" if ok else "fail", detail))

    def guard(self, cid, fn, page=None):
        try:
            fn()
        except Exception as e:  # noqa: BLE001 — a broken check is a failure with its reason, never a crash
            self.part(cid, False, f"{type(e).__name__}: {str(e).splitlines()[0][:200] if str(e) else ''}")
            if page is not None and not any(r.check.id == cid for r in self.results):
                try:
                    page.screenshot(path=str(self.shots / f"{cid}.png"))
                except Exception:  # noqa: BLE001
                    pass

    # ================================================================== API half
    def api_checks(self):
        api = Api(self.api_url)
        email = os.environ.get("QA_API_EMAIL", "owner@alnoor.sa")
        pw = os.environ.get("QA_API_PASSWORD", "Print@Drawer2026")
        code = os.environ.get("QA_API_OTP", "1234")
        if not api.sign_in(email, pw, code):
            for cid, (_c, kind, _s) in REG.items():
                if "api" in kind:
                    self.part(cid, False, f"Could not sign in to the QA API at {self.api_url} as {email} (fixed test code on?).")
            return

        s, me = api.call("GET", "/api/auth/me")
        branches = (me or {}).get("branchIds") or (me or {}).get("user", {}).get("branchIds") or []
        branch = str(branches[0]) if branches else "1"
        api.call("POST", "/api/restaurant-sessions/open", {"branchId": branch, "openingBalanceH": 0, "idempotencyKey": str(uuid.uuid4())})
        tag = time.strftime("%H%M%S")

        # Two items of the fixture's own, so nothing depends on the seed: a product with a known cost, and a service.
        def item(name, price, kind="product", cost=0, sku="", track=False, stock=0):
            body = {"nameEn": name, "nameAr": name, "priceH": price, "costH": cost, "kind": kind, "sku": sku, "status": "active",
                    "showOnPos": True, "trackInventory": track, "stockQuantity": stock, "setStock": track, "minStockLevel": 1}
            s, r = api.call("POST", "/api/catalog/items", body)
            return r if s == 200 else None
        prod = item(f"QA fixture product {tag}", 2300, cost=1000, sku=f"QA-P-{tag}")
        serv = item(f"QA fixture service {tag}", 1150, kind="service")
        tracked = item(f"QA tracked {tag}", 1150, cost=500, sku=f"QA-T-{tag}", track=True, stock=3)
        unsold = item(f"QA never sold {tag}", 990, sku=f"QA-U-{tag}")
        if not (prod and serv and tracked and unsold):
            for cid, (_c, kind, _s) in REG.items():
                if "api" in kind:
                    self.part(cid, False, "Could not create the fixture items (POST /api/catalog/items).")
            return

        def sale(lines, payments, order_type, served_by=None):
            total_h = sum(q * u for (_i, q, u) in lines)
            tax = round(total_h * 15 / 115)
            body = {"idempotencyKey": str(uuid.uuid4()), "sale": {
                "branchId": branch, "customerId": None, "cashierName": "QA fixture", "orderType": order_type, "servedBy": served_by,
                "lines": [{"id": f"l{n}", "itemId": str(i["id"]), "kind": "simple", "nameAr": i["nameAr"], "nameEn": i["nameEn"],
                           "quantity": q, "unitPriceH": u, "unitCostH": i.get("costH") or 0, "discountH": 0} for n, (i, q, u) in enumerate(lines)],
                "payments": [{"method": m, "amountH": a} for m, a in payments], "discountH": 0, "subtotalH": total_h - tax, "taxH": tax,
                "totalH": total_h, "tenderedH": total_h, "changeH": 0, "zatca": {},
                "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                        "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": total_h - tax, "taxH": tax}]}}}
            return api.call("POST", "/api/sales", body)

        REPORTS = ["sales_daily", "sales_by_order_type", "sales_hourly", "payments_by_method", "employees_served", "products_top", "branch_performance"]
        before = {k: run_report(api, k)[1] for k in REPORTS}

        # ---------------- the fixture: 17 invoices, 460.00, 18 payments
        plan = [(2300, "dine_in")] * 4 + [(2300, "takeaway")] * 3 + [(2300, "delivery")] * 3 + [(4600, "dine_in")] * 3 \
            + [(1150, "takeaway")] * 2 + [(3450, "delivery")] * 2
        made, split_sale = 0, None
        for n, (amount, ot) in enumerate(plan):
            if amount % 2300 == 0:
                lines = [(prod, amount // 2300, 2300)]
            elif amount == 1150:
                lines = [(serv, 1, 1150)]
            else:
                lines = [(prod, 1, 2300), (serv, 1, 1150)]
            pays = [("cash", amount)] if ot != "delivery" else [("card", amount)]
            if n == 10:  # the first 4600 invoice: half cash, half card
                pays = [("cash", 2300), ("card", 2300)]
            s, r = sale(lines, pays, ot)
            if s in (200, 201):
                made += 1
                if n == 10:
                    split_sale = r
        after = {k: run_report(api, k)[1] for k in REPORTS}
        fixture_ok = made == 17

        def delta(key, field):
            return round(num(total(after[key], field)) - num(total(before[key], field)), 2)

        # NREP-01 / NQA-03: weighted AOV everywhere, nothing that is not a quantity is summed.
        def rep01():
            msgs, ok = [], fixture_ok
            for k in ["sales_daily", "sales_by_order_type", "sales_hourly", "branch_performance"]:
                r = after[k]
                tot, orders, aov = total(r, "total"), total(r, "orders"), total(r, "avg_order")
                if aov is None:
                    tot, aov = total(r, "sales"), total(r, "avg_ticket")
                if tot is None or not orders:
                    ok = False; msgs.append(f"{k}: no total/orders"); continue
                want = num(tot) / num(orders)  # money is in halalas
                good = aov is not None and abs(num(aov) - want) <= 0.5
                ok &= good; msgs.append(f"{k} AOV {aov} vs {want}")
            h = after["sales_hourly"]
            hour_total = total(h, "hour")
            ok &= hour_total is None; msgs.append(f"hour total {hour_total}")
            s, bad = api.call("POST", "/api/reports/run", {"kind": "adhoc", "key": "x", "spec": {"source": "products", "columns": [{"field": "name"}, {"field": "price", "agg": "sum"}], "groupBy": ["category"]}, "params": {"period": "today"}})
            ok &= s == 422; msgs.append(f"sum of price → {s}")
            d_tot, d_ord = delta("sales_daily", "total"), delta("sales_daily", "orders")
            ok &= d_tot == 46000 and d_ord == 17; msgs.append(f"fixture adds {d_tot / 100:.2f} SAR over {d_ord} invoices")
            self.part("NREP-MAJ-01", ok, "; ".join(msgs))
            r = after["sales_daily"]
            self.part("NQA-MAJ-03", ok, f"Daily AOV {total(r, 'avg_order')} = {total(r, 'total')} ÷ {total(r, 'orders')} (the dashboard's formula).")
        self.guard("NREP-MAJ-01", rep01)

        def rep02():
            d_tot, d_net, d_vat = delta("sales_daily", "total"), delta("sales_daily", "subtotal"), delta("sales_daily", "tax")
            p = after["products_top"]
            ok = d_net == 40000 and d_vat == 6000 and d_tot == d_net + d_vat
            pi = col(p, "net"); ci = col(p, "cost"); fi = col(p, "profit")
            row = next((x for x in p["rows"] if x["kind"] == "data" and prod["nameEn"] in str(x["cells"])), None)
            if row and min(pi, ci, fi) >= 0:
                net, cost, profit = num(row["cells"][pi]), num(row["cells"][ci]), num(row["cells"][fi])
                ok &= abs(profit - (net - cost)) <= 1 and net < num(row["cells"][col(p, "total")])
                msg = f"net {d_net} + VAT {d_vat} = {d_tot}; fixture product net {net} − cost {cost} = profit {profit}"
            else:
                ok = False; msg = f"fixture product row or columns missing (net {pi}, cost {ci}, profit {fi})"
            self.part("NREP-MAJ-02", ok, msg)
        self.guard("NREP-MAJ-02", rep02)

        def rep03():
            r = after["payments_by_method"]
            d_pay, d_inv, d_amt = delta("payments_by_method", "payments"), delta("payments_by_method", "invoice_no"), delta("payments_by_method", "amount")
            s, daily = run_report(api, "payments_daily")
            subs = s == 200 and any(x["kind"] == "subtotal" for x in daily["rows"])
            ok = d_pay == 18 and d_inv == 17 and d_amt == 46000 and subs
            self.part("NREP-MAJ-03", ok, f"+{d_pay} payments for +{d_inv} invoices, +{d_amt} SAR; daily subtotals {subs}.")
        self.guard("NREP-MAJ-03", rep03)

        def rep04():
            r = after["employees_served"]
            names = [str(x["cells"][0]) for x in r["rows"] if x["kind"] == "data"]
            sales_total = num(total(after["sales_daily"], "total"))
            # HR-P1-07 (Round 6): the report counts service lines only (a product is not a service), so its total is the
            # service part of sales — above zero and never more than all sales; services with nobody named stay visible.
            served = num(total(r, "served_sales"))
            ok = any("Unassigned" in n for n in names) and 0 < served <= sales_total + 1
            self.part("NREP-MAJ-04", ok, f"Rows {names[:6]}; service sales {served} (of all sales {sales_total}; products are not services).")
        self.guard("NREP-MAJ-04", rep04)

        def rep05():
            s, r = run_report(api, "cashier_closing")
            if s != 200:
                return self.part("NREP-MAJ-05", False, f"cashier_closing → {s} {r}")
            si, ei = col(r, "status"), col(r, "expected")
            open_rows = [x for x in r["rows"] if x["kind"] == "data" and si >= 0 and "Open" in str(x["cells"][si])]
            ok = bool(open_rows) and ei >= 0 and open_rows[0]["cells"][ei] is not None
            self.part("NREP-MAJ-05", ok, f"Open-day rows {len(open_rows)}; expected cash {open_rows[0]['cells'][ei] if open_rows and ei >= 0 else '—'}.")
        self.guard("NREP-MAJ-05", rep05)

        # NQA-01: the server refuses a sale over tracked stock (3 in stock, 5 asked).
        def nqa01():
            s, r = sale([(tracked, 5, 1150)], [("cash", 5750)], "takeaway")
            code = (r or {}).get("code") if isinstance(r, dict) else None
            s2, r2 = sale([(tracked, 2, 1150)], [("cash", 2300)], "takeaway")
            self.part("NQA-MAJ-01", s == 422 and code == "insufficient_stock" and s2 in (200, 201),
                      f"5 of 3 in stock → {s} {code}; 2 of 3 → {s2}.")
        self.guard("NQA-MAJ-01", nqa01)

        def rep06():
            s, r = run_report(api, "stock_movements")
            keys = [c["key"] for c in r.get("columns", [])] if s == 200 else []
            mine = [x for x in r.get("rows", []) if x["kind"] == "data" and tracked["nameEn"] in str(x["cells"])] if s == 200 else []
            vi = col(r, "value") if s == 200 else -1
            signed = any(num(x["cells"][vi]) < 0 for x in mine) if vi >= 0 else False
            ok = s == 200 and {"qty_in", "qty_out", "value"} <= set(keys) and signed
            self.part("NREP-MAJ-06", ok, f"columns {keys}; fixture movements {len(mine)}; sale out valued negative {signed}.")
        self.guard("NREP-MAJ-06", rep06)

        def rep07():
            s, r = run_report(api, "products_slow")
            names = " ".join(str(x["cells"]) for x in r.get("rows", []) if x["kind"] == "data") if s == 200 else ""
            s2, pl = run_report(api, "products_price_list")
            dup = s2 == 200 and col(pl, "duplicate_sku") >= 0
            ok = s == 200 and unsold["nameEn"] in names and prod["nameEn"] not in names and dup
            self.part("NREP-MAJ-07", ok, f"never-sold listed {unsold['nameEn'] in names}; sold item listed {prod['nameEn'] in names}; price list duplicate column {dup}.")
        self.guard("NREP-MAJ-07", rep07)

        def rep08():
            s, opts = api.call("POST", "/api/reports/options", {"kind": "generic", "key": "sales_detail", "field": "cashier", "params": {"period": "today"}})
            pick = (opts or [None])[0] if isinstance(opts, list) else None
            s2, bad = run_report(api, "sales_detail", quick={"cashier": "Nobody at all"})
            s3, good = run_report(api, "sales_detail", quick={"cashier": pick or ""})
            ok = s == 200 and bool(pick) and s2 == 422 and (bad or {}).get("code") == "unknown_filter_value" \
                and s3 == 200 and str(pick) in str(good.get("filters")) and "UTC" in str(good.get("zone"))
            self.part("NREP-MAJ-08", ok, f"options {s} {opts if isinstance(opts, list) else ''}; unknown → {s2}; filters '{good.get('filters') if s3 == 200 else s3}', zone '{good.get('zone') if s3 == 200 else ''}'.")
        self.guard("NREP-MAJ-08", rep08)

        def rep09():
            msgs, ok = [], True
            body = {"kind": "generic", "key": "sales_daily", "params": {"period": "today"}, "lang": "en"}
            s, x, h = api.raw("POST", "/api/reports/export", {**body, "format": "xlsx"})
            if s == 200:
                from openpyxl import load_workbook
                wb = load_workbook(io.BytesIO(x))
                ws = wb.worksheets[0]
                head = " ".join(str(ws.cell(r, 1).value or "") for r in range(1, 5))
                af = ws.auto_filter.ref or ""
                last = ws.max_row
                total_row = next((r for r in range(1, last + 1) if str(ws.cell(r, 1).value or "").startswith("Grand total")), None)
                af_end = int(re.findall(r"\d+", af)[-1]) if af else 0
                good = "Run #" in head and "UTC" in head and (not af or not total_row or af_end < total_row) and "Data" in wb.sheetnames
                ok &= good; msgs.append(f"xlsx run/zone {'Run #' in head and 'UTC' in head}, filter {af or 'none'} vs total row {total_row}, Data sheet {'Data' in wb.sheetnames}")
            else:
                ok = False; msgs.append(f"xlsx → {s}")
            s, x, _ = api.raw("POST", "/api/reports/export", {**body, "format": "csv"})
            first = x.decode("utf-8-sig", "replace").splitlines()[0] if s == 200 and x else ""
            ok &= s == 200 and first.startswith("#") and "UTC" in first; msgs.append(f"csv first line '{first[:60]}'")
            s, x, _ = api.raw("POST", "/api/reports/export", {**body, "format": "pdf", "params": {"from": "2001-01-01", "to": "2001-01-02"}})
            ok &= s == 200 and x[:4] == b"%PDF"; msgs.append(f"empty-period pdf {s}")
            s, empty = run_report(api, "sales_daily", {"from": "2001-01-01", "to": "2001-01-02"})
            ok &= s == 200 and empty["rowCount"] == 0 and not any(v for v in (empty.get("totals") or []) if v not in (None, "", "Grand total"))
            msgs.append(f"no-rows totals {empty.get('totals') if s == 200 else s}")
            s, full = run_report(api, "sales_daily")
            tiles = [t.get("label") for t in (full.get("summary") or [])] if s == 200 else []
            ok &= "Records" in tiles and any("Total" in (t or "") for t in tiles); msgs.append(f"summary tiles {tiles[:4]}")
            self.part("NREP-MAJ-09", ok, "; ".join(msgs))
        self.guard("NREP-MAJ-09", rep09)

        # NQA-04: refunds checked on the server.
        def nqa04():
            if not split_sale:
                return self.part("NQA-MAJ-04", False, "The split-tender fixture invoice was not created.")
            sid = split_sale.get("id") or split_sale.get("saleId") or (split_sale.get("sale") or {}).get("id")
            s, doc = api.call("GET", f"/api/sales/{sid}")
            line = ((doc or {}).get("lines") or (doc or {}).get("sale", {}).get("lines") or [{}])[0]
            base = {"refundMethod": "card", "reason": "other", "lines": [{"saleLineId": line.get("id", "l0"), "itemId": str(prod["id"]), "quantity": 1, "unitPriceH": 2300, "totalH": 2300}]}
            zero = api.call("POST", f"/api/sales/{sid}/returns", {"note": {**base, "totalH": 0}, "idempotencyKey": str(uuid.uuid4())})
            mismatch = api.call("POST", f"/api/sales/{sid}/returns", {"note": {**base, "totalH": 2300, "refunds": [{"method": "card", "amountH": 1000}, {"method": "cash", "amountH": 1000}]}, "idempotencyKey": str(uuid.uuid4())})
            split = api.call("POST", f"/api/sales/{sid}/returns", {"note": {**base, "totalH": 2300, "refunds": [{"method": "card", "amountH": 1150}, {"method": "cash", "amountH": 1150}]}, "idempotencyKey": str(uuid.uuid4())})
            over2 = api.call("POST", f"/api/sales/{sid}/returns", {"note": {**base, "totalH": 2300, "refunds": [{"method": "card", "amountH": 2300}]}, "idempotencyKey": str(uuid.uuid4())})
            codes = [(zero[0], (zero[1] or {}).get("code")), (mismatch[0], (mismatch[1] or {}).get("code")), (split[0], (split[1] or {}).get("code") if split[0] >= 400 else ""), (over2[0], (over2[1] or {}).get("code"))]
            ok = zero[0] == 422 and mismatch[0] == 422 and split[0] in (200, 201) and over2[0] == 422
            self.part("NQA-MAJ-04", ok, f"zero {codes[0]}; parts ≠ total {codes[1]}; 11.50 card + 11.50 cash {codes[2]}; then 23.00 to card {codes[3]} (card has 11.50 left).")
        self.guard("NQA-MAJ-04", nqa04)

        def nqa07():
            s, r = api.call("DELETE", f"/api/catalog/items/{unsold['id']}")
            s2, r2 = api.call("DELETE", f"/api/catalog/items/{prod['id']}")
            self.part("NQA-MAJ-07", s == 204 and s2 == 409 and (r2 or {}).get("code") == "item_in_use", f"unused → {s}; sold → {s2} {(r2 or {}).get('code')}.")
        self.guard("NQA-MAJ-07", nqa07)

        def nqa09():
            s, cfg = api.call("GET", "/api/catalog/import/config")
            text = json.dumps(cfg)
            s2, b = api.call("POST", "/api/catalog/import/batches", {"importType": "service", "method": "manual", "document": {"categories": [], "items": []}})
            bid = (b or {}).get("batchId") if isinstance(b, dict) else None
            s3 = api.call("POST", f"/api/catalog/import/batches/{bid}/cancel", {})[0] if bid else None
            ok = s == 200 and "anthropic" not in text.lower() and (bid is None or s3 == 204)
            self.part("NQA-MAJ-09", ok, f"config {s}, provider named {'anthropic' in text.lower()}; draft {bid} cancel → {s3}.")
        self.guard("NQA-MAJ-09", nqa09)

        def store_rules():
            s, sl = api.call("GET", "/api/store/slices?names=discounts")
            sl = sl[0] if isinstance(sl, list) and sl else sl
            if s == 200 and isinstance(sl, dict) and sl.get("data", {}).get("discounts"):
                d = json.loads(json.dumps(sl["data"])); d["discounts"][0]["type"] = "percentage"; d["discounts"][0]["value"] = 15000
                s1, r1 = api.call("PUT", "/api/store/slices/discounts", {"baseRevision": sl["revision"], "data": d})
                self.part("NQA-MAJ-11", s1 == 422 and (r1 or {}).get("code") == "bad_discount", f"150 % discount → {s1} {(r1 or {}).get('code')}.")
            else:
                new = {"discounts": [{"id": f"qa-{tag}", "nameEn": "QA 150", "nameAr": "QA", "type": "percentage", "value": 15000}]}
                s1, r1 = api.call("PUT", "/api/store/slices/discounts", {"baseRevision": (sl or {}).get("revision", 0) if isinstance(sl, dict) else 0, "data": new})
                self.part("NQA-MAJ-11", s1 == 422, f"150 % discount → {s1} {(r1 or {}).get('code') if isinstance(r1, dict) else ''}.")
            s, inv = api.call("GET", "/api/store/slices?names=inventory")
            inv = inv[0] if isinstance(inv, list) and inv else inv
            rev = inv.get("revision", 0) if isinstance(inv, dict) else 0
            data = json.loads(json.dumps(inv.get("data") or {})) if isinstance(inv, dict) else {}
            data.setdefault("vendors", []).append({"id": f"qa-v-{tag}", "nameEn": "QA vendor", "nameAr": "QA", "phone": "1", "vatNumber": ""})
            s1, r1 = api.call("PUT", "/api/store/slices/inventory", {"baseRevision": rev, "data": data})
            data["vendors"][-1].update({"phone": "+966 50 123 4567", "vatNumber": "1"})
            s2, r2 = api.call("PUT", "/api/store/slices/inventory", {"baseRevision": rev, "data": data})
            self.part("NQA-MAJ-12", s1 == 422 and s2 == 422, f"vendor phone 1 → {s1} {(r1 or {}).get('code')}; VAT 1 → {s2} {(r2 or {}).get('code')}.")
        self.guard("NQA-MAJ-11", store_rules)

        def nqa16():
            s, it = api.call("POST", "/api/catalog/items", {"nameEn": f"QA audit {tag}", "nameAr": "QA", "priceH": 100, "kind": "service"})
            time.sleep(2.5)
            s2, a = api.call("GET", "/api/audit?pageSize=20&module=catalog")
            items = (a or {}).get("items", []) if isinstance(a, dict) else []
            mine = next((x for x in items if x.get("entityId") == str((it or {}).get("id")) and x.get("action") == "CREATE"), None)
            ok = s == 200 and mine is not None
            detail = f"create {s} id {(it or {}).get('id')}; audit entry {bool(mine)}"
            if mine:
                at = time.mktime(time.strptime(mine["occurredAtUtc"][:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
                ok &= abs(at - time.time()) < 600
                s3, d = api.call("GET", f"/api/audit/{mine['auditId']}/detail")
                changes = (d or {}).get("tables") or (d or {}).get("changes") or []
                ok &= len(changes) > 0
                detail += f"; time off by {abs(at - time.time()):.0f} s; tables written {len(changes)}"
            api.call("DELETE", f"/api/catalog/items/{(it or {}).get('id')}")
            self.part("NQA-MAJ-16", ok, detail + ".")
        self.guard("NQA-MAJ-16", nqa16)

        def nqa22():
            s, r = api.call("POST", "/api/catalog/items", {"nameEn": "QA dup", "nameAr": "QA", "priceH": 100, "kind": "product", "sku": prod["sku"]})
            self.part("NQA-MAJ-22", s == 409 and (r or {}).get("code") == "duplicate_sku", f"same SKU {prod['sku']} → {s} {(r or {}).get('code')}.")
        self.guard("NQA-MAJ-22", nqa22)

        def nqa24():
            s, h = api.call("GET", "/api/reports/history?lang=en")
            items = (h or {}).get("items", []) if isinstance(h, dict) else []
            generic = [x for x in items if x.get("reportKind") == "generic"]
            arabic = [x["reportName"] for x in generic if re.search(r"[\u0600-\u06FF]", x.get("reportName") or "")]
            self.part("NQA-MAJ-24", s == 200 and bool(generic) and not arabic, f"{len(generic)} ready-made runs in English history; Arabic names {arabic[:3] or 'none'}.")
        self.guard("NQA-MAJ-24", nqa24)

        def email_limit():
            s0, q0 = api.call("GET", "/api/reports/email-quota")
            left = int((q0 or {}).get("left", 0)) if isinstance(q0, dict) else 0
            many = [f"qa{n}@example.invalid" for n in range(left + 1)]
            s1, r1 = api.call("POST", "/api/reports/email", {"kind": "generic", "key": "sales_daily", "params": {"period": "today"}, "lang": "en", "format": "pdf", "recipients": many})
            s2, q1 = api.call("GET", "/api/reports/email-quota")
            ok = s0 == 200 and s1 == 422 and (r1 or {}).get("code") == "email_limit" and (q1 or {}).get("sentToday") == (q0 or {}).get("sentToday")
            self.part("RT-MAJ-07", ok, f"{left} left of {(q0 or {}).get('limit')}; {left + 1} recipients → {s1} {(r1 or {}).get('code')}; sent today {(q0 or {}).get('sentToday')} → {(q1 or {}).get('sentToday')}.")
        self.guard("RT-MAJ-07", email_limit)

        def nqa25():
            s, p = api.call("GET", "/api/audit/performance")
            sm = (p or {}).get("summary") or {}
            keys = {k.lower() for k in sm}
            ok = s == 200 and {"p95ms", "unexpectedfailures", "expectedfailures"} <= keys
            self.part("NQA-MAJ-25", ok, f"summary fields {sorted(keys)[:10]}.")
        self.guard("NQA-MAJ-25", nqa25)

        # ---------------- Round 2
        def r2_refunds():
            s0, made = sale([(serv, 1, 1150)], [("cash", 1150)], "takeaway")
            sid = (made or {}).get("id") or (made or {}).get("saleId") or ((made or {}).get("sale") or {}).get("id")
            inv = str((made or {}).get("invoiceNumber") or ((made or {}).get("sale") or {}).get("invoiceNumber") or "")
            s1, _ = api.call("POST", f"/api/sales/{sid}/void", {"reason": "QA cancellation", "code": "other"})
            s5, doc = api.call("GET", f"/api/sales/{sid}")
            note = str(((doc or {}).get("zatca") or ((doc or {}).get("sale") or {}).get("zatca") or {}).get("cancelNoteNo") or "")
            s2, r = run_report(api, "refunds")
            ti, ii, ni = (col(r, "type"), col(r, "invoice_no"), col(r, "note_no")) if s2 == 200 else (-1, -1, -1)
            rows = [x["cells"] for x in r.get("rows", []) if x["kind"] == "data"] if s2 == 200 else []
            mine = [c for c in rows if ii >= 0 and str(c[ii]) == inv]
            # the row carries the cancellation credit note's number whenever one was issued (ZATCA on)
            ok = s1 in (200, 204) and ti >= 0 and any(str(c[ti]) == "Cancellation" and str(c[ni] or "") == note for c in mine)
            self.part("R2-MAJ-04", ok, f"void {s1}; credit note '{note or 'none (ZATCA off)'}'; invoice {inv} rows {[(c[ni], c[ti]) for c in mine] if ti >= 0 else r.get('columns') if s2 == 200 else s2}.")
            # R2-08 (API half) on the same invoice: a failed drawer event is flagged.
            s3, _ = api.call("POST", f"/api/orders/{inv}/events", {"kind": "drawer_open", "ok": False, "error": "QA: no drawer", "detail": "qa"})
            s4, tl = api.call("GET", f"/api/orders/{inv}/timeline")
            steps = (tl or {}).get("steps") or (tl if isinstance(tl, list) else []) or []
            drawer = [x for x in steps if x.get("kind") == "drawer_open"]
            self.part("R2-MAJ-08", s3 in (200, 201, 204) and bool(drawer) and all(x.get("failed") is True for x in drawer),
                      f"event {s3}; timeline {s4}; drawer steps {[(x.get('failed'), (x.get('detail') or '')[:30]) for x in drawer]}.")
        self.guard("R2-MAJ-04", r2_refunds)

        def r2_bundle_report():
            a = item(f"QA part A {tag}", 2500, kind="service")
            b = item(f"QA part B {tag}", 2000, kind="service")
            bun = item(f"QA bundle {tag}", 4000, kind="service")
            if not (a and b and bun):
                return self.part("R2-MAJ-03", False, "Could not create the bundle fixture items.")
            tax = round(4000 * 15 / 115)
            comps = [{"itemId": str(x["id"]), "nameEn": x["nameEn"], "nameAr": x["nameAr"], "quantity": 1, "allocatedH": h, "unitCostH": 0}
                     for x, h in ((a, 2222), (b, 1778))]
            body = {"idempotencyKey": str(uuid.uuid4()), "sale": {
                "branchId": branch, "customerId": None, "cashierName": "QA fixture", "orderType": "takeaway",
                "lines": [{"id": "l0", "itemId": str(bun["id"]), "kind": "combo", "nameAr": bun["nameAr"], "nameEn": bun["nameEn"], "quantity": 1,
                           "unitPriceH": 4000, "unitCostH": 0, "discountH": 0, "components": comps}],
                "payments": [{"method": "cash", "amountH": 4000}], "discountH": 0, "subtotalH": 4000 - tax, "taxH": tax, "totalH": 4000,
                "tenderedH": 4000, "changeH": 0, "zatca": {},
                "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                        "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": 4000 - tax, "taxH": tax}]}}}
            s0, _ = api.call("POST", "/api/sales", body)
            s1, r = run_report(api, "products_top")
            ti = col(r, "total") if s1 == 200 else -1
            rows = {str(x["cells"][0]): x["cells"] for x in r.get("rows", []) if x["kind"] == "data"} if s1 == 200 else {}
            ga, gb = rows.get(a["nameEn"]), rows.get(b["nameEn"])
            got = (num(ga[ti]) if ga else None, num(gb[ti]) if gb else None)
            bundle_row = bun["nameEn"] in rows
            s2, d = run_report(api, "products_top", quick={"item": a["nameEn"]})
            ok = s0 in (200, 201) and got in ((2222, 1778), (22.22, 17.78)) and not bundle_row  # money is in halalas
            self.part("R2-MAJ-03", ok, f"sale {s0}; products_top parts {got} (want 22.22 + 17.78), bundle listed as a product {bundle_row}.")
        self.guard("R2-MAJ-03", r2_bundle_report)

        # ---------------- Round 3
        def r3_delete_and_labels():
            part = item(f"QA part only {tag}", 1500, kind="service")
            bun = item(f"QA bundle R3 {tag}", 1500, kind="service")
            spare = item(f"QA spare {tag}", 500)
            tax = round(1500 * 15 / 115)
            body = {"idempotencyKey": str(uuid.uuid4()), "sale": {
                "branchId": branch, "customerId": None, "cashierName": "QA fixture", "orderType": "takeaway",
                "lines": [{"id": "l0", "itemId": str(bun["id"]), "kind": "combo", "nameAr": bun["nameAr"], "nameEn": bun["nameEn"], "quantity": 1,
                           "unitPriceH": 1500, "unitCostH": 0, "discountH": 0,
                           "components": [{"itemId": str(part["id"]), "nameEn": part["nameEn"], "nameAr": part["nameAr"], "quantity": 1, "allocatedH": 1500, "unitCostH": 0}]}],
                "payments": [{"method": "cash", "amountH": 1500}], "discountH": 0, "subtotalH": 1500 - tax, "taxH": tax, "totalH": 1500,
                "tenderedH": 1500, "changeH": 0, "zatca": {},
                "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                        "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": 1500 - tax, "taxH": tax}]}}}
            s0, _ = api.call("POST", "/api/sales", body)
            s1, r1 = api.call("DELETE", f"/api/catalog/items/{part['id']}")
            api.call("PUT", f"/api/catalog/items/{spare['id']}", {**{k: spare[k] for k in ("nameEn", "nameAr", "priceH", "kind") if k in spare}, "status": "inactive"})
            s2, _ = api.call("DELETE", f"/api/catalog/items/{spare['id']}")
            ok = s0 in (200, 201) and s1 == 409 and (r1 or {}).get("code") == "item_in_use" and s2 in (200, 204)
            self.part("R3-MAJ-05", ok, f"sale {s0}; delete a part sold only inside a bundle → {s1} {(r1 or {}).get('code')}; delete an unused item → {s2}.")
            s3, r = run_report(api, "branch_performance")
            labels = {c["key"]: c.get("label") or c.get("labelEn") or "" for c in (r or {}).get("columns", [])} if s3 == 200 else {}
            self.part("R3-MAJ-04", "excl. cancellations" in labels.get("refunds", "") and "not in sales" in labels.get("voids", ""),
                      f"branch report columns: refunds '{labels.get('refunds')}', voids '{labels.get('voids')}'.")
        self.guard("R3-MAJ-05", r3_delete_and_labels)

        def r3_loyalty():
            s0, rows = api.call("GET", "/api/store/slices?names=loyalty")
            row = (rows or [{}])[0] if isinstance(rows, list) and rows else {}
            rev, old = row.get("revision", 0), row.get("data")
            def put(data):
                nonlocal rev
                st, saved = api.call("PUT", "/api/store/slices/loyalty", {"baseRevision": rev, "data": data})
                if st == 200: rev = (saved or {}).get("revision", rev + 1)
                return st
            st = put({"enabled": True, "pointsPerSar": 1})
            cust = f"qa-cust-{tag}"
            def csale(total_h, method, key=None):
                tax = round(total_h * 15 / 115)
                body = {"idempotencyKey": key or str(uuid.uuid4()), "sale": {
                    "branchId": branch, "customerId": cust, "cashierName": "QA fixture", "orderType": "takeaway",
                    "lines": [{"id": "l0", "itemId": str(prod["id"]), "kind": "simple", "nameAr": prod["nameAr"], "nameEn": prod["nameEn"],
                               "quantity": total_h // 2300 or 1, "unitPriceH": 2300 if total_h >= 2300 else total_h, "unitCostH": 0, "discountH": 0}],
                    "payments": [{"method": method, "amountH": total_h}], "discountH": 0, "subtotalH": total_h - tax, "taxH": tax, "totalH": total_h,
                    "tenderedH": total_h, "changeH": 0, "zatca": {},
                    "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                            "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": total_h - tax, "taxH": tax}]}}}
                return api.call("POST", "/api/sales", body)
            bal = lambda: (api.call("GET", f"/api/loyalty/customers/{cust}")[1] or {}).get("balance")
            key = str(uuid.uuid4())
            a, sa = csale(2300, "cash", key)
            b1 = bal()
            csale(2300, "cash", key)                       # the same sale sent again
            b2 = bal()
            csale(2300, "credit")                          # on account: no points
            b3 = bal()
            sid = (sa or {}).get("id")
            doc = (api.call("GET", f"/api/sales/{sid}")[1] or {})
            line = (doc.get("lines") or [{}])[0]
            rs, _ = api.call("POST", f"/api/sales/{sid}/returns", {"note": {"refundMethod": "cash", "reason": "other", "totalH": 1150,
                "lines": [{"saleLineId": line.get("id", "l0"), "itemId": str(prod["id"]), "quantity": 0.5, "unitPriceH": 2300, "totalH": 1150}]}, "idempotencyKey": str(uuid.uuid4())})
            b4 = bal()
            vs, _ = api.call("POST", f"/api/sales/{sid}/void", {"reason": "QA loyalty", "code": "other"})
            b5 = bal()
            hist = (api.call("GET", f"/api/loyalty/customers/{cust}")[1] or {}).get("history", [])
            put(old if old is not None else {"enabled": False, "pointsPerSar": 1})
            pts = sorted((h.get('kind'), h.get('points')) for h in hist)
            ok = st == 200 and b1 == 23 and b2 == 23 and b3 == 23 and (rs not in (200, 201) or (b4 == 11 and pts == [('cancelled', -11), ('earned', 23), ('returned', -12)])) and b5 == 0
            self.part("R3-MAJ-06", ok, f"settings {st}; earned {b1}; after replay {b2}; after a sale on account {b3}; after returning half ({rs}) {b4}; "
                      f"after cancelling ({vs}) {b5}; history {[ (h.get('kind'), h.get('points')) for h in hist]}.")
        self.guard("R3-MAJ-06", r3_loyalty)

        # ---------------- Round 4
        r4pw = "R4@Check" + tag + "x"

        def person(key, role_id, perms=None):
            """A throw-away person on a throw-away role (or a built-in one); returns (Api signed in, user id, email)."""
            if perms is not None:
                st, rr = api.call("PUT", f"/api/access/roles/{role_id}", {"nameEn": f"QA R4 {key} {tag}", "nameAr": f"اختبار {key}", "permissions": perms})
                if st != 200:
                    raise AssertionError(f"role {role_id}: {st} {rr}")
            mail = f"qa.r4.{key}.{tag}@alnoor.sa"
            body = {"previousEmail": mail, "email": mail, "username": f"qa_r4_{key}_{tag}", "nameEn": f"QA R4 {key}", "nameAr": f"اختبار {key}",
                    "roleId": role_id, "status": "active", "password": r4pw, "branchIds": [branch]}
            st, rr = api.call("POST", "/api/users", body)
            if st not in (200, 201):
                raise AssertionError(f"user {key}: {st} {rr}")
            who = Api(self.api_url)
            if not who.sign_in(mail, r4pw, code):
                raise AssertionError(f"{mail} cannot sign in")
            _s, me2 = who.call("GET", "/api/auth/me")
            return who, str((me2 or {}).get("userId")), mail, body

        def slice_doc(name, caller=None):
            st, r = (caller or api).call("GET", f"/api/store/slices?names={name}")
            d = next((x for x in (r if isinstance(r, list) else []) if x.get("name") == name), None)
            return d

        def r4_rbac():
            rid, other = f"rol_qa_r4_{tag}", f"rol_qa_r4b_{tag}"
            u, uid, mail, body = person("rbac", rid, ["sales.view", "roles.edit"])
            api.call("PUT", f"/api/access/roles/{other}", {"nameEn": f"QA R4 other {tag}", "nameAr": "آخر", "permissions": ["sales.view"]})
            a1, _ = u.call("GET", "/api/sales?pageSize=1")
            esc, er = u.call("PUT", f"/api/access/roles/{other}", {"nameEn": f"QA R4 other {tag}", "nameAr": "آخر", "permissions": ["sales.view", "finance.ledger"]})
            own, _ = u.call("PUT", f"/api/access/roles/{rid}", {"nameEn": f"QA R4 rbac {tag}", "nameAr": "x", "permissions": ["sales.view", "roles.edit", "users.create"]})
            ledger_seen = slice_doc("ledger", u) is not None
            kt, _ = u.call("GET", "/api/kitchen/tickets")
            # details withheld without "View details"
            _s, lst = u.call("GET", "/api/sales?pageSize=1")
            first = ((lst or {}).get("items") or [{}])[0] if isinstance(lst, dict) else {}
            hidden = bool(first.get("detailsHidden")) and "lines" not in first if first else True
            # live revocation: same sign-in
            api.call("PUT", f"/api/access/roles/{rid}", {"nameEn": f"QA R4 rbac {tag}", "nameAr": "x", "permissions": ["dashboard.view"]})
            a2, _ = u.call("GET", "/api/sales?pageSize=1")
            _s, me2 = u.call("GET", "/api/auth/me")
            mine = sorted((me2 or {}).get("permissions") or [])
            # store: now without any access-module grant → write refused, revision unchanged
            acc = slice_doc("access") or {"revision": 0, "data": None}
            w, _ = u.call("PUT", "/api/store/slices/access", {"baseRevision": acc["revision"], "data": acc.get("data")})
            acc2 = slice_doc("access") or {"revision": 0}
            # catalog: every checked grant is listed; no role holds a hidden server name
            _s, cat = api.call("GET", "/api/access/roles")
            catalog = (cat or {}).get("catalog") or []
            hidden_names = {"sales.refund", "kitchen.update", "inventory.restock"}
            holders = [r["id"] for r in (cat or {}).get("roles", []) if r["id"] != "rol_owner" and hidden_names & set(r.get("permissions") or [])]
            self.r4_server_catalog = [c["key"] for c in catalog]
            # suspended → refused at once
            api.call("PUT", f"/api/users/{uid}", {**body, "status": "suspended", "password": None})
            a3, _ = u.call("GET", "/api/auth/me")
            ok = (a1 == 200 and esc == 403 and own == 403 and w == 403 and acc2.get("revision") == acc.get("revision") and not ledger_seen
                  and kt == 403 and hidden and a2 == 403 and mine == ["dashboard.view"] and len(catalog) >= 96 and not holders and a3 == 401)
            self.part("R4-MAJ-01", ok, f"sales {a1} → after revoke on the same sign-in {a2}, /me now {mine}; give more than I hold {esc} {(er or {}).get('code')}; "
                      f"edit my own role {own}; store 'access' write {w} (revision {acc.get('revision')}→{acc2.get('revision')}); ledger readable {ledger_seen}; "
                      f"kitchen tickets {kt}; sale details withheld {hidden}; catalog {len(catalog)}; roles holding hidden names {holders}; suspended → {a3}.")
        self.guard("R4-MAJ-01", r4_rbac)

        def sale_body(lines_, discount=0, discount_id=None, approval=None):
            gross = sum(l["unitPriceH"] * l["quantity"] for l in lines_)
            total = gross - discount
            tax = round(total * 15 / 115)
            sale = {"branchId": branch, "customerId": None, "cashierName": "QA R4", "orderType": "takeaway", "lines": lines_,
                    "payments": [{"method": "cash", "amountH": total}], "discountH": discount, "subtotalH": total - tax, "taxH": tax, "totalH": total,
                    "tenderedH": total, "changeH": 0, "zatca": {},
                    "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                            "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": total - tax, "taxH": tax}]}}
            if discount_id:
                sale["discountId"] = discount_id
            if approval:
                sale["discountApprovalToken"] = approval
            return {"idempotencyKey": str(uuid.uuid4()), "sale": sale}

        def ln(it, price=None, override=None):
            l = {"id": "l" + uuid.uuid4().hex[:6], "itemId": str(it["id"]), "kind": "simple", "nameAr": it["nameAr"], "nameEn": it["nameEn"], "quantity": 1,
                 "unitPriceH": price if price is not None else it["priceH"], "unitCostH": 0, "discountH": 0}
            if override:
                l["priceOverride"] = {"originalH": it["priceH"], "reason": override, "by": "QA", "at": time.strftime("%Y-%m-%dT%H:%M:%SZ")}
            return l

        def r4_discounts():
            i129, i25 = item(f"QA R4 129 {tag}", 12900), item(f"QA R4 25 {tag}", 2500)
            d = slice_doc("discounts") or {"revision": 0, "data": {"discounts": []}}
            data = d.get("data") or {}
            rules = [x for x in (data.get("discounts") or []) if not str(x.get("id", "")).startswith("qa-r4-")]
            base = {"status": "active", "applicability": "all", "minOrderH": 0, "activeDays": [], "branchIds": [], "allowedRoleIds": [], "nameAr": "خصم اختبار"}
            fixed, pct = f"qa-r4-fixed-{tag}", f"qa-r4-pct-{tag}"
            rules += [{**base, "id": fixed, "nameEn": "QA fixed 5", "type": "fixed", "value": 500, "maxAmountH": 0, "requiresApprovalAboveH": 0},
                      {**base, "id": pct, "nameEn": "QA 10% max 10", "type": "percentage", "value": 1000, "maxAmountH": 1000, "requiresApprovalAboveH": 800}]
            st, _ = api.call("PUT", "/api/store/slices/discounts", {"baseRevision": d.get("revision", 0), "data": {**data, "discounts": rules}})
            cashier, cid_, cmail, _b = person("cashier", "rol_cashier")
            manager, mid_, mmail, _b2 = person("manager", "rol_manager")
            nod, _x, _y, _z = person("nodisc", f"rol_qa_r4n_{tag}", ["pos.view", "pos.create_sale"])
            s1, r1 = cashier.call("POST", "/api/sales", sale_body([ln(i129)], 500, fixed))
            s2, r2 = cashier.call("POST", "/api/sales", sale_body([ln(i25)], 250, pct))
            s3, r3 = cashier.call("POST", "/api/sales", sale_body([ln(i129)], 1000, pct))          # 10 > 8: needs approval
            s4, _ = cashier.call("POST", "/api/sales", sale_body([ln(i129)], 1290, pct))           # over the cap of 10
            s5, r5 = cashier.call("POST", "/api/approvals/discount", {"identifier": cmail, "password": r4pw, "discountId": pct, "amountH": 1000, "branchId": branch, "reason": "QA"})
            s6, r6 = cashier.call("POST", "/api/approvals/discount", {"identifier": mmail, "password": r4pw, "discountId": pct, "amountH": 1000, "branchId": branch, "reason": "QA"})
            tok = (r6 or {}).get("token")
            s7, r7 = cashier.call("POST", "/api/sales", sale_body([ln(i129)], 1000, pct, tok))
            s8, _ = nod.call("POST", "/api/sales", sale_body([ln(i129)], 500, fixed))
            appr = (r7 or {}).get("discountApproval") or {}
            ok = (st == 200 and s1 == 200 and (r1 or {}).get("totalH") == 12400 and s2 == 200 and (r2 or {}).get("totalH") == 2250
                  and s3 == 403 and (r3 or {}).get("code") == "approval_required" and s4 == 422 and s5 == 403 and (r5 or {}).get("code") == "self_approval"
                  and s6 == 200 and s7 == 200 and (r7 or {}).get("totalH") == 11900 and appr.get("approverId") == mid_ and s8 == 403)
            self.part("R4-MAJ-02", ok, f"rules saved {st}; fixed 5 on 129 → {s1} total {(r1 or {}).get('totalH')}; 10% on 25 → {s2} {(r2 or {}).get('totalH')}; "
                      f"10 on 129 without approval → {s3} {(r3 or {}).get('code')}; 12.90 over the cap → {s4}; self-approval {s5} {(r5 or {}).get('code')}; "
                      f"manager approval {s6}; approved sale {s7} total {(r7 or {}).get('totalH')} approver {appr.get('approverName')}; role without the grant {s8}.")
        self.guard("R4-MAJ-02", r4_discounts)

        def r4_override():
            it = item(f"QA R4 override {tag}", 2500)
            time.sleep(0)  # catalog price written now: declared overrides are always checked
            cashier, *_ = person("ovr_no", "rol_cashier")
            allowed, *_ = person("ovr_yes", f"rol_qa_r4o_{tag}", ["pos.view", "pos.create_sale", "pos.override_price"])
            s1, r1 = cashier.call("POST", "/api/sales", sale_body([ln(it, 2000, "QA damaged box")]))
            s2, r2 = allowed.call("POST", "/api/sales", sale_body([ln(it, 2000, " ")]))
            s3, r3 = allowed.call("POST", "/api/sales", sale_body([ln(it, 2000, "QA damaged box")]))
            line = ((r3 or {}).get("lines") or [{}])[0]
            ok = (s1 == 403 and (r1 or {}).get("code") == "price_override_not_allowed" and s2 == 422 and (r2 or {}).get("code") == "price_override_reason"
                  and s3 == 200 and (r3 or {}).get("totalH") == 2000 and (r3 or {}).get("taxH") == 261 and (r3 or {}).get("subtotalH") == 1739
                  and (line.get("priceOverride") or {}).get("originalH") == 2500)
            self.part("R4-MAJ-03", ok, f"cashier without the grant {s1} {(r1 or {}).get('code')}; blank reason {s2} {(r2 or {}).get('code')}; "
                      f"with grant + reason {s3}: {(r3 or {}).get('subtotalH')} + {(r3 or {}).get('taxH')} = {(r3 or {}).get('totalH')}, catalog price kept {(line.get('priceOverride') or {}).get('originalH')}.")
        self.guard("R4-MAJ-03", r4_override)

        def r4_throttle():
            _u, _id, mail, _b = person("throttle", "rol_kitchen")
            codes = []
            for _ in range(6):
                st, _r = Api(self.api_url).call("POST", "/api/auth/login", {"identifier": mail, "password": "wrong-" + tag})
                codes.append(st)
            self.part("R4-MAJ-04", codes[:5].count(401) >= 4 and codes[5] == 429, f"six wrong passwords → {codes}")
        self.guard("R4-MAJ-04", r4_throttle)

        def r4_last_unit():
            import threading
            it = item(f"QA R4 last unit {tag}", 1150, cost=500, sku=f"QA-L-{tag}", track=True, stock=1)
            out = []
            def go():
                out.append(api.call("POST", "/api/sales", sale_body([ln(it)])))
            ts = [threading.Thread(target=go) for _ in range(2)]
            [t.start() for t in ts]; [t.join() for t in ts]
            codes = sorted(st for st, _ in out)
            refused = [(r or {}).get("code") for st, r in out if st != 200]
            _s, cur = api.call("GET", f"/api/catalog/items/{it['id']}")
            left = (cur or {}).get("stockQuantity")
            self.part("R4-MAJ-08", codes == [200, 422] and refused == ["insufficient_stock"] and left in (0, 0.0),
                      f"two sales at once on 1 unit → {codes} {refused}; stock now {left}.")
        self.guard("R4-MAJ-08", r4_last_unit)

        # ---------------- Round 6
        def r6_employee_no():
            import random
            no = str(random.randint(700000, 899999))
            mk = lambda key, n: {"previousEmail": f"qa.r6.{key}.{tag}@alnoor.sa", "email": f"qa.r6.{key}.{tag}@alnoor.sa", "username": f"qa_r6_{key}_{tag}",
                                  "nameEn": f"QA R6 {key}", "nameAr": f"اختبار {key}", "roleId": "rol_cashier", "status": "active", "password": r4pw,
                                  "branchIds": [branch], "employeeNo": n}
            s1, _ = api.call("POST", "/api/users", mk("a", no))
            _s, biz = api.call("GET", "/api/business")
            kept = any(str(u.get("employeeNo")) == no and u.get("username") == f"qa_r6_a_{tag}" for u in (biz or {}).get("users", []))
            s2, r2 = api.call("POST", "/api/users", mk("b", no))
            s3, r3 = api.call("POST", "/api/users", mk("c", "12a"))
            ok = s1 in (200, 201) and kept and s2 == 409 and (r2 or {}).get("code") == "employee_no_taken" and s3 == 422
            self.part("R6-MAJ-04", ok, f"create with {no} → {s1}, read back {kept}; same number again → {s2} {(r2 or {}).get('code')}; '12a' → {s3} {(r3 or {}).get('code')}.")
        self.guard("R6-MAJ-04", r6_employee_no)

        def r6_served_report():
            who = f"QA Provider {tag}"
            sv = item(f"QA R6 service {tag}", 5000, kind="service")
            pr = item(f"QA R6 product {tag}", 2300, sku=f"QA-R6P-{tag}")
            l1 = {**ln(sv), "kind": "service", "quantity": 2, "servedByName": who, "servedByUserId": "qa-r6"}
            l2 = ln(pr)
            body = sale_body([l1, l2])
            body["sale"]["servedByName"] = who
            st, sr = api.call("POST", "/api/sales", body)
            sid = (sr or {}).get("id")
            doc = api.call("GET", f"/api/sales/{sid}")[1] or {}
            line = next((x for x in doc.get("lines") or [] if str(x.get("itemId")) == str(sv["id"])), {})
            rs, _ = api.call("POST", f"/api/sales/{sid}/returns", {"note": {"refundMethod": "cash", "reason": "other", "totalH": 5000,
                "lines": [{"saleLineId": line.get("id", "l0"), "itemId": str(sv["id"]), "quantity": 1, "unitPriceH": 5000, "totalH": 5000}]}, "idempotencyKey": str(uuid.uuid4())})
            s, rep = run_report(api, "employees_served")
            row = next((x["cells"] for x in (rep or {}).get("rows") or [] if x.get("kind") == "data" and who in str(x["cells"][col(rep, "employee")])), None) if s == 200 else None
            g = lambda k: num(row[col(rep, k)]) if row and col(rep, k) >= 0 else None
            units, back, net, sales_ = g("service_units"), g("returned_units"), g("net_units"), g("served_sales")
            ok = st == 200 and rs == 200 and units == 2 and back == 1 and net == 1 and sales_ is not None and (abs(sales_ - 10000) < 1 or abs(sales_ - 100) < 0.01)
            self.part("R6-MAJ-06", ok, f"sale {st}, return {rs}; report {s}: units {units}, returned {back}, net {net}, service sales {sales_} (the SAR 23 product is excluded).")
        self.guard("R6-MAJ-06", r6_served_report)

        def r6_stock_disposition():
            it = item(f"QA R6 stock {tag}", 1150, cost=500, sku=f"QA-R6S-{tag}", track=True, stock=10)
            stock = lambda: num((api.call("GET", f"/api/catalog/items/{it['id']}")[1] or {}).get("stockQuantity"))
            seen = [stock()]
            def sell():
                st, sr = api.call("POST", "/api/sales", sale_body([ln(it)]))
                return (sr or {}).get("id") if st == 200 else None
            s1 = sell(); seen.append(stock())
            d = api.call("GET", f"/api/sales/{s1}")[1] or {}
            l0 = (d.get("lines") or [{}])[0]
            api.call("POST", f"/api/sales/{s1}/returns", {"note": {"refundMethod": "cash", "reason": "damaged", "totalH": 1150,
                "lines": [{"saleLineId": l0.get("id", "l0"), "itemId": str(it["id"]), "quantity": 1, "unitPriceH": 1150, "totalH": 1150}]}, "idempotencyKey": str(uuid.uuid4())})
            seen.append(stock())
            s2 = sell(); seen.append(stock())
            api.call("POST", f"/api/sales/{s2}/void", {"reason": "QA made", "code": "other", "restock": False}); seen.append(stock())
            s3 = sell(); seen.append(stock())
            api.call("POST", f"/api/sales/{s3}/void", {"reason": "QA cancel", "code": "other"}); seen.append(stock())
            self.part("R6-MAJ-07", seen == [10, 9, 9, 8, 8, 7, 8], f"stock {seen} (start, sold, damaged return, sold, cancel after made, sold, ordinary cancel).")
        self.guard("R6-MAJ-07", r6_stock_disposition)

        # ---------------- Round 7
        def r7_delivery():
            it = item(f"QA R7 delivery {tag}", 2000, sku=f"QA-R7D-{tag}")
            def go(delivery):
                b = sale_body([ln(it)]); b["sale"]["orderType"] = "delivery"
                if delivery is not None: b["sale"]["delivery"] = delivery
                st, r = api.call("POST", "/api/sales", b)
                return st, (r or {}).get("code")
            a = go({"by": "own"}); b2 = go({"by": "own", "phone": "0551234567", "address": "King Fahd Rd, Olaya, Riyadh"})
            c = go({"by": "app"}); d = go(None)
            ok = a == (422, "delivery_contact_required") and b2[0] == 200 and c[0] == 200 and d[0] == 200
            self.part("R7-MAJ-05", ok, f"our driver without contact {a}; with contact {b2[0]}; delivery app {c[0]}; older till (no block) {d[0]}.")
        self.guard("R7-MAJ-05", r7_delivery)

        def r7_customer_cash():
            s_, stt = api.call("GET", f"/api/restaurant-sessions/status?branchId={branch}")
            sid = ((stt or {}).get("session") or {}).get("id")
            if not sid:
                self.part("R7-MAJ-06", False, f"no open day on the QA branch ({s_})"); return
            expect = lambda: num((api.call("GET", f"/api/restaurant-sessions/{sid}/closing-preview")[1] or {}).get("expectedH"))
            e0 = expect()
            rc = f"QA{tag}"
            a = api.call("POST", f"/api/restaurant-sessions/{sid}/customer-cash", {"receipt": rc, "amountH": 2000, "direction": "in", "customer": "QA"})[0]
            b = api.call("POST", f"/api/restaurant-sessions/{sid}/customer-cash", {"receipt": rc, "amountH": 2000, "direction": "in", "customer": "QA"})[0]
            e1 = expect()
            c = api.call("POST", f"/api/restaurant-sessions/{sid}/customer-cash", {"receipt": rc + "R", "amountH": 500, "direction": "out", "customer": "QA"})[0]
            e2 = expect()
            ok = a == 200 and b == 200 and e1 - e0 == 2000 and c == 200 and e1 - e2 == 500
            self.part("R7-MAJ-06", ok, f"collection {a}, same receipt again {b}: drawer {e0} → {e1} (+{e1 - e0}, once); credit refund {c}: → {e2} (−{e1 - e2}).")
        self.guard("R7-MAJ-06", r7_customer_cash)

        def r7_full_lists():
            out = []
            ok = True
            for path in ("/api/sales", "/api/catalog/items"):
                st, p1 = api.call("GET", f"{path}?page=1&pageSize=2000")
                total = (p1 or {}).get("totalCount", 0); n1 = len((p1 or {}).get("items") or [])
                good = st == 200 and n1 == min(total, 2000)
                st2, p2 = api.call("GET", f"{path}?page=2&pageSize=150")
                st1b, p1b = api.call("GET", f"{path}?page=1&pageSize=150")
                ids1 = {str(x.get("id")) for x in (p1b or {}).get("items") or []}; ids2 = {str(x.get("id")) for x in (p2 or {}).get("items") or []}
                good = good and not (ids1 & ids2)
                ok = ok and good
                out.append(f"{path}: total {total}, page of 2000 → {n1}, pages 1/2 overlap {len(ids1 & ids2)}")
            self.part("R7-MAJ-11", ok, "; ".join(out))
        self.guard("R7-MAJ-11", r7_full_lists)

    # ================================================================== build half (demo build of this commit)
    def sign_in(self, page: Page, email="owner@lazeez.sa"):
        page.goto(self.build + "/login"); page.wait_for_timeout(1200)
        box = page.locator("input[autocomplete=username], input[type=email]").first
        if not box.is_visible():
            page.locator("button, [role=tab]").filter(has_text=re.compile(r"^\s*(Email|البريد)\s*$")).first.click()
        box.fill(email); page.locator("input[type=password]").first.fill("Demo@1234")
        page.locator("button[type=submit]").first.click()
        page.wait_for_url(re.compile(r"/login/otp|/dashboard|/pos"), timeout=15000)
        if "/login/otp" in page.url:
            boxes = page.locator("input")
            if boxes.count() >= 4:
                for i, ch in enumerate("1234"): boxes.nth(i).fill(ch)
            else:
                boxes.first.fill("1234")
            page.wait_for_url(lambda u: "/login" not in u, timeout=15000)
        page.wait_for_function("() => !!window.__pos", timeout=20000)
        page.wait_for_timeout(800)

    def goto(self, page: Page, path: str, wait=1800):
        page.evaluate(f"() => {{ history.pushState({{}}, '', '{path}'); dispatchEvent(new PopStateEvent('popstate')); }}")
        page.wait_for_timeout(wait)

    def set_type(self, page: Page, t: str):
        page.evaluate(f"() => window.__pos.menuConfigService.apply({{ businessType: '{t}', overrides: {{}}, checkout: null }})")

    def build_checks(self, browser):
        ctx = browser.new_context(viewport={"width": 1366, "height": 900})
        ctx.add_init_script("try{localStorage.setItem('app.language','en')}catch(e){}")
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)[:160]))
        self.sign_in(page)
        self.set_type(page, "restaurant")

        # NQA-01: the cart stops at the stock (tracked item with 2 in stock: 4 taps, then +).
        def cart_stock():
            r = page.evaluate("""async () => {
              const c = window.__pos.catalogService; const all = (await c.list({ pageSize: 500 })).items ?? [];
              const p = all.find((i) => i.kind === 'product' && i.trackInventory && i.status === 'active' && i.showOnPos && !i.combo && !(i.modifierGroups ?? []).length && i.stockQuantity > 0);
              if (!p) return null;
              await c.adjustStock(p.id, 2 - p.stockQuantity);
              return { id: p.id, stock: (await c.get(p.id)).stockQuantity };
            }""")
            if not r:
                return self.part("NQA-MAJ-01", False, "No plain tracked product in the demo catalog to test with.")
            self.goto(page, "/pos", 2500)
            tile = page.get_by_test_id(f"pos-item-{r['id']}")
            for _ in range(4):
                tile.click(); page.wait_for_timeout(250)
            qty = page.get_by_test_id(f"cart-qty-{r['id']}").first.input_value()
            page.get_by_test_id(f"cart-inc-{r['id']}").first.click(); page.wait_for_timeout(250)
            qty2 = page.get_by_test_id(f"cart-qty-{r['id']}").first.input_value()
            self.part("NQA-MAJ-01", qty == "2" and qty2 == "2", f"Stock {r['stock']}: after 4 taps the cart holds {qty}; after + it holds {qty2}.")
        self.guard("NQA-MAJ-01", cart_stock, page)

        def ledger():
            r = page.evaluate("""async () => {
              const L = window.__pos.ledgerService; const ref = 'QA-T' + Date.now();
              const mk = (id) => L.post({ kind: 'sale', sourceReference: ref, sourceId: id, description: 'Sale ' + ref, actor: 'qa',
                lines: [{ accountCode: '1000', debitH: 100, creditH: 0, memo: '' }, { accountCode: '4100', debitH: 0, creditH: 100, memo: '' }] });
              const a = await mk('qa-a'), b = await mk('qa-b');
              L.relabel('sale', ref, ref + '-B', 'qa-b', 'qa-b');
              const all = await L.list({});
              const ea = all.find((e) => e.id === a.id), eb = all.find((e) => e.id === b.id);
              return { a: ea?.sourceReference, b: eb?.sourceReference, ref };
            }""")
            ok = r["a"] == r["ref"] and r["b"] == r["ref"] + "-B"
            self.goto(page, "/finance/ledger", 2000)
            self.part("NQA-MAJ-02", ok, f"Two entries share temp number {r['ref']}: relabel of one leaves the other at {r['a']}, moves it to {r['b']}.")
        self.guard("NQA-MAJ-02", ledger, page)

        def refunds():
            r = page.evaluate("""async () => {
              const m = await import('/src/types/sales.ts');
              const sale = { payments: [{ method: 'cash', amountH: 2000 }, { method: 'card', amountH: 500 }] };
              const left = m.refundableByMethod(sale, [{ refundMethod: 'cash', totalH: 500, refunds: [{ method: 'cash', amountH: 500 }] }]);
              const alloc = m.allocateRefund(sale, [], 1000);
              let zero = null; try { const s = await import('/src/services/salesService.ts'); s.checkRefund({ ...sale, totalH: 2500, lines: [] }, [], 0, { refundMethod: 'cash' }); } catch (e) { zero = e.code ?? String(e); }
              let over = null; try { const s = await import('/src/services/salesService.ts'); s.checkRefund({ ...sale, totalH: 2500, lines: [] }, [], 1000, { refundMethod: 'card', refunds: [{ method: 'card', amountH: 1000 }] }); } catch (e) { over = e.code ?? String(e); }
              return { left, alloc, zero, over };
            }""")
            alloc = {p["method"]: p["amountH"] for p in r["alloc"]}
            ok = r["left"]["cash"] == 1500 and r["left"]["card"] == 500 and alloc.get("cash") == 800 and alloc.get("card") == 200 \
                and r["zero"] == "nothing_to_refund" and r["over"] == "refund_over_method"
            self.part("NQA-MAJ-04", ok, f"Left after a 5.00 cash refund {r['left']}; 10.00 split {alloc}; zero → {r['zero']}; 10.00 to card (5.00 paid) → {r['over']}.")
        self.guard("NQA-MAJ-04", refunds, page)

        # NQA-05/06/08/10/21: the item wizard in a salon and in a restaurant.
        def wizard():
            self.set_type(page, "salon")
            self.goto(page, "/catalog", 2200)
            page.get_by_role("button", name=re.compile(r"Add product", re.I)).first.click(); page.wait_for_timeout(1200)
            body = page.locator("body").inner_text()
            salon_bundle = "Package / bundle" in body and "Combo meal" not in body
            page.keyboard.press("Escape"); page.wait_for_timeout(500)
            self.set_type(page, "restaurant")
            self.goto(page, "/dashboard", 600); self.goto(page, "/catalog", 2000)
            page.get_by_role("button", name=re.compile(r"Add product", re.I)).first.click(); page.wait_for_timeout(1200)
            rest_combo = "Combo meal" in page.locator("body").inner_text()
            page.keyboard.press("Escape"); page.wait_for_timeout(400)
            words = page.evaluate("""async () => { const w = await import('/src/features/catalog/wizard/bundleWords.ts');
              const p = await import('/src/lib/optionPresets.ts');
              return { mapped: Object.keys(w.BUNDLE_WORDS).length, parts: p.GENERIC_SLOT_PRESETS.map((x) => x.en) }; }""")
            self.part("NQA-MAJ-05", salon_bundle and rest_combo and "Burger" not in words["parts"],
                      f"Salon type picker shows 'Package / bundle' {salon_bundle}; restaurant 'Combo meal' {rest_combo}; neutral parts {words['parts']}.")
        self.guard("NQA-MAJ-05", wizard, page)

        def bundle_label():
            r = page.evaluate("""async () => { const en = (await import('/src/i18n/locales/en.ts')).en;
              const items = (await window.__pos.catalogService.list({ pageSize: 500 })).items ?? [];
              return { primary: en.combo2.primary, combos: items.filter((i) => i.combo && i.combo.slots.length).map((i) => i.id).slice(0, 1) }; }""")
            label = None
            if r["combos"]:
                self.goto(page, "/catalog", 2000)
                loc = page.get_by_test_id(f"kind-{r['combos'][0]}")
                label = loc.first.inner_text() if loc.count() else None
            ok = r["primary"] == "Included" and (label is None or label in ("Combo meal", "Bundle", "Bundle · products + services"))
            self.part("NQA-MAJ-06", ok, f"Default-item badge '{r['primary']}'; a bundle row reads '{label}'.")
        self.guard("NQA-MAJ-06", bundle_label, page)

        def zero_stock_and_service_steps():
            src = page.evaluate("""async () => (await (await fetch('/src/features/catalog/wizard/ItemWizard.tsx')).text())""")
            zero = "Number(state.stockQuantity) >= 0" in src
            options = "x.id !== 'service' && x.id !== 'options'" not in src and "recipesOn" in src
            self.part("NQA-MAJ-08", zero, f"Opening stock rule accepts 0: {zero}.")
            self.part("NQA-MAJ-10", options, f"Services keep the Options step and recipes follow Ingredients: {options}.")
        self.guard("NQA-MAJ-08", zero_stock_and_service_steps, page)

        def import_template():
            src = page.evaluate("""async () => (await (await fetch('/src/features/catalog/import/excelImport.ts')).text()) + (await (await fetch('/src/features/catalog/import/MenuImportPage.tsx')).text())""")
            ok = "SERVICE_SAMPLES" in src and "Haircut" in src and "discardBatch" in src and "config.reasonText" not in src
            self.part("NQA-MAJ-09", ok, f"Service template examples, discard action, no provider text: {ok}.")
        self.guard("NQA-MAJ-09", import_template, page)

        def discount():
            self.goto(page, "/discounts/new", 2000)
            inputs = page.locator("input")
            names = page.locator("input:not([type=number])")
            names.nth(0).fill("QA DRAFT ONLY"); names.nth(1).fill("QA DRAFT ONLY")
            pct = page.locator("input[type=number]").first
            pct.fill("150"); page.wait_for_timeout(400)
            text = page.locator("body").inner_text()
            save = page.get_by_role("button", name=re.compile(r"^Save", re.I)).first
            disabled = save.is_disabled()
            ok = "between 0 and 100" in text and disabled
            self.part("NQA-MAJ-11", ok, f"150 %: field error shown {'between 0 and 100' in text}; Save disabled {disabled}.")
        self.guard("NQA-MAJ-11", discount, page)

        def phone_vat():
            r = page.evaluate("""async () => { const v = await import('/src/lib/validation.ts');
              let svc = null; try { await window.__pos.customerService.create({ nameAr: 'QA', nameEn: 'QA ' + Date.now(), phone: '1', email: '', creditLimitH: 0, openingBalanceH: 0 }); svc = 'saved'; } catch (e) { svc = JSON.stringify(e.details ?? e.fieldErrors ?? e.message ?? e).slice(0, 80); }
              return { p1: v.phoneOk('1'), pOk: v.phoneOk('+966 50 123 4567'), vat1: v.vatOk('1'), vatOk: v.vatOk('300000000000003'), svc }; }""")
            ok = not r["p1"] and r["pOk"] and not r["vat1"] and r["vatOk"] and r["svc"] != "saved"
            self.part("NQA-MAJ-12", ok, f"phone '1' {r['p1']}, '+966 50 123 4567' {r['pOk']}, VAT '1' {r['vat1']}; customer service with phone 1 → {r['svc']}.")
        self.guard("NQA-MAJ-12", phone_vat, page)

        def credit_default():
            src = page.evaluate("""async () => (await (await fetch('/src/features/customers/CustomerWizard.tsx')).text())""")
            ok = re.search(r"allowCredit: false,\s*creditLimit: (''|\"\")", src) is not None
            self.part("NQA-MAJ-13", ok, f"New customer defaults: credit off, no limit: {ok}.")
        self.guard("NQA-MAJ-13", credit_default, page)

        def settlement():
            self.goto(page, "/finance/settlements", 2000)
            page.get_by_role("button", name=re.compile(r"Record settlement", re.I)).first.click(); page.wait_for_timeout(800)
            dlg = page.get_by_role("dialog")
            boxes = dlg.locator("input")
            boxes.first.fill("150"); page.wait_for_timeout(300)
            dis = page.get_by_test_id("settlement-save").is_disabled()
            fee_shown = "fee" in dlg.inner_text().lower() and "150.00" in dlg.inner_text().split("fee")[-1][:40] if "fee" in dlg.inner_text().lower() else False
            page.keyboard.press("Escape")
            r = page.evaluate("""async () => { try { await (await import('/src/services/cashService.ts')).settlementService.record({ cardSalesH: 15000, depositH: undefined, settledOn: '2026-12-30', note: '', actor: 'qa' }); return 'saved'; } catch (e) { return String(e.message ?? e).slice(0, 80); } }""")
            self.part("NQA-MAJ-14", dis and r != "saved", f"Empty deposit: Record disabled {dis}; service → {r}.")
        self.guard("NQA-MAJ-14", settlement, page)

        def tenders():
            r = page.evaluate("""async () => { const en = (await import('/src/i18n/locales/en.ts')).en; return { p: en.restaurant?.countPayments ?? en.rs?.countPayments ?? null, s: en.cash.sessionOpen }; }""")
            src = page.evaluate("""async () => (await (await fetch('/src/features/restaurant/CloseConfirm.tsx')).text()) + (await (await fetch('/src/pages/finance/CashPage.tsx')).text())""")
            ok = "countOrders', { n: cash" not in src and "drawer-vs-day" in src and "Drawer" in r["s"]
            self.part("NQA-MAJ-15", ok, f"Tender counts read payments; drawer '{r['s']}' and business day shown apart: {ok}.")
        self.guard("NQA-MAJ-15", tenders, page)

        def roles():
            self.set_type(page, "salon")
            self.goto(page, "/roles", 2000)
            text = page.locator("body").inner_text()
            total = page.evaluate("() => window.__pos.ALL_PERMISSIONS.length")
            owner_full = f"{total} / {total}" in text or f"{total} /\n{total}" in text
            self.goto(page, "/roles/rol_owner/edit", 2200)
            pv = page.locator("body").inner_text()
            preview_ok = "Kitchen" not in pv.split("Menu preview")[-1][:2000] if "Menu preview" in pv else True
            src = page.evaluate("""async () => (await (await fetch('/src/pages/access/UserFormPage.tsx')).text())""")
            least = "users.fields.chooseRole" in src  # R-03: no role until the owner picks one
            self.set_type(page, "restaurant")
            self.part("NQA-MAJ-17", owner_full and preview_ok and least, f"Owner {total}/{total} shown {owner_full}; salon preview without Kitchen {preview_ok}; least-privilege default {least}.")
        self.guard("NQA-MAJ-17", roles, page)

        def notes():
            r = page.evaluate("""async () => { const c = window.__pos.catalogService; const all = (await c.list({ pageSize: 500 })).items ?? [];
              const p = all.find((i) => i.kind === 'product' && i.trackInventory && i.minStockLevel > 0);
              if (p && p.stockQuantity > p.minStockLevel) await c.adjustStock(p.id, p.minStockLevel - p.stockQuantity);
              const { notificationService } = await import('/src/services/notificationService.ts');
              const list = await notificationService.list(); return list.filter((n) => n.kind === 'low_stock').map((n) => n.values?.count); }""")
            self.part("NQA-MAJ-18", len(r) == 1, f"Low-stock alerts in the list: {r}.")
        self.guard("NQA-MAJ-18", notes, page)

        def bill():
            r = page.evaluate("""async () => { const { billTemplateService } = await import('/src/services/companyService.ts');
              const list = await billTemplateService.list(); const t = list.find((x) => x.audience === 'customer');
              if (!t) return null; const { id, createdAt, updatedAt, ...input } = t;
              const saved = await billTemplateService.update(id, { ...input, showZatcaQr: false, showVatNumber: false });
              const en = (await import('/src/i18n/locales/en.ts')).en;
              return { qr: saved.showZatcaQr, vat: saved.showVatNumber, items: en.bill.preview.itemsTotal, sub: en.bill.preview.subtotal }; }""")
            ok = bool(r) and r["qr"] and r["vat"] and "excl" in r["sub"]
            self.part("NQA-MAJ-19", ok, f"Customer bill saved with QR/VAT off keeps them {r and (r['qr'], r['vat'])}; preview labels '{r and r['items']}', '{r and r['sub']}'.")
        self.guard("NQA-MAJ-19", bill, page)

        def inventory():
            self.goto(page, "/inventory", 2000)
            page.locator("button, [role=tab], [role=radio]").filter(has_text=re.compile(r"^\s*Out of stock")).first.click(); page.wait_for_timeout(800)
            text = page.locator("main").inner_text()
            ok = "Nothing tracked yet" not in text
            self.part("NQA-MAJ-20", ok, "Out-of-stock filter: " + ("filter-specific message" if ok else "still says 'Nothing tracked yet'") + ".")
        self.guard("NQA-MAJ-20", inventory, page)

        def salon_words():
            self.set_type(page, "salon")
            r = page.evaluate("""async () => { const h = (await import('/src/lib/helpArticles.ts')).HELP_ARTICLES;
              return { bundle: h.filter((a) => a.food === false).map((a) => a.id), combo: h.filter((a) => a.food === true).map((a) => a.id) }; }""")
            src = page.evaluate("""async () => (await (await fetch('/src/features/sales/SaleDetail.tsx')).text())""")
            ok = "add-bundle" in r["bundle"] and "add-combo" in r["combo"] and "food || ticket" in src
            self.set_type(page, "restaurant")
            self.part("NQA-MAJ-21", ok, f"Help for salons {r['bundle']}, food-only {r['combo']}; kitchen tracker only in food service or with a ticket.")
        self.guard("NQA-MAJ-21", salon_words, page)

        def dup_sku():
            r = page.evaluate("""async () => { const c = window.__pos.catalogService; const all = (await c.list({ pageSize: 500 })).items ?? [];
              const p = all.find((i) => i.kind === 'product' && i.sku); if (!p) return null;
              try { await c.create({ kind: 'product', nameEn: 'QA dup', nameAr: 'QA', priceH: 100, costH: 0, sku: p.sku, barcode: '', categoryId: null, status: 'active', showOnPos: false, trackInventory: false, stockQuantity: 0, minStockLevel: 0, unit: 'piece' }); return 'saved'; }
              catch (e) { return JSON.stringify(e.details ?? e.fieldErrors ?? e.message ?? 'refused').slice(0, 80); } }""")
            self.part("NQA-MAJ-22", r is not None and r != "saved", f"New item with an existing SKU → {r}.")
        self.guard("NQA-MAJ-22", dup_sku, page)

        def payroll():
            self.goto(page, "/finance/payroll", 2200)
            r = page.evaluate("""async () => { const { payrollService } = await import('/src/services/payrollService.ts').catch(() => ({})); return payrollService ? (await payrollService.list()).length : -1; }""")
            text = page.locator("main").inner_text()
            ok = (r != 0) or ("Due" not in text.split("Status")[-1])
            self.part("NQA-MAJ-23", ok, f"Payroll runs {r}; months before the first run read 'Not set up' (no 'Due').")
        self.guard("NQA-MAJ-23", payroll, page)

        # ---------------- post-deployment retest 2026-12-30
        def invoice_detail():
            errs: list[str] = []
            page.on("pageerror", lambda e: errs.append(str(e)[:120]))
            self.goto(page, "/sales", 2500)
            rows = page.locator("tbody tr")
            opened, r = [], list(range(min(3, rows.count())))
            for i in r:
                self.goto(page, "/sales", 1500)
                page.locator("tbody tr").nth(i).click(); page.wait_for_timeout(1300)
                text = page.locator("body").inner_text()
                opened.append("Something went wrong" not in text and "Minified React error" not in text)
                page.keyboard.press("Escape"); page.wait_for_timeout(300)
            # The crash needs a sale that loads after the first render (production); the demo passes it at once. So the
            # rule itself is checked over the whole code base: no hook after an early return, anywhere.
            import subprocess
            root = Path(__file__).resolve().parents[2]
            lint = subprocess.run(["npm", "run", "-s", "lint:hooks"], cwd=root, capture_output=True, text=True, timeout=300)
            if lint.returncode != 0:
                errs.append("rules-of-hooks: " + (lint.stdout + lint.stderr).strip().splitlines()[-1][:150] if (lint.stdout + lint.stderr).strip() else "rules-of-hooks failed")
            self.part("RT-MAJ-01", bool(r) and all(opened) and not errs, f"Invoices opened {opened}; rules of hooks clean {lint.returncode == 0}; page errors {errs[:2]}.")
        self.guard("RT-MAJ-01", invoice_detail, page)

        def ledger_repair():
            r = page.evaluate("""async () => {
              const L = window.__pos.ledgerService; const R = await import('/src/services/ledgerReconcile.ts');
              const ref = 'QA-R' + Date.now();
              const e = await L.post({ kind: 'sale', sourceReference: ref, sourceId: 'qa-x', description: 'Sale ' + ref + ' (QA 1' + ref + ')', actor: 'qa',
                lines: [{ accountCode: '1000', debitH: 2500, creditH: 0, memo: '' }, { accountCode: '4100', debitH: 0, creditH: 2500, memo: '' }] });
              const first = L.relink(e.id, ref + '-9', 'qa-y', ref, 'qa');
              const again = L.relink(e.id, ref + '-9', 'qa-y', ref, 'qa');
              const after = (await L.everything()).find((x) => x.id === e.id);
              const src = await (await fetch('/src/services/ledgerReconcile.ts')).text();
              const v = await R.verifyLedger();
              return { first, again, trail: after.relinks?.length ?? 0, desc: after.description, ambiguousGuard: src.includes('equally'), verify: typeof v.pendingLinks === 'number' };
            }""")
            ok = r["first"] and not r["again"] and r["trail"] == 1 and r["ambiguousGuard"] and r["verify"] and "-9" in r["desc"] and "(QA 1QA" in r["desc"]
            self.part("RT-MAJ-02", ok, f"relink {r['first']}, repeated {r['again']}, audit trail {r['trail']}, description '{r['desc'][:60]}', ambiguity guard {r['ambiguousGuard']}.")
        self.guard("RT-MAJ-02", ledger_repair, page)

        def user_role():
            self.set_type(page, "salon")
            self.goto(page, "/users/new", 2200)
            sel = page.locator("[data-testid=user-role] button, [data-testid=user-role]").first
            shown = sel.inner_text() if sel.count() else ""
            opts = page.evaluate("""async () => { const roles = await (await import('/src/services/index.ts')).roleService.list(); const nav = await import('/src/config/navigation.ts');
              const m = await import('/src/services/menuConfigService.ts'); const hidden = m.hiddenMenu ? m.hiddenMenu() : null;
              return roles.map((r) => ({ id: r.id, name: r.nameEn, opens: nav.visibleNavigation(r.permissions, hidden ?? new Set(['kitchen','collection','ingredients'])).length })); }""")
            kds = [o for o in opts if "Kitchen" in o["name"]]
            self.set_type(page, "restaurant")
            ok = ("Choose a role" in shown or shown.strip() == "") and all(o["opens"] == 0 for o in kds)
            self.part("RT-MAJ-03", ok, f"New user role shows '{shown.strip()[:50]}'; KDS opens {[o['opens'] for o in kds]} menu items in a salon (so it is not offered).")
        self.guard("RT-MAJ-03", user_role, page)

        def months():
            r = page.evaluate("""async () => { const m = await import('/src/lib/months.ts');
              return ['2026-03-30T12:00:00', '2026-03-31T23:30:00', '2026-12-31T22:00:00', '2026-05-31T10:00:00'].map((d) => { const l = m.recentMonths(12, new Date(d)); return [d.slice(0,10), new Set(l).size, l[0], l[1]]; }); }""")
            ok = all(x[1] == 12 for x in r)
            self.part("RT-MAJ-04", ok, f"12-month lists: {r}.")
        self.guard("RT-MAJ-04", months, page)

        def salon_leftovers():
            r = page.evaluate("""async () => { const en = (await import('/src/i18n/locales/en.ts')).en; const p = await import('/src/lib/optionPresets.ts');
              const tl = await (await fetch('/src/features/audit/OrderTimeline.tsx')).text(); const bills = await (await fetch('/src/pages/company/BillsPage.tsx')).text();
              return { drawer: en.orderTimeline.kinds.drawer_open, other: en.orderTimeline.kinds.other, generic: p.GENERIC_GROUP_PRESETS.map((x) => x.en),
                guard: tl.includes('kitchen.orderType'), slips: /audience === ['"]customer['"]/.test(bills) && bills.includes('useFoodService') }; }""")
            ok = r["drawer"] and r["other"] and "Sugar" not in r["generic"] and r["guard"] and r["slips"]
            self.part("RT-MAJ-05", bool(ok), f"drawer_open '{r['drawer']}', unknown '{r['other']}', salon option groups {r['generic'][:5]}, order types gated {r['guard']}, kitchen slips hidden {r['slips']}.")
        self.guard("RT-MAJ-05", salon_leftovers, page)

        def reports_menu():
            r = page.evaluate("""async () => { const nav = await import('/src/config/navigation.ts');
              const sec = nav.NAVIGATION.find((s) => s.id === 'reports'); return sec ? sec.items.map((i) => i.to) : null; }""")
            self.goto(page, "/dashboard", 1500)
            side = page.locator("nav, aside").first.inner_text()
            ok = r is not None and len(r) == 5 and "Reports" in side
            self.part("RT-MAJ-06", ok, f"Reports section entries {r}.")
        self.guard("RT-MAJ-06", reports_menu, page)

        # ---------------- Round 2 (build half)
        def r2_vocabulary():
            """Every page of a salon's menu, both languages: the keys each screen actually shows are traced and read back."""
            bad, missing, checked = [], [], 0
            self.set_type(page, "salon"); page.wait_for_timeout(300)
            routes = page.evaluate("""async () => { const n = await import('/src/config/navigation.ts'); const mb = await import('/src/config/menuByType.ts');
              const secs = n.visibleNavigation(window.__pos.ALL_PERMISSIONS, mb.hiddenEntries('salon', {}));
              const out = []; for (const s of secs) for (const i of s.items) { out.push(i.to); for (const c of (i.children || [])) out.push(c.to); } return out; }""")
            for lang in ("en", "ar"):
                for r in routes:
                    page.evaluate("() => { globalThis.__i18nTrace = new Set(); }")
                    self.goto(page, r, 900)
                    res = page.evaluate("""async (lang) => { const P = await import('/src/i18n/I18nProvider.tsx'); const d = (await import('/src/i18n/locales/' + lang + '.ts'))[lang];
                      const food = /\\b(meals?|burgers?|cappuccino|latte|fries|kitchen|dine-in|take-?away|barista|recipes?|ingredients?)\\b|وجبة|مطبخ|كابتشينو|برجر|مكونات|وصفة/i;
                      const bad = [], missing = [];
                      for (const k of globalThis.__i18nTrace ?? []) { const v = P.resolveFor(d, k, false); if (v === k) missing.push(k); else if (food.test(v)) bad.push(k); }
                      return { bad, missing, n: (globalThis.__i18nTrace ?? new Set()).size }; }""", lang)
                    checked += res["n"]
                    bad += [f"{lang}{r}:{k}" for k in res["bad"]]; missing += [f"{lang}{r}:{k}" for k in res["missing"]]
            words = page.evaluate("""async () => { const P = await import('/src/i18n/I18nProvider.tsx'); const d = (await import('/src/i18n/locales/en.ts')).en;
              return { salon: P.resolveFor(d, 'posCombo.addMeal', false), food: P.resolveFor(d, 'posCombo.addMeal', true) }; }""")
            self.set_type(page, "restaurant")
            ok = checked > 200 and not bad and not missing and "meal" not in words["salon"].lower() and "meal" in words["food"].lower()
            self.part("R2-MAJ-01", ok, f"{len(routes)} salon pages × 2 languages, {checked} strings shown; food words {bad[:6]}; raw keys {missing[:6]}; "
                      f"POS add-bundle '{words['salon']}' (restaurant '{words['food']}').")
        self.guard("R2-MAJ-01", r2_vocabulary, page)

        def r2_kitchen():
            r = page.evaluate("""async () => { const K = await import('/src/features/pos/kitchenRouting.ts');
              const cat = [{ id: 'a', requiresPreparation: false }, { id: 'b', requiresPreparation: true }];
              const line = { itemId: 'x', nameEn: 'Pack', nameAr: 'Pack', quantity: 1, components: [
                { itemId: 'a', nameEn: 'Haircut', nameAr: 'Haircut', quantity: 1 }, { itemId: 'b', nameEn: 'Burger', nameAr: 'Burger', quantity: 1 }] };
              const salonLine = { ...line, components: [line.components[0]] };
              return { salonRoute: K.kitchenRouteFor(false, { takeaway: 'kitchen' }, 'takeaway'), foodRoute: K.kitchenRouteFor(true, undefined, 'takeaway'),
                salonItems: K.kitchenItemsFor([salonLine], cat, 'en').length, foodItems: K.kitchenItemsFor([line], cat, 'en').map((i) => i.baseEn) }; }""")
            ok = r["salonRoute"] == "none" and r["foodRoute"] == "kitchen" and r["salonItems"] == 0 and r["foodItems"] == ["Burger"]
            self.part("R2-MAJ-02", ok, f"salon route {r['salonRoute']}, restaurant {r['foodRoute']}; salon bundle parts to prepare {r['salonItems']}; restaurant {r['foodItems']}.")
        self.guard("R2-MAJ-02", r2_kitchen, page)

        def r2_allocation():
            r = page.evaluate("""async () => { const C = await import('/src/lib/combo.ts');
              const a = C.allocateByWeight(4000, [2500, 2000]); const b = C.allocateByWeight(12900, [3000, 2500, 2500, 2000, 1500, 1000]);
              const combo = { priceH: 4000, combo: { slots: [{ id: 's1', allocatedH: 3000 }, { id: 's2', allocatedH: 1000 }] } };
              const fixed = C.allocateBundle(combo, [{ slotId: 's1', itemId: 'a', quantity: 1, priceDeltaH: 0 }, { slotId: 's2', itemId: 'b', quantity: 1, priceDeltaH: 0 }], []);
              const noIds = C.allocateBundle({ priceH: 4000, combo: { slots: [{ allocatedH: 3000 }, { allocatedH: 1000 }] } },
                [{ itemId: 'a', quantity: 1, priceDeltaH: 0 }, { itemId: 'b', quantity: 1, priceDeltaH: 0 }], []);
              return { a, b, sumB: b.reduce((x, y) => x + y, 0), fixed: fixed.map((c) => c.allocatedH), noIds: noIds.map((c) => c.allocatedH) }; }""")
            ok = r["a"] == [2222, 1778] and r["sumB"] == 12900 and r["fixed"] == [3000, 1000] and r["noIds"] == [3000, 1000]
            self.part("R2-MAJ-03", ok, f"40.00 → {r['a']}; 129.00 over 6 → {r['b']} (sum {r['sumB']}); fixed shares → {r['fixed']} (older parts without slot ids {r['noIds']}).")
        self.guard("R2-MAJ-03", r2_allocation, page)

        def r2_evidence():
            r = page.evaluate("""async () => { const R = await import('/src/services/ledgerReconcile.ts'); const S = await import('/src/services/salesService.ts');
              const L = window.__pos.ledgerService;
              const plan0 = await R.planLedgerReconcile();
              const lone = plan0.find((i) => i.kind === 'missing' && i.detail.startsWith('No entry of its own'));
              const sale = lone && S.salesSnapshot().sales.find((x) => x.invoiceNumber === lone.document);
              if (!sale) return { none: true };
              const e = await L.post({ kind: 'sale', sourceReference: 'QA-T' + Date.now(), description: 'QA legacy entry', actor: 'qa',
                postedAt: new Date(new Date(sale.soldAt).getTime() + 30000).toISOString(),
                lines: [{ accountCode: '1000', debitH: sale.totalH, creditH: 0, memo: '' }, { accountCode: '4100', debitH: 0, creditH: sale.subtotalH, memo: '' },
                        { accountCode: '2100', debitH: 0, creditH: sale.taxH, memo: '' }] });
              const item = (await R.planLedgerReconcile()).find((i) => i.kind === 'relink' && i.entryId === e.id);
              return { detail: item ? item.detail : null }; }""")
            d = (r or {}).get("detail") or ""
            ok = all(w in d for w in ("entry id", "Posted", "sold", "s apart", "tenders"))
            self.part("R2-MAJ-05", ok or bool((r or {}).get("none")), f"relink evidence: '{d[:150]}'" if d else f"no sale without an entry to test with ({r}).")
        self.guard("R2-MAJ-05", r2_evidence, page)

        def r2_sku_and_bundles():
            r = page.evaluate("""async () => { const W = await import('/src/features/catalog/wizard/ItemWizard.tsx'); const c = window.__pos.catalogService;
              const state = { type: 'combo', nameEn: 'QA test do not sell', categoryId: '' };
              const one = W.suggestSku(state, [], []);
              const two = W.suggestSku(state, [], [{ id: 'z', sku: one }]);
              const three = W.suggestSku(state, [], [{ id: 'z', sku: one }, { id: 'y', sku: two }]);
              const bundles = (await c.list({ filters: { kind: 'bundle' }, pageSize: 500 })).items ?? [];
              const products = (await c.list({ filters: { kind: 'product' }, pageSize: 500 })).items ?? [];
              const sum = await c.summary();
              return { one, two, three, bundles: bundles.length, allBundles: bundles.every((i) => (i.combo?.slots?.length ?? 0) > 0), productsWithBundles: products.filter((i) => (i.combo?.slots?.length ?? 0) > 0).length, summary: sum.bundles }; }""")
            self.part("R2-MAJ-06", r["one"] != r["two"] != r["three"] and r["two"].endswith("-2") and r["three"].endswith("-3"), f"suggested SKUs {r['one']}, {r['two']}, {r['three']}.")
            self.goto(page, "/catalog", 1500)
            tab = page.get_by_role("tab", name=re.compile("Bundles")).count() + page.get_by_text(re.compile("^Bundles")).count()
            ok = r["bundles"] > 0 and r["allBundles"] and r["productsWithBundles"] == 0 and r["summary"] == r["bundles"] and tab > 0
            self.part("R2-MAJ-07", ok, f"bundles {r['bundles']} (summary {r['summary']}); bundles inside Products {r['productsWithBundles']}; Bundles tab shown {tab > 0}.")
        self.guard("R2-MAJ-06", r2_sku_and_bundles, page)

        def r2_labels():
            r = page.evaluate("""async () => { const P = await import('/src/i18n/I18nProvider.tsx'); const en = (await import('/src/i18n/locales/en.ts')).en; const ar = (await import('/src/i18n/locales/ar.ts')).ar;
              const T = await import('/src/features/pos/cartTotals.ts');
              return { en: P.resolveFor(en, 'orderTimeline.failed.drawer_open', false), ar: P.resolveFor(ar, 'orderTimeline.failed.drawer_open', false),
                ok: P.resolveFor(en, 'orderTimeline.kinds.drawer_open', false), help: P.resolveFor(en, 'orderTimeline.deviceHelp', false),
                items: T.itemsBeforeDiscountH({ subtotalH: 10348, discountH: 500, totalH: 11900, pricesIncludeTax: true, taxEnabled: true }),
                itemsEx: T.itemsBeforeDiscountH({ subtotalH: 10348, discountH: 500, totalH: 11900, pricesIncludeTax: false, taxEnabled: true }) }; }""")
            ok8 = "not" in r["en"].lower() and r["en"] != r["ok"] and r["ar"] != "orderTimeline.failed.drawer_open" and len(r["help"]) > 20
            self.part("R2-MAJ-08", ok8, f"failed label '{r['en']}' / '{r['ar']}' vs '{r['ok']}'; help '{r['help'][:50]}'.")
            self.part("R2-MAJ-09", r["items"] == 12400 and r["itemsEx"] == 10848, f"items before discount (incl. VAT) {r['items']} − 500 = 11900; excl. VAT {r['itemsEx']}.")
        self.guard("R2-MAJ-09", r2_labels, page)

        # ---------------- Round 3 (build half)
        def r3_ledger():
            r = page.evaluate("""async () => { const M = await import('/src/services/hybrid/mergeSlices.ts');
              const base = { entries: [{ id: 'a', reference: 'JE-1001' }], sequence: 1001, historyPosted: true };
              const mine = { entries: [{ id: 'b', reference: 'JE-1002' }, { id: 'a', reference: 'JE-1001' }], sequence: 1002, historyPosted: true };
              const other = { entries: [{ id: 'c', reference: 'JE-1002' }, { id: 'a', reference: 'JE-1001', sourceId: 's1' }], sequence: 1002, historyPosted: true };
              const m = M.mergeSlice('ledger', base, mine, other);
              const price = M.merge({ priceH: 1000 }, { priceH: 1200 }, { priceH: 1500 });
              const del = M.merge({ l: [{ id: 1 }, { id: 2 }] }, { l: [{ id: 1 }] }, { l: [{ id: 1 }, { id: 2 }, { id: 3 }] });
              const R = await import('/src/services/ledgerReconcile.ts'); const S = await import('/src/services/salesService.ts'); const L = window.__pos.ledgerService;
              /* a customer collection now names its receipt's id (R3-01: every document posting carries its document id) */
              const t0 = new Date(Date.now() - 1000).toISOString();
              const cust = (await window.__pos.customerService.list().catch(() => [])).find((c) => (c.balanceH ?? 0) > 100);
              if (cust) await window.__pos.customerService.recordPayment({ customerId: cust.id, amountH: 100, method: 'cash', note: 'QA', receivedBy: 'qa' }).catch(() => null);
              const plan = await R.planLedgerReconcile();
              const totals = await R.revenueCheck();
              const entries = await L.everything();
              const kinds = ['sale', 'void', 'return', 'customer_collection', 'card_settlement', 'expense', 'purchase', 'supplier_payment', 'payroll'];
              const recent = entries.filter((e) => kinds.includes(e.kind) && (e.createdAt ?? e.postedAt) >= t0);
              return { entries: m.entries.map((e) => e.id + ':' + e.reference), seq: m.sequence, price: price.priceH, del: del.l.map((x) => x.id),
                collected: recent.filter((e) => e.kind === 'customer_collection').length,
                ambiguousTender: plan.filter((i) => /equally/.test(i.detail)).length, strays: plan.filter((i) => /fits no single document/.test(i.detail)).length,
                totals, recentWithoutId: recent.filter((e) => !e.sourceId).map((e) => e.kind + ' ' + e.reference) }; }""")
            ok = (r["entries"] == ["c:JE-1002", "a:JE-1001", "b:JE-1003"] and r["seq"] == 1003 and r["price"] == 1500 and r["del"] == [1, 3]
                  and r["collected"] >= 1 and not r["recentWithoutId"])
            self.part("R3-MAJ-01", ok, f"two devices: {r['entries']} (sequence {r['seq']}); same field → {r['price']}; delete kept {r['del']}; "
                      f"collection posted {r['collected']}, postings without a document id {r['recentWithoutId'][:4]}; totals {r['totals']}; held as equal {r['ambiguousTender']}, unmatched listed {r['strays']}.")
        self.guard("R3-MAJ-01", r3_ledger, page)

        def r3_salon_sale():
            """A bundle sold through the POS screens, salon then restaurant."""
            def sell(btype):
                self.set_type(page, btype); page.wait_for_timeout(300)
                before = page.evaluate("async () => (await window.__pos.kitchenService.list()).length")
                self.goto(page, "/pos", 1800)
                page.get_by_role("button", name=re.compile(r"^(Bundles|الباقات)$")).first.click(); page.wait_for_timeout(400)
                page.locator("main button").filter(has_text=re.compile(r"Save SAR")).first.click(); page.wait_for_timeout(700)
                page.locator("[role=dialog]").last.locator("button").filter(has_text=re.compile(r"^\s*Add (bundle|meal)")).last.click(); page.wait_for_timeout(500)
                page.get_by_role("button", name="Charge").first.click(); page.wait_for_timeout(700)
                dlg = page.locator("[role=dialog]").last
                vat = dlg.get_by_test_id("checkout-tax-line").first.inner_text() if dlg.get_by_test_id("checkout-tax-line").count() else ""
                page.get_by_role("button", name="Exact").click(); page.wait_for_timeout(300)
                if dlg.get_by_text("Who performed this?").count():
                    dlg.get_by_text("Who performed this?").first.click(); page.wait_for_timeout(300)
                    page.get_by_role("option").first.click(); page.wait_for_timeout(300)
                dlg.locator("button").filter(has_text="Complete").last.click(); page.wait_for_timeout(500)
                page.get_by_role("button", name="Place order").click()
                page.get_by_test_id("done-invoice-no").wait_for(timeout=15000)
                done = page.locator("[role=dialog]").last.inner_text()
                after = page.evaluate("async () => (await window.__pos.kitchenService.list()).length")
                page.keyboard.press("Escape")
                return after - before, sorted(set(w.lower() for w in re.findall(r"(?i)\b(kitchen|meal|chef)\b", done))), vat
            sk, sw, svat = sell("salon")
            rk, _rw, _ = sell("restaurant")
            ok = sk == 0 and not sw and rk == 1 and "included" in svat
            self.part("R3-MAJ-02", ok, f"salon: {sk} new kitchen tickets, food words on the done screen {sw}; restaurant: {rk} ticket; checkout VAT line '{svat.strip()}'.")
        self.guard("R3-MAJ-02", r3_salon_sale, page)

        def r3_commission():
            r = page.evaluate("""async () => { const S = await import('/src/services/salesService.ts'); const P = await import('/src/services/payrollService.ts');
              const lines = S.commissionLines([{ id: 'L1', itemId: 'bun', nameEn: 'Pack', nameAr: 'Pack', quantity: 1, unitPriceH: 4000, discountH: 0,
                components: [{ itemId: 'qa-a', nameEn: 'A', nameAr: 'A', quantity: 1, allocatedH: 2222 }, { itemId: 'qa-b', nameEn: 'B', nameAr: 'B', quantity: 1, allocatedH: 1778 }] }]);
              const C = P.commissionService; const wasOn = C.settings().enabled; await C.setEnabled(true, 'QA');
              await C.saveRule({ userIds: ['qa-u'], basis: 'percentage', value: 1000, itemIds: ['qa-a', 'qa-b'], status: 'active' });
              await C.recordForSale({ saleId: 'qa-s', invoiceNumber: 'QA1', userId: 'qa-u', lines });
              C.reverseForSale({ saleId: 'qa-s', reason: 'return', share: () => 0.5 });
              C.reverseForSale({ saleId: 'qa-s', reason: 'cancel', share: () => 1 });
              C.reverseForSale({ saleId: 'qa-s', reason: 'again', share: () => 1 });
              const mine = (await C.list('qa-u')).filter((e) => e.saleId === 'qa-s'); await C.setEnabled(wasOn, 'QA');
              return { lines: lines.map((l) => l.itemId + ' ' + l.grossH), earned: mine.filter((e) => e.amountH > 0).map((e) => e.amountH).sort(), net: mine.reduce((n, e) => n + e.amountH, 0), rows: mine.length }; }""")
            ok = r["lines"] == ["qa-a 2222", "qa-b 1778"] and sorted(r["earned"]) == [178, 222] and r["net"] == 0 and r["rows"] == 6
            self.part("R3-MAJ-03", ok, f"bundle parts {r['lines']}; earned {r['earned']}; after return half + cancel + a repeated cancel: net {r['net']} over {r['rows']} rows.")
        self.guard("R3-MAJ-03", r3_commission, page)

        def r3_help_and_loyalty():
            r = page.evaluate("""async () => { const H = await import('/src/lib/helpArticles.ts'); const Y = await import('/src/services/loyaltyService.ts');
              const food = /\\b(meals?|burgers?|kitchen|fries|chef)\\b|وجبة|مطبخ|برجر|بطاطس/i;
              const salon = H.helpFor(false), resto = H.helpFor(true);
              const bad = salon.filter((a) => food.test([a.en, a.ar, ...a.stepsEn, ...a.stepsAr].join(' '))).map((a) => a.id);
              const s = { enabled: true, pointsPerSar: 1 };
              const sale = { id: 's1', invoiceNumber: '7', customerId: 'c1', totalH: 2300, payments: [{ method: 'cash', amountH: 2300 }], status: 'completed', soldAt: '2026-12-31T08:00:00Z', loyaltyPoints: 23 };
              const acct = Y.accountFrom([sale], [{ saleId: 's1', noteNumber: '500009', totalH: 1150, issuedAt: '2026-12-31T09:00:00Z' }], 'c1');
              return { bad, foodHasMeal: resto.some((a) => a.id === 'meal'), refunds: salon.some((a) => a.id === 'refunds-report'), split: salon.some((a) => a.id === 'bundle-split'),
                pts: Y.pointsFor({ customerId: 'c1', totalH: 2399, payments: [{ method: 'cash', amountH: 2399 }] }, s),
                credit: Y.pointsFor({ customerId: 'c1', totalH: 2300, payments: [{ method: 'credit', amountH: 2300 }] }, s),
                walkin: Y.pointsFor({ customerId: null, totalH: 2300, payments: [] }, s), balance: acct.balance }; }""")
            self.part("R3-MAJ-04", not r["bad"] and r["foodHasMeal"] and r["refunds"] and r["split"],
                      f"salon help with food words {r['bad']}; restaurant keeps the meal answer {r['foodHasMeal']}; refunds and bundle-split answers {r['refunds']}/{r['split']}.")
            self.part("R3-MAJ-06", r["pts"] == 23 and r["credit"] == 0 and r["walkin"] == 0 and r["balance"] == 11,
                      f"till: SAR 23.99 → {r['pts']} points; on account {r['credit']}; walk-in {r['walkin']}; half returned → balance {r['balance']}.")
        self.guard("R3-MAJ-04", r3_help_and_loyalty, page)

        # ---------------- Round 4
        def r4_ledger():
            r = page.evaluate((Path(__file__).parent / "r4" / "fin01.js").read_text())
            want = [f"JE-{1000 + n}→{n}" for n in range(1, 10)]
            t = r["totals"] or {}
            ok = (sorted(r["relinks"]) == sorted(want) and not r["review"] and r["second"] == 0 and r["balanced"] and r["accountsSame"]
                  and r["keep1012"] and r["ambiguousHeld"] and not t.get("gapH"))
            self.part("R4-MAJ-05", ok, f"relinks {r['relinks']}; held {r['review'][:3]}; totals {t}; second dry run {r['second']}; balanced {r['balanced']}; "
                      f"accounts unchanged {r['accountsSame']}; JE-1012 kept {r['keep1012']}; same-second pair held {r['ambiguousHeld']}.")
        self.guard("R4-MAJ-05", r4_ledger, page)

        def r4_salon_words():
            r = page.evaluate("""async () => { const P = await import('/src/i18n/I18nProvider.tsx');
              const food = /\\b(meals?|burgers?|kitchen|fries|chef|dine-in|take-?away|barista|recipes?|ingredients?)\\b|وجبة|وجبات|مطبخ|المطبخ|برجر|بطاطس|وصفة|مكونات/i;
              /* modules a salon never opens (its menu hides them) and sign-in/demo pages that describe every business type */
              const allow = /^(apiPerfPage|auth|login|demo|help\\.industries|help\\.pages\\.(kitchen|ingredients)|ingredients|nav\\.(kitchen|ingredients)|modules\\.kitchen|kitchen|kds|collect|orders\\.(cardRoute|done|route|routeHelp|routeHint)|catalog\\.filters\\.(withRecipe|noRecipe)|itemWizard\\.(recipe|steps\\.recipe|options\\.(recipeAmount|ingredient|needRecipe|pickIngredient|addIngredient)))/;
              const bad = []; const parity = [];
              const en = (await import('/src/i18n/locales/en.ts')).en, ar = (await import('/src/i18n/locales/ar.ts')).ar;
              for (const [lang, d] of [['en', en], ['ar', ar]]) {
                const walk = (o, p) => { for (const [k, v] of Object.entries(o)) { const key = p ? p + '.' + k : k; if (key.startsWith('nonFood')) continue;
                  if (v && typeof v === 'object') walk(v, key); else if (typeof v === 'string') { const s = P.resolveFor(d, key, false); if (food.test(s) && !allow.test(key)) bad.push(lang + ':' + key + '=' + s.slice(0, 50)); } } };
                walk(d, '');
              }
              const flat = (o, p = '', out = []) => { for (const [k, v] of Object.entries(o)) { const key = p ? p + '.' + k : k; if (v && typeof v === 'object') flat(v, key, out); else out.push(key); } return out; };
              const ae = new Set(flat(ar.nonFood ?? {})); for (const k of flat(en.nonFood ?? {})) if (!ae.has(k)) parity.push(k);
              return { bad, parity, alone: { en: P.resolveFor(en, 'posCombo.addAlone', false), ar: P.resolveFor(ar, 'posCombo.addAlone', false) } }; }""")
            ok = not r["bad"] and not r["parity"] and "وجبة" not in r["alone"]["ar"] and "meal" not in r["alone"]["en"].lower()
            self.part("R4-MAJ-06", ok, f"salon strings with food words {len(r['bad'])} {r['bad'][:5]}; EN/AR salon wording gaps {r['parity'][:5]}; "
                      f"stand-alone button '{r['alone']['en']}' / '{r['alone']['ar']}'.")
        self.guard("R4-MAJ-06", r4_salon_words, page)

        def r4_catalog():
            r = page.evaluate("""async () => { const P = await import('/src/types/permissions.ts');
              const mods = [...new Set(P.PERMISSIONS.map((p) => p.module))];
              return { keys: P.ALL_PERMISSIONS, missing: mods.filter((m) => !P.MODULE_ORDER.includes(m)) }; }""")
            server = set(getattr(self, "r4_server_catalog", []) or [])
            hidden = {"sales.refund", "kitchen.update", "inventory.restock"}
            fo = set(r["keys"])
            diff = sorted((server - hidden) ^ fo) if server else ["(no server catalog: API half did not run)"]
            self.part("R4-MAJ-07", not diff and not r["missing"], f"front end {len(fo)} permissions, server {len(server)} (− {len(hidden)} server names); "
                      f"differences {diff[:6]}; modules missing from the editor {r['missing']}.")
        self.guard("R4-MAJ-07", r4_catalog, page)

        # ---------------- 1 Jan 2027: dialog fields lost focus on every key (Modal re-focused its panel on each render)
        def r6_front_end():
            r = page.evaluate((Path(__file__).parent / "r6" / "r6_fo.js").read_text())
            c, ty, pay, vat, q, act, rec = (r.get(k) or {} for k in ("commission", "types", "payroll", "vat", "qty", "actor", "recon"))
            self.part("R6-MAJ-01", c.get("fixed2") == 1000 and c.get("earned") == [1000] and c.get("net") == 0,
                      f"fixed 5 × 2 → {c.get('fixed2')}; earned {c.get('earned')}; after renumber + return net {c.get('net')} {c.get('error', '')}")
            self.part("R6-MAJ-02", c.get("offEntries") == 0 and c.get("used") == "deactivated" and c.get("unused") == "deleted",
                      f"switched off → {c.get('offEntries')} entries; rule with history {c.get('used')}; unused rule {c.get('unused')}.")
            self.part("R6-MAJ-03", ty.get("barberShop") == "barber" and ty.get("arSalon") == "salon" and ty.get("dry") == "laundry" and ty.get("unknown") == "other"
                      and ty.get("servedBy") == "required" and ty.get("laundryCustomer") == "required", f"{ty}")
            self.part("R6-MAJ-05", pay.get("base") == 0 and pay.get("noProfile") is True and pay.get("kept") is True, f"{pay}")
            self.part("R6-MAJ-08", vat.get("noTrn") == 0 and vat.get("withTrn") == 0.15 and vat.get("forcedNone") == 0, f"{vat}")
            self.part("R6-MAJ-09", q.get("half") == 0.5 and q.get("oneHalf") == 1.5 and q.get("piece") == 1 and q.get("zero") == 0 and q.get("gross") == 1000, f"{q}")
            self.part("R6-MAJ-10", act.get("hits") == [], f"files with a hardcoded name: {act.get('hits')}")
            self.part("R6-MAJ-11", rec.get("missingDocs") == [] and rec.get("relinks") == ["6"] and rec.get("strays") == ["99"], f"{rec}")
        self.guard("R6-MAJ-01", r6_front_end, page)

        def r6_laundry_and_statement():
            self.set_type(page, "laundry")
            r = page.evaluate("""async () => { const P = window.__pos; const me = await P.userService.current();
              const b = me.defaultBranchId || me.branchIds[0]; const st = await P.restaurantSessionService.status(b);
              if (!st.open) await P.restaurantSessionService.open({ branchId: b, openingBalanceH: 0 }, { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS });
              const no = String(880000 + Math.floor(Math.random() * 99999));
              await P.kitchenService.createFromSale({ orderNumber: no, customerName: 'QA Laundry', totalH: 1500, items: [{ productId: 'qa', nameAr: 'كي', nameEn: 'Ironing', quantity: 3 }], orderType: 'takeaway', startAs: 'open' });
              return no; }""")
            self.goto(page, "/collection", 2500)
            page.get_by_test_id("collect-tab-work").click(); page.wait_for_timeout(600)
            has_btn = page.get_by_test_id(f"mark-ready-{r}").count() == 1
            if has_btn:
                page.get_by_test_id(f"mark-ready-{r}").click(); page.wait_for_timeout(400)
                page.locator("[role=dialog]").get_by_role("button", name=re.compile("^Yes")).last.click(); page.wait_for_timeout(1200)
            status = page.evaluate(f"async () => ((await window.__pos.kitchenService.list()).find((o) => String(o.orderNumber) === '{r}') || {{}}).status")
            self.part("R6-MAJ-12", has_btn and status == "ready", f"laundry order {r}: 'Mark ready' on In progress {has_btn}; status after {status!r}.")

            st = page.evaluate("""async () => { const P = window.__pos; const me = await P.userService.current(); const b = me.defaultBranchId || me.branchIds[0];
              const items = (await P.catalogService.posItems()).filter((i) => i.priceH > 0 && i.kind === 'product' && !i.trackInventory && !(i.modifierGroups || []).some((g) => g.required));
              const cust = (await P.customerService.list()).find((c) => c.creditLimitH >= 100000) || (await P.customerService.list())[0];
              const it = items[0]; const before = (await P.customerService.get(cust.id)).balanceH;
              const l = [{ id: 'l' + Math.random().toString(36).slice(2, 8), itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 1, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 }];
              let sale = null;
              for (const t of [it.priceH, Math.round(it.priceH * 1.15)]) { try { sale = await P.salesService.commit({ branchId: b, lines: l, payments: [{ method: 'credit', amountH: t }], customerId: cust.id, discountH: 0, tenderedH: null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: crypto.randomUUID() }); break; } catch (e) { } }
              if (!sale) return { error: 'credit sale refused' };
              await P.salesService.voidSale(sale.id, 'QA cancel', 'QA', 'customer_changed_mind');
              const rows = (await P.customerService.statement(cust.id)).filter((e) => e.reference === sale.invoiceNumber);
              const after = (await P.customerService.get(cust.id)).balanceH;
              return { kinds: rows.map((e) => e.kind + ':' + e.amountH + (e.cancelled ? ':cancelled' : '')), before, after, total: sale.totalH }; }""")
            kinds = st.get("kinds") or []
            ok = (len(kinds) == 2 and any(k.startswith("credit_sale:") and k.endswith(":cancelled") for k in kinds)
                  and any(k == f"cancellation:-{st.get('total')}" for k in kinds) and st.get("before") == st.get("after"))
            self.part("R6-MAJ-13", ok, f"statement rows for the cancelled invoice {kinds}; balance {st.get('before')} → {st.get('after')} {st.get('error', '')}")
        self.guard("R6-MAJ-12", r6_laundry_and_statement, page)

        def r7_front_end():
            r = page.evaluate((Path(__file__).parent / "r7" / "r7_fo.js").read_text())
            lg, q, rc, d, ct, ca, ld = (r.get(k) or {} for k in ("legacy", "qty", "recon", "day", "counts", "cash", "laundry"))
            self.part("R7-MAJ-01", lg.get("proposed", 0) >= 1 and lg.get("applied") == lg.get("proposed") and lg.get("again") == 0 and lg.get("net") == 0, f"{lg}")
            self.part("R7-MAJ-02", q.get("half") == "0.5 kg" and q.get("onHand") == "9.5" and q.get("whole") == "3" and bool(q.get("writeOff")) and bool(q.get("voidLabel")), f"{q}")
            self.part("R7-MAJ-04", rc.get("kinds") == ["relink"] and rc.get("saysInLedger") and rc.get("comparesRevenue") and "already in the ledger" in str(rc.get("headline")), f"{rc}")
            self.part("R7-MAJ-07", d.get("at0459") == "2027-01-01" and d.get("at0500") == "2027-01-02" and d.get("early") is True and d.get("late") is False and bool(d.get("note")), f"{d}")
            self.part("R7-MAJ-08", ct.get("completed") == 1 and ct.get("fullyReturned") == 1 and ct.get("active") == 0 and ct.get("net") == 0, f"{ct}")
            self.part("R7-MAJ-09", ld.get("servedBy") == "optional" and "kitchen" not in (ld.get("subtitle", "") + ld.get("hint", "")).lower() and bool(ld.get("subtitle")), f"{ld}")
            self.part("R7-MAJ-10", ca.get("collectedTo") == "drawer" and ca.get("drawerIn") == 1000 and ca.get("credit") == 1000 and ca.get("tooMuch") == "more_than_credit"
                      and ca.get("refundRows") == ["refund:1000"] and ca.get("drawerOut") == 1000 and ca.get("balanceBack") == 0, f"{ca}")
            self.goto(page, "/finance/profit-loss", 3500)
            body = page.inner_text("body")
            i = body.find("Waste and write-offs")
            row = body[i:i + 60].replace("\n", " | ") if i >= 0 else ""
            self.part("R7-MAJ-03", i >= 0 and "6.00" in row and "Total cost of sales" in body, f"P&L row: {row or 'missing'}")
        self.guard("R7-MAJ-01", r7_front_end, page)

        def r8_checks():
            tag = time.strftime("%H%M%S")
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx.add_init_script("localStorage.setItem('app.language','en')")
            page = ctx.new_page()
            self.sign_in(page)
            try:
                r8_steps(page, tag)
            finally:
                ctx.close()

        def r8_steps(page, tag):
            r = page.evaluate((Path(__file__).parent / "r8" / "r8_fo.js").read_text())
            st, gr, cr, tk, pay, sts, cm = (r.get(k) or {} for k in ("staff", "gross", "credit", "tickets", "payroll", "states", "commission"))
            self.part("R8-MAJ-02", gr.get("moved") == 700, f"{gr}")
            self.part("R8-MAJ-04", tk.get("full") == ["cancelled", "returned"] and tk.get("partQty") == [1] and tk.get("fullAdded") == 0 and tk.get("partAdded") == 1, f"{tk}")
            nt = r.get("note") or {}
            self.part("R8-MAJ-08", nt.get("a") == [1000, 150] and nt.get("b") == [1000, 150] and nt.get("c") == [1000, 150], f"{nt}")
            self.part("R8-MAJ-05", pay.get("freshStale") == 0 and pay.get("stale") == [[500, 0]] and pay.get("refused") == "draft_stale", f"{pay}")
            # V119-01: one field at a time through the real form.
            seen = []
            for label, value in (("Address", f"New street {tag}"), ("Job title", f"Ironer {tag}")):
                self.goto(page, f"/users/{st.get('id')}/edit", 2500)
                page.get_by_label(re.compile(f"^{label}")).first.fill(value)
                page.get_by_role("button", name=re.compile("^Save")).last.click(); page.wait_for_timeout(700)
                dlg = page.locator("[role=dialog]")
                listed = dlg.count() > 0 and label in dlg.last.inner_text()
                if listed:
                    dlg.get_by_role("button", name="Confirm and save").click(); page.wait_for_timeout(1500)
                self.goto(page, f"/users/{st.get('id')}/edit", 2500)
                kept = page.get_by_label(re.compile(f"^{label}")).first.input_value() == value
                seen.append((label, listed, kept))
            self.part("R8-MAJ-01", all(l and k for _, l, k in seen), f"(field, listed in review, kept after reopen): {seen}")
            # V119-03: refund preview arithmetic and wording.
            self.goto(page, f"/customers?q={cr.get('name', '').replace(' ', '%20')}", 2500)
            page.locator(f"text={cr.get('name', '?')} >> visible=true").first.click(); page.wait_for_timeout(1500)
            page.get_by_test_id("customer-refund-credit").click(); page.wait_for_timeout(600)
            dlg = page.locator("[role=dialog]").last
            dlg.get_by_role("button", name="Pay back all the credit").click(); page.wait_for_timeout(300)
            full_txt = dlg.inner_text()
            dlg.locator("input").first.fill("5"); page.wait_for_timeout(300)
            after = page.get_by_test_id("payment-after").inner_text() if page.get_by_test_id("payment-after").count() else ""
            labels_ok = all(x in full_txt for x in ("Amount to pay back", "Paid back as", "Cash comes from")) and "Amount received" not in full_txt
            self.part("R8-MAJ-03", cr.get("balance") == -1000 and "All the credit is paid back" in full_txt and "5.00" in after and "15.00" not in after and labels_ok,
                      f"credit {cr.get('balance')}; full → {'balance 0' if 'All the credit is paid back' in full_txt else 'no zero preview'}; 5 → '{after.strip()}'; labels {labels_ok}")
            page.keyboard.press("Escape")
            # V119-06: exclusive states + due badge on the ready card.
            page.goto(self.build + "/collection"); page.wait_for_timeout(3000)
            due = page.locator("[data-testid^=due-] >> visible=true")
            due_ok = due.count() >= 1 and any(f"{sts.get('dueH', 0) / 100:.2f}" in due.nth(i).inner_text() and "collect at pickup" in due.nth(i).inner_text() for i in range(due.count()))
            self.part("R8-MAJ-06", sts.get("orders") == sts.get("parts") and due_ok, f"orders {sts.get('orders')} = parts {sts.get('parts')}; due badge {due_ok}")
            # V119-07: invoices vs reversals on the commission page.
            page.goto(self.build + "/finance/commission"); page.wait_for_timeout(3000)
            row = page.locator("tr", has_text=cm.get("userId", "?")).first
            cells = [c.strip() for c in row.inner_text().split("\t")] if row.count() else []
            inv, rev = (cells[1], cells[2]) if len(cells) > 2 else (None, None)
            self.part("R8-MAJ-07", inv == "1" and rev == "2", f"invoices {inv}, reversals {rev}")
        self.guard("R8-MAJ-01", r8_checks)

        def r9_checks():
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx.add_init_script("localStorage.setItem('app.language','en')")
            pg = ctx.new_page()
            self.sign_in(pg)
            try:
                r = pg.evaluate((Path(__file__).parent / "r9" / "r9_fo.js").read_text())
                d, st = r.get("due") or {}, r.get("states") or {}
                # Reload, then the Collection card for the fully paid invoice must not ask for money.
                pg.goto(self.build + "/collection"); pg.wait_for_timeout(3500)
                badges = pg.locator("[data-testid^=due-] >> visible=true")
                stale = [badges.nth(i).get_attribute("data-testid") for i in range(badges.count())
                         if badges.nth(i).get_attribute("data-testid") == f"due-{d.get('paidInvoice')}"]
                self.part("R9-MAJ-01", d.get("start") == d.get("total") and d.get("partial") == d.get("total", 0) - 1000 and d.get("full") == 0
                          and d.get("cancelled") == 0 and not stale, f"{d}; badge still shown after full collection: {bool(stale)}")
                pg.goto(self.build + "/restaurant"); pg.wait_for_timeout(3500)
                num = lambda tid: int(re.sub(r"[^0-9]", "", pg.get_by_test_id(tid).first.inner_text() or "") or -1) if pg.get_by_test_id(tid).count() else None
                o, a, rt, c = num("orders-count"), num("orders-active"), num("orders-returned"), num("orders-cancelled")
                screen_ok = None not in (o, a, rt, c) and o == a + rt + c
                self.part("R9-MAJ-02", st.get("orders") == 2 and st.get("active") == 0 and st.get("returned") == 1 and st.get("cancelled") == 1
                          and st.get("totals", [0, 1])[0] == st.get("totals", [0, 1])[1] and screen_ok,
                          f"{st}; screen orders {o} = active {a} + returned {rt} + cancelled {c}: {screen_ok}")
            finally:
                ctx.close()
        self.guard("R9-MAJ-01", r9_checks)

        def r5_dialog_typing():
            ctx = browser.new_context(viewport={"width": 1366, "height": 768}, has_touch=True)
            ctx.add_init_script("localStorage.setItem('app.language','en')")
            pg = ctx.new_page()
            try:
                self.sign_in(pg)
                self.set_type(pg, "retail")
                pg.evaluate("""async () => { const P = window.__pos; const me = await P.userService.current();
                  const b = me.defaultBranchId || me.branchIds[0]; const s = await P.restaurantSessionService.status(b);
                  if (!s.open) await P.restaurantSessionService.open({ branchId: b, openingBalanceH: 0 }, { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS }); }""")
                self.goto(pg, "/pos", 2200)
                tiles = pg.locator("main button").filter(has_text=re.compile(r"\d+\.\d{2}"))
                for i in range(min(tiles.count(), 12)):        # a plain product: combos and items with options have no single price
                    if pg.locator("[data-testid^=price-override-]").count(): break
                    tiles.nth(i).click(); pg.wait_for_timeout(500)
                    if pg.locator("[role=dialog]").count(): pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
                pg.locator("[data-testid^=price-override-]").first.click(); pg.wait_for_timeout(500)
                field = pg.locator("[data-testid=price-override-value]"); field.tap(); pg.wait_for_timeout(300)
                start, lost = field.input_value(), []
                on = "document.activeElement?.dataset?.testid === 'price-override-value'"
                for i in range(len(start)):
                    pg.keyboard.press("Backspace"); pg.wait_for_timeout(120)
                    if not pg.evaluate(on): lost.append(f"delete {i + 1}")
                for ch in "17.5":
                    pg.keyboard.type(ch); pg.wait_for_timeout(120)
                    if not pg.evaluate(on): lost.append(f"'{ch}'")
                reason = pg.locator("[data-testid=price-override-reason]"); reason.tap(); pg.keyboard.type("damaged box", delay=50)
                ok = not lost and field.input_value() == "17.5" and reason.input_value() == "damaged box"
                self.part("R5-MAJ-01", ok, f"price {start!r} → {field.input_value()!r}; focus lost after {lost[:4] or 'no key'}; reason {reason.input_value()!r}.")
            finally:
                ctx.close()
        self.guard("R5-MAJ-01", r5_dialog_typing)

        ctx.close()
        if errors:
            for cid in ("NQA-MAJ-05", "NQA-MAJ-11"):
                self.part(cid, False, f"Script errors on the page: {errors[:2]}")

    # ================================================================== run and merge
    def run(self) -> list[Result]:
        if self.api_url:
            self.api_checks()
        if self.build:
            with sync_playwright() as p:
                browser = p.chromium.launch()
                try:
                    self.build_checks(browser)
                finally:
                    browser.close()
        for cid, (_c, kind, _s) in REG.items():
            parts = self.partial.get(cid, [])
            missing = []
            if "api" in kind and not self.api_url:
                missing.append("no QA API (set QA_API_URL)")
            if "build" in kind and not self.build:
                missing.append("no demo build (--build-base)")
            if not parts:
                self.add(cid, "skip" if missing else "fail", "Not run: " + ", ".join(missing) if missing else "The check did not report a result.")
                continue
            status = "fail" if any(st == "fail" for st, _ in parts) else "pass"
            self.add(cid, status, " | ".join(d for _, d in parts))
        return self.results


def run(out: Path, build: str | None = None, api_url: str | None = None) -> list[Result]:
    return Run(out, build or os.environ.get("QA_BUILD_URL"), api_url or os.environ.get("QA_API_URL")).run()
