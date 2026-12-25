"""
Feedback 2026-12-25. Mock mode, dev server :5173.

01  Date picker: going back years meant pressing "previous month" once per month (10 years = 120 presses).
    Now a month and a year list jump straight there.
02  Phones and tablets: sign-in and registration scrolled the document, so the browser's pull-down refreshed the
    page. On touch screens the document no longer scrolls (#root does), and zoom stays off.
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1440, "height": 900})
    pg.goto(B + "/login"); pg.wait_for_timeout(1200)
    email = "owner@alnoor.sa"
    if not pg.get_by_text(email, exact=True).first.is_visible(): pg.get_by_test_id("personas-toggle").click(); pg.wait_for_timeout(300)
    pg.get_by_text(email, exact=True).first.click(); pg.wait_for_timeout(2500)
    pg.goto(B + "/finance/expenses"); pg.wait_for_timeout(2500)
    add = pg.get_by_role("button", name=re.compile(r"^(Record expense|New expense|تسجيل مصروف)$"))
    if add.count(): add.first.click(); pg.wait_for_timeout(1500)
    btn = pg.locator("button:has(svg.lucide-calendar)").first
    opened = btn.count() > 0
    if opened: btn.click(); pg.wait_for_timeout(400)
    check("01 a date picker opened", opened)
    if opened:
        month, year = pg.get_by_test_id("datepicker-month"), pg.get_by_test_id("datepicker-year")
        check("01 month and year lists are shown", month.count() == 1 and year.count() == 1)
        years = year.locator("option").all_inner_texts()
        check("01 the year list goes back at least 50 years", len(years) >= 50 and int(years[-1]) <= 1976, years[-3:])
        year.select_option("2016"); month.select_option("2"); pg.wait_for_timeout(300)
        check("01 one choice jumps to March 2016", year.input_value() == "2016" and month.input_value() == "2")
        pg.locator(".z-modal button").filter(has_text=re.compile(r"^15$")).first.click(); pg.wait_for_timeout(300)
        shown = pg.locator("button:has(svg.lucide-calendar)").first.inner_text()
        check("01 picking a day keeps the chosen month and year", "2016" in shown and ("Mar" in shown or "03" in shown or "مارس" in shown), shown)

    for w, h, name in [(390, 844, "phone"), (820, 1180, "tablet")]:
        m = b.new_page(viewport={"width": w, "height": h}, is_mobile=True, has_touch=True)
        m.goto(B + "/#/register"); m.wait_for_timeout(1500)
        r = m.evaluate("""() => ({ doc: document.scrollingElement.scrollHeight - innerHeight,
            body: getComputedStyle(document.body).overflowY, root: getComputedStyle(document.getElementById('root')).overflowY,
            ob: getComputedStyle(document.getElementById('root')).overscrollBehaviorY,
            vp: document.querySelector('meta[name=viewport]').content })""")
        check(f"02 {name}: the document cannot be pulled (does not scroll)", r["doc"] <= 0 and r["body"] == "hidden", r)
        check(f"02 {name}: the page scrolls inside, without pull-to-refresh", r["root"] == "auto" and r["ob"] == "none", r)
        check(f"02 {name}: zoom is off", "user-scalable=no" in r["vp"] and "maximum-scale=1" in r["vp"], r["vp"])
    d = b.new_page(viewport={"width": 1440, "height": 900})
    d.goto(B + "/#/register"); d.wait_for_timeout(1200)
    check("02 computer: unchanged (the document scrolls as before)", d.evaluate("getComputedStyle(document.body).overflowY") != "hidden")
    b.close()

print(f"\n{'ALL PASS' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
