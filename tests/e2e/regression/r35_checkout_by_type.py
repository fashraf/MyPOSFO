"""
Checkout by business type (2026-12-28: a barber saw Dine-in / Takeaway / Delivery). Mock mode :5173, desktop.

01  Barber: no order-type cards; "Served by" required (Complete payment stays off until chosen); walk-in allowed.
02  Laundry: customer required: no walk-in tab, Complete payment off until a customer is chosen; a new customer is
    added right there with name and mobile (bad mobile refused) and put on the order.
03  Restaurant: Dine-in / Takeaway / Delivery as before.
04  Settings → Orders for a barber: says there are no order types; Served by fixed by Nazad.
05  Ayn's saved checkout wins over the recommendation (a barber with Takeaway + Delivery gets those two cards).
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}")); ok or fails.append(name)

def go(pg, path):
    pg.evaluate(f"() => {{ history.pushState({{}}, '', '{path}'); dispatchEvent(new PopStateEvent('popstate')); }}"); pg.wait_for_timeout(1500)

def as_type(pg, t, checkout=None):
    pg.evaluate("([t, c]) => window.__pos.menuConfigService.apply({ businessType: t, overrides: {}, checkout: c })", [t, checkout])
    pg.wait_for_timeout(300)

def open_checkout(pg, service=False):
    go(pg, "/pos")
    name = pg.evaluate("async (svc) => { const r = await window.__pos.catalogService.list(); const l = Array.isArray(r) ? r : (r.items ?? r.data ?? []);"
                       " if (svc) { const s = l.find((i) => i.kind === 'service' && i.status !== 'inactive' && !(i.modifierGroups || []).some((g) => g.required)); if (s) return s.nameEn; }"
                       " return (l.find((i) => /water/i.test(i.nameEn)) || l.find((i) => i.status !== 'inactive' && i.kind !== 'combo') || l[0]).nameEn; }", service)
    pg.get_by_role("button", name=re.compile(re.escape(name))).first.click(); pg.wait_for_timeout(500)
    own = pg.get_by_role("button", name=re.compile("Add on its own"))
    if own.count(): own.first.click(); pg.wait_for_timeout(300)
    pg.get_by_role("button", name=re.compile("^Charge")).first.click(); pg.wait_for_timeout(900)
    return pg.locator("[role=dialog]").last

def complete_btn(dlg):
    return dlg.get_by_role("button", name=re.compile("^Complete payment"))

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1440, "height": 900}); errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(B + "/login"); pg.evaluate("() => localStorage.setItem('app.language','en')"); pg.reload()
    pg.get_by_label(re.compile("Email", re.I)).first.fill("owner@lazeez.sa"); pg.get_by_label(re.compile("Password", re.I)).first.fill("Demo@1234")
    pg.keyboard.press("Enter"); pg.wait_for_function("() => !location.pathname.startsWith('/login')", timeout=20000)
    pg.wait_for_function("() => !!window.__pos", timeout=20000)

    # 01 barber
    as_type(pg, "barber")
    pg.evaluate("""async () => { const P = window.__pos; const l = await P.catalogService.list(); const a = Array.isArray(l) ? l : (l.items ?? l.data ?? []);
      if (!a.some((i) => i.nameEn === 'QA Haircut')) await P.catalogService.create({ kind: 'service', nameAr: 'قص شعر', nameEn: 'QA Haircut', categoryId: null,
        description: '', priceH: 4000, costH: 0, showOnPos: true, status: 'active', durationMinutes: 30 }); }""")
    dlg = open_checkout(pg, service=True)
    dlg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(200)
    check("01 barber: no order-type cards", dlg.get_by_text(re.compile("^(Dine-in|Delivery)$")).count() == 0)
    check("01 barber: walk-in allowed", dlg.get_by_text("Walk-in").count() >= 1)
    check("01 barber: a service needs Served by (Complete payment off)", complete_btn(dlg).is_disabled() and dlg.get_by_text(re.compile("Served by", re.I)).count() >= 1)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    # HR-P0-03: a product on its own (a bottle of water) is never blocked for a provider.
    pg.get_by_role("button", name="Clear cart").first.click(); pg.wait_for_timeout(400)
    confirm = pg.locator("[role=dialog]").get_by_role("button", name=re.compile("^(Clear|Yes)", re.I))
    if confirm.count(): confirm.last.click(); pg.wait_for_timeout(300)
    dlg = open_checkout(pg)
    dlg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(200)
    check("01 barber: water alone is not blocked for a provider", complete_btn(dlg).is_enabled())
    pg.screenshot(path="/tmp/fo-checkout-barber.png")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(400)

    # 02 laundry
    as_type(pg, "laundry")
    dlg = open_checkout(pg)
    dlg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(200)
    check("02 laundry: no walk-in tab", dlg.get_by_role("button", name="Walk-in").count() == 0)
    check("02 laundry: customer required (Complete payment off, says why)", complete_btn(dlg).is_disabled() and dlg.get_by_test_id("customer-blocker").count() == 1)
    dlg.get_by_test_id("customer-add-open").click(); pg.wait_for_timeout(200)
    dlg.get_by_test_id("customer-add-name").fill("Abdullah QA")
    dlg.get_by_test_id("customer-add-phone").fill("12345"); dlg.get_by_test_id("customer-add-save").click(); pg.wait_for_timeout(300)
    check("02 laundry: bad mobile refused", dlg.get_by_test_id("customer-add-error").count() == 1)
    dlg.get_by_test_id("customer-add-phone").fill("+966 55 444 3322"); dlg.get_by_test_id("customer-add-save").click(); pg.wait_for_timeout(1500)
    check("02 laundry: new customer added and on the order", dlg.get_by_text("Abdullah QA").count() >= 1 and dlg.get_by_test_id("customer-blocker").count() == 0, dlg.inner_text()[:400])
    check("02 laundry: Complete payment on", complete_btn(dlg).is_enabled())
    saved = pg.evaluate("async () => (await window.__pos.customerService.list()).some((c) => c.phone === '0554443322')")
    check("02 laundry: customer saved with mobile 05…", saved)
    pg.screenshot(path="/tmp/fo-checkout-laundry.png")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(400)

    # 03 restaurant
    as_type(pg, "restaurant")
    dlg = open_checkout(pg)
    check("03 restaurant: Dine-in, Takeaway, Delivery", all(dlg.get_by_text(t, exact=True).count() >= 1 for t in ("Dine-in", "Takeaway", "Delivery")))
    pg.keyboard.press("Escape"); pg.wait_for_timeout(400)

    # 05 Ayn's choice wins
    as_type(pg, "barber", {"orderTypes": ["takeaway", "delivery"], "defaultOrderType": "takeaway", "customer": "optional", "servedBy": "off"})
    dlg = open_checkout(pg)
    check("05 Ayn's saved checkout used (Takeaway + Delivery, no Dine-in)", dlg.get_by_text("Delivery", exact=True).count() >= 1 and dlg.get_by_text("Dine-in", exact=True).count() == 0)
    dlg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(200)
    check("05 Served by off: payment can complete", complete_btn(dlg).is_enabled())
    pg.keyboard.press("Escape"); pg.wait_for_timeout(400)

    # 04 settings for a barber
    as_type(pg, "barber")
    go(pg, "/settings?tab=orders")
    check("04 settings: no order types for a barber", pg.get_by_test_id("no-order-types").count() == 1)
    go(pg, "/settings")
    check("04 settings: Served by fixed by Nazad", pg.get_by_test_id("served-by-fixed").count() == 1)

    as_type(pg, None)
    check("no page errors", not errors, errors[:2])
    b.close()
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED: ' + ', '.join(fails)}")
sys.exit(1 if fails else 0)
