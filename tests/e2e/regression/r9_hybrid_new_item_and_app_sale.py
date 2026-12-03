"""HYBRID-NEW-ITEM: a new product was PUT to /api/catalog/items/itm_… and the server (numeric ids) answered 404, so no
product could be added from POS main in hybrid mode. Also checks a sale from the phone app (Nazad POS user agent) reaches
the server and shows on POS main's Sales page.
Needs: MyPosAPI on :5301 and `VITE_DATA_SOURCE=hybrid API_PROXY_TARGET=http://127.0.0.1:5301 npx vite --port 5174`.
Usage: python3 r9_hybrid_new_item_and_app_sale.py [email] [password]"""
import sys, time
from playwright.sync_api import sync_playwright

B = "http://localhost:5174"
EMAIL = sys.argv[1] if len(sys.argv) > 1 else "khalid@najd.sa"
PASSWORD = sys.argv[2] if len(sys.argv) > 2 else "Nazad@1234"
UA = "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NazadPOSApp/1.0"
NAME = f"Test item {int(time.time()) % 100000}"
fails = []

def login(pg):
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill(EMAIL); pg.locator("input[autocomplete=current-password]").fill(PASSWORD)
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(2500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1: otp.first.fill("1234")
    else:
        for i, c in enumerate("1234"): otp.nth(i).fill(c)
    pg.wait_for_timeout(4500)

with sync_playwright() as p:
    b = p.chromium.launch()
    main = b.new_context(viewport={"width": 1440, "height": 900}); main.add_init_script("localStorage.setItem('app.language','en')")
    m = main.new_page(); login(m)
    r = m.evaluate("""async (name) => { try { const it = await window.__pos.catalogService.create({ kind:'service', nameAr:name, nameEn:name,
        categoryId:null, description:'', priceH:1500, costH:0, showOnPos:true, status:'active', durationMinutes:null }); return it.id } catch (e) { return 'ERR ' + e.message } }""", NAME)
    if str(r).startswith("ERR"): fails.append(f"new item refused: {r}")

    app = b.new_context(viewport={"width": 390, "height": 844}, user_agent=UA, is_mobile=True, has_touch=True); app.add_init_script("localStorage.setItem('app.language','en')")
    app.add_init_script("localStorage.setItem('app.language','en')")
    a = app.new_page(); login(a)
    a.goto(B + "/pos"); a.wait_for_timeout(3500)
    a.get_by_role("button", name=NAME).first.click(); a.wait_for_timeout(600)
    if a.get_by_role("button", name="Charge").count() == 0: a.locator("button", has_text="View cart").first.click()
    a.get_by_role("button", name="Charge").first.click(); a.wait_for_timeout(800)
    a.get_by_role("button", name="Exact").click()
    a.locator("[role=dialog] button").filter(has_text="Complete").last.click(); a.wait_for_timeout(700)
    if a.get_by_role("button", name="Place order").count(): a.get_by_role("button", name="Place order").click()
    a.wait_for_timeout(3500)
    if "Could not" in a.locator("body").inner_text(): fails.append("the app's sale was refused")

    m.goto(B + "/sales"); m.wait_for_timeout(4000)
    body = m.locator("body").inner_text()
    if "Something went wrong" in body: fails.append("POS main Sales page crashed")
    if "15.00" not in body: fails.append("POS main does not show the app's sale")
    b.close()

print("FAIL: " + "; ".join(fails) if fails else "PASS r9_hybrid_new_item_and_app_sale")
