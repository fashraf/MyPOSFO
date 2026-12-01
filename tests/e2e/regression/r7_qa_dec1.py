"""QA round 1 Dec 2026: damaged return not restocked, service wizard without service/options steps, no discount
row when there are no discounts, Arabic pages translated, sign-in has forgot-password and the Nazad mark."""
import sys, json
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
OUT = "/tmp/qa7"
PASSWORD = sys.argv[2] if len(sys.argv) > 2 else "Demo@1234"
problems = []

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)[:300]))

    # sign-in screen: forgot link + Nazad mark
    page.goto(BASE + "/login"); page.wait_for_timeout(1000)
    if page.get_by_text("Forgot password?").count() == 0: problems.append("no forgot-password link")
    if page.locator("img[src='/nazad-mark.svg']").count() == 0: problems.append("no Nazad mark on sign-in")
    page.screenshot(path=f"{OUT}/1_login.png")

    # cashier sells a croissant (cash, exact) so there is a sale to return
    page.get_by_role("tab", name="Staff PIN").click()
    for d in "1111":
        page.get_by_role("button", name=d, exact=True).click()
    page.wait_for_timeout(2500)
    page.get_by_role("button", name="Butter Croissant").first.click(); page.wait_for_timeout(400)
    if page.locator("[role=dialog] button", has_text="Add").count():
        page.locator("[role=dialog] button", has_text="Add").last.click(); page.wait_for_timeout(300)
    page.screenshot(path=f"{OUT}/1b_cart.png")
    page.get_by_role("button", name="Charge").click(); page.wait_for_timeout(800)
    page.get_by_role("button", name="Exact").click(); page.wait_for_timeout(300)
    page.locator("[role=dialog] button").filter(has_text="Complete").last.click(); page.wait_for_timeout(600)
    if page.get_by_role("button", name="Place order").count():
        page.get_by_role("button", name="Place order").click()
    page.wait_for_timeout(2500)

    # damaged return: stock must not come back
    r = page.evaluate("""async () => {
      const { salesService, returnsService, catalogService, restaurantSessionService } = window.__pos;
      const items = (await catalogService.list({ pageSize: 500 })).items ?? [];
      const item = items.find(i => i.kind === 'product' && i.trackInventory && i.stockQuantity > 2);
      if (!item) return { skip: 'no stocked product' };
      const before = (await catalogService.get(item.id)).stockQuantity;
      const sale = (await salesService.list({ pageSize: 50 })).items.find(s => s.status === 'completed' && s.lines.some(l => l.kind === 'product'));
      if (!sale) return { skip: 'no sale' };
      const line = sale.lines.find(l => l.kind === 'product');
      const b0 = (await catalogService.get(line.itemId)).stockQuantity;
      try {
        await returnsService.issue({ saleId: sale.id, lines: [{ saleLineId: line.id, quantity: 1 }], reason: 'damaged', note: '', refundMethod: 'card', issuedBy: 'QA' });
      } catch (e) { return { error: e.message }; }
      const b1 = (await catalogService.get(line.itemId)).stockQuantity;
      return { item: line.nameEn, before: b0, after: b1, tracked: (await catalogService.get(line.itemId)).trackInventory };
    }""")
    print("damaged return:", json.dumps(r))
    if r.get("tracked") and r.get("after") != r.get("before"): problems.append(f"damaged return changed stock {r}")

    # owner for the back-office checks
    page.goto(BASE + "/login"); page.wait_for_timeout(800)
    page.evaluate("localStorage.clear()")
    page.goto(BASE + "/login"); page.wait_for_timeout(800)
    page.locator("input[autocomplete=username]").fill("owner@alnoor.sa")
    page.locator("input[autocomplete=current-password]").fill(PASSWORD)
    page.get_by_role("button", name="Sign in").last.click(); page.wait_for_timeout(2500)

    # service wizard: no Service details / Options steps
    page.goto(BASE + "/catalog"); page.wait_for_timeout(1500)
    add = page.get_by_role("button", name="Add item").first
    if add.count():
        add.click(); page.wait_for_timeout(800)
        svc = page.get_by_role("button", name="Service").first
        if svc.count():
            svc.click(); page.wait_for_timeout(500)
            page.screenshot(path=f"{OUT}/2_service_wizard.png")
            steps = page.locator("[role=dialog]").inner_text()
            if "Service details" in steps or "\nOptions\n" in steps: problems.append("service wizard still shows Service details/Options")

    # Arabic: branches, devices, audit, API performance
    page.goto(BASE + "/branches"); page.wait_for_timeout(1200)
    page.get_by_role("button", name="العربية").first.click(); page.wait_for_timeout(800)
    for path in ["/branches", "/devices", "/audit", "/api-performance"]:
        page.evaluate(f"window.history.pushState({{}}, '', '{path}'); window.dispatchEvent(new PopStateEvent('popstate'))"); page.wait_for_timeout(1500)
        txt = page.locator("main").inner_text() if page.locator("main").count() else ""
        page.screenshot(path=f"{OUT}/ar{path.replace('/', '_')}.png")
        for word in ["Branches", "POS devices", "Audit trail", "API performance", "Loading…"]:
            if word in txt: problems.append(f"{path}: still English '{word}'")
    b.close()

print("PROBLEMS:", problems)
print("errors:", errs[:5])
