"""
Android app mode, old browsers and small screens (mock :5173).
  - In the app (user agent NazadPOSApp/…): opens on the POS; the menu has only POS, invoices (sales), stock, settings, the business day, shift, plan and activity log;
    business day, cash shift, stock, items, settings and plan; other pages say "use the web for this".
  - A browser too old for the app (no :where) sees a plain bilingual notice instead of a blank page.
  - 320 px and 360 px: no page content runs past the right edge (clipped or not), on the main pages.
"""
import sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

OVER = """() => { const W = window.innerWidth; const out = [];
  for (const el of document.querySelectorAll('body *')) { const b = el.getBoundingClientRect(); if (!b.width || b.right <= W + 1) continue;
    let p = el.parentElement, scroll = false; while (p) { if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) { scroll = true; break; } p = p.parentElement; }
    if (!scroll) out.push((el.getAttribute('data-testid') || el.tagName) + ':' + Math.round(b.right)); }
  return out.slice(0, 3); }"""

def sign_in(pg):
    pg.goto(B + "/login"); pg.wait_for_timeout(1200)
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill("owner@lazeez.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(3500)

with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []

    # ---------------------------------------------------------------- the Android app
    ua = "Mozilla/5.0 (Linux; Android 11; SUNMI V2s) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NazadPOSApp/2.1.0"
    ctx = b.new_context(viewport={"width": 360, "height": 740}, is_mobile=True, has_touch=True, user_agent=ua)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
    sign_in(pg)
    pg.goto(B + "/"); pg.wait_for_timeout(2500)
    check("app opens on the POS", pg.url.rstrip("/").endswith("/pos"), pg.url)
    pg.get_by_role("button", name="More").last.click(); pg.wait_for_timeout(800)
    menu = pg.locator("body").inner_text()
    check("app menu: no finance, users or audit", all(x not in menu for x in ("Finance", "Users & Roles", "Audit")), menu[:300])
    check("app menu: stock, settings and plan are there", all(x in menu for x in ("Stock", "Settings", "Plan & payment")), menu[:400])
    pg.keyboard.press("Escape")
    pg.goto(B + "/finance"); pg.wait_for_timeout(2000)
    check("app: finance is not in the app (opens the POS)", pg.url.rstrip("/").endswith("/pos"), pg.url)
    for path, tid in (("/settings", None), ("/subscription", "subscription-page"), ("/inventory", None), ("/sales", None)):
        pg.goto(B + path); pg.wait_for_timeout(2000)
        check(f"app: {path} opens", pg.url.rstrip("/").endswith(path) and (tid is None or pg.get_by_test_id(tid).count() == 1), pg.url)
    ctx.close()

    # ---------------------------------------------------------------- a browser too old for the app
    ctx = b.new_context(viewport={"width": 360, "height": 740})
    ctx.add_init_script("CSS.supports = function () { return false; };")
    pg = ctx.new_page(); pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    box = pg.locator("#old-browser")
    check("too-old browser: bilingual notice shown", box.is_visible() and "Android System WebView" in box.inner_text() and "حدّث" in box.inner_text())
    pg.locator("#old-browser-try").click()
    check("too-old browser: 'try anyway' hides it", not box.is_visible())
    ctx.close()
    ctx = b.new_context(viewport={"width": 360, "height": 740}); pg = ctx.new_page(); pg.goto(B + "/login"); pg.wait_for_timeout(1200)
    check("modern browser: no notice", not pg.locator("#old-browser").is_visible())
    ctx.close()

    # ---------------------------------------------------------------- 320 / 360 px
    for w in (320, 360):
        ctx = b.new_context(viewport={"width": w, "height": 640}, is_mobile=True, has_touch=True)
        ctx.add_init_script("localStorage.setItem('app.language','en')")
        pg = ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
        sign_in(pg)
        bad = {}
        for path in ("/dashboard", "/pos", "/sales", "/catalog", "/inventory", "/kitchen", "/settings", "/subscription", "/restaurant", "/finance", "/customers"):
            pg.goto(B + path); pg.wait_for_timeout(1500)
            o = pg.evaluate(OVER)
            if o: bad[path] = o
        check(f"{w} px: nothing runs past the edge", not bad, bad)
        ctx.close()
    check("no page errors", not errs, errs)
    b.close()

print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
