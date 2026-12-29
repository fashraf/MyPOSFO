"""
Order types follow the business type everywhere (2026-12-29). Mock mode :5173, desktop.

01  Restaurant: the kitchen screen filters by Dine-in / Takeaway / Delivery and shows each ticket's type.
02  Barber (no order types): no type filter and no type on kitchen tickets or in Collection & dispatch.
03  Ayn's checkout with Takeaway only: no filter (one type) but tickets still say Takeaway.
04  Kitchen ticket print: the type in the ticket's language, and none for a barber.
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}")); ok or fails.append(name)

def go(pg, path):
    pg.evaluate(f"() => {{ history.pushState({{}}, '', '{path}'); dispatchEvent(new PopStateEvent('popstate')); }}"); pg.wait_for_timeout(1800)

def as_type(pg, t, checkout=None):
    pg.evaluate("([t, c]) => window.__pos.menuConfigService.apply({ businessType: t, overrides: {}, checkout: c })", [t, checkout])
    pg.wait_for_timeout(300)

TYPES = re.compile(r"^(Dine-in|Takeaway|Delivery)$")

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1440, "height": 900}); errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(B + "/login"); pg.evaluate("() => localStorage.setItem('app.language','en')"); pg.reload()
    pg.get_by_label(re.compile("Email", re.I)).first.fill("owner@lazeez.sa"); pg.get_by_label(re.compile("Password", re.I)).first.fill("Demo@1234")
    pg.keyboard.press("Enter"); pg.wait_for_function("() => !location.pathname.startsWith('/login')", timeout=20000)
    pg.wait_for_function("() => !!window.__pos", timeout=20000)

    as_type(pg, "restaurant")
    go(pg, "/kitchen")
    check("01 restaurant: kitchen has the order-type filter", pg.get_by_text("Dine-in", exact=True).count() >= 1 and pg.get_by_text("Delivery", exact=True).count() >= 1)

    as_type(pg, "barber")
    go(pg, "/kitchen")
    check("02 barber: kitchen shows no order types", pg.get_by_text(TYPES).count() == 0, pg.get_by_text(TYPES).count())
    go(pg, "/collection")
    check("02 barber: collection shows no order types", pg.get_by_text(TYPES).count() == 0, pg.get_by_text(TYPES).count())

    as_type(pg, "barber", {"orderTypes": ["takeaway"], "defaultOrderType": "takeaway", "customer": "optional", "servedBy": "required"})
    go(pg, "/kitchen")
    check("03 one type: no filter chips for Dine-in / Delivery", pg.get_by_text("Dine-in", exact=True).count() == 0 and pg.get_by_text("Delivery", exact=True).count() == 0)

    model = pg.evaluate("""async () => {
      const { buildReceiptModel } = await import('/src/lib/escpos.ts');
      const sale = { orderType: 'dine_in', orderNo: 7, invoiceNumber: '12', soldAt: new Date().toISOString(), lines: [], payments: [] };
      const text = (lang) => buildReceiptModel({ sale, company: null, language: lang, kind: 'kitchen' }).rows.filter((r) => r.t === 'text').map((r) => r.text);
      window.__pos.menuConfigService.apply({ businessType: 'restaurant', overrides: {}, checkout: null });
      const en = text('en'), ar = text('ar');
      window.__pos.menuConfigService.apply({ businessType: 'barber', overrides: {}, checkout: null });
      const barber = text('en');
      return { en, ar, barber };
    }""")
    check("04 kitchen ticket: type in English and Arabic", "DINE-IN" in model["en"] and "محلي" in model["ar"], model)
    check("04 kitchen ticket: no type for a barber", not any(x in ("DINE-IN", "TAKEAWAY", "DELIVERY") for x in model["barber"]), model["barber"])
    check("no page errors", not errors, errors[:3])
    b.close()

print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
