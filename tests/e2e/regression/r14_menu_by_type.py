"""MENU-BY-TYPE (Dec 3): Settings → Menu & type sets the kind of business; the menu follows it (a barber has no
Kitchen or Ingredients), any entry can be switched back on, and it survives a reload. 'Restaurant Management' is now
'Operations' with 'Business day'. Sign-in page: Nazad title/favicon, short copy. Mock mode, dev server on :5173."""
from playwright.sync_api import sync_playwright

B = "http://localhost:5173"; fails = []
with sync_playwright() as p:
    b = p.chromium.launch()
    c = b.new_context(viewport={"width": 1440, "height": 900}); c.add_init_script("localStorage.setItem('app.language','en')")
    pg = c.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    pg.goto(B + "/login"); pg.wait_for_timeout(1200)
    if "Nazad" not in pg.title(): fails.append(f"title {pg.title()!r}")
    if "favicon.ico" not in pg.evaluate("[...document.querySelectorAll('link[rel=icon]')].map(l=>l.href).join(',')"): fails.append("no favicon.ico")
    if not pg.locator('meta[property="og:image"]').count(): fails.append("no og:image")
    pg.locator("input[autocomplete=username]").fill("owner@alnoor.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("form button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    side = lambda: pg.locator("aside").first.inner_text()
    if "Restaurant" in side(): fails.append("sidebar still says Restaurant")
    if "Operations" not in side() or "Business day" not in side(): fails.append("Operations / Business day missing")
    pg.goto(B + "/settings?tab=menu"); pg.wait_for_timeout(1500)
    pg.get_by_test_id("menu-type-panel").get_by_role("combobox").first.click(); pg.wait_for_timeout(300)
    pg.get_by_role("option", name="Barber").click(); pg.wait_for_timeout(300)
    pg.get_by_test_id("menu-save").click(); pg.wait_for_timeout(1200)
    if "Kitchen" in side() or "Ingredients" in side(): fails.append("barber still has Kitchen/Ingredients")
    if "Inventory" not in side(): fails.append("barber lost Inventory")
    pg.get_by_test_id("menu-toggle-kitchen").click(); pg.get_by_test_id("menu-save").click(); pg.wait_for_timeout(1000)
    pg.reload(); pg.wait_for_timeout(2500)
    if "Kitchen" not in side(): fails.append("Kitchen switched on did not stay after reload")
    if "Ingredients" in side(): fails.append("Ingredients came back after reload")
    pg.get_by_test_id("menu-reset").click(); pg.get_by_test_id("menu-save").click(); pg.wait_for_timeout(1000)
    if "Kitchen" in side(): fails.append("Use recommended did not hide Kitchen for a barber")
    if errs: fails.append(f"page errors {errs[:2]}")
    b.close()
print("FAIL: " + "; ".join(fails) if fails else "PASS r14_menu_by_type")
