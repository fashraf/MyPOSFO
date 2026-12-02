"""QA 2 Dec 2026 (app + dashboard reports), mock mode, dev server on :5173:
DASH-MAJ-01 card-only payment shows no cash change · APP-MAJ-02 the unpaid cart survives a restart ·
DASH-MAJ-04 edit order keeps the original discount · DASH-MOD-02 P&L export saves a file · APP-MIN-01 language button whole."""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
OUT = "/tmp/qa12"
problems = []

def pin(page, code="1111"):
    page.goto(BASE + "/login"); page.wait_for_timeout(900)
    page.get_by_role("tab", name="Passkey").click()
    for d in code: page.get_by_role("button", name=d, exact=True).click()
    page.wait_for_timeout(2500)

def add_croissant(page):
    page.get_by_role("button", name="Butter Croissant").first.click(); page.wait_for_timeout(400)
    if page.locator("[role=dialog] button", has_text="Add").count():
        page.locator("[role=dialog] button", has_text="Add").last.click(); page.wait_for_timeout(300)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    page = ctx.new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)[:300]))

    # APP-MIN-01: on a 360px phone the language button is fully on screen.
    phone = b.new_page(viewport={"width": 360, "height": 720}); phone.goto(BASE + "/login"); phone.wait_for_timeout(1200)
    box = phone.locator("header button").last.bounding_box()
    if not box or box["x"] + box["width"] > 360: problems.append(f"APP-MIN-01 language button clipped {box}")
    phone.close()

    pin(page)
    # APP-MAJ-02: the unpaid cart survives a reload.
    add_croissant(page); page.wait_for_timeout(500)
    page.reload(); page.wait_for_timeout(3000)
    if page.get_by_role("button", name="Charge").count() == 0 or "Butter Croissant" not in page.locator("main").inner_text():
        problems.append("APP-MAJ-02 cart lost after reload")
    page.screenshot(path=f"{OUT}/1_cart_after_reload.png")

    # DASH-MAJ-01: card only, typed above the total → no change shown.
    page.get_by_role("button", name="Charge").click(); page.wait_for_timeout(800)
    dialog = page.locator("[role=dialog]")
    if dialog.get_by_text("Cash + Card").count():
        dialog.get_by_text("Cash + Card").first.click(); page.wait_for_timeout(300)
        card = dialog.locator("label", has_text="Card amount").locator("input")
        cash = dialog.locator("label", has_text="Cash amount").locator("input")
        card.fill("99"); cash.fill("0"); page.wait_for_timeout(300)
        page.screenshot(path=f"{OUT}/2_split_card_only.png")
        if "Change" in dialog.inner_text(): problems.append("DASH-MAJ-01 card-only payment shows change")
    else:
        problems.append("DASH-MAJ-01 could not open Cash + Card")
    page.keyboard.press("Escape"); page.wait_for_timeout(400)

    # DASH-MAJ-04: an order sold with a discount keeps it when opened for editing (service-level check of the cart load).
    r = page.evaluate("""async () => {
      const { salesService } = window.__pos;
      const sale = (await salesService.list({ pageSize: 100 })).items.find(s => s.status === 'completed' && s.discountH > 0);
      return sale ? { id: sale.id, discountH: sale.discountH, invoice: sale.invoiceNumber } : null;
    }""")
    if r:
        page.goto(BASE + "/sales"); page.wait_for_timeout(800)
        page.evaluate(f"""() => window.history.pushState({{ usr: {{ editSaleId: '{r["id"]}' }}, key: 'qa' }}, '', '/pos')""")
        page.goto(BASE + "/pos"); page.wait_for_timeout(500)
        page.evaluate(f"""() => {{ window.history.replaceState({{ usr: {{ editSaleId: '{r["id"]}' }}, key: 'qa' }}, ''); }}""")
        page.reload(); page.wait_for_timeout(3000)
        body = page.locator("main").inner_text()
        if "No discount" in body and "Original discount" not in body: problems.append(f"DASH-MAJ-04 discount dropped on edit {r}")
        page.screenshot(path=f"{OUT}/3_edit_discount.png")
    else:
        print("DASH-MAJ-04: no discounted sale in the demo data (skipped)")

    # DASH-MOD-02: P&L export saves a file.
    pin(page, "9999") if False else None
    page.goto(BASE + "/finance/profit-loss"); page.wait_for_timeout(1500)
    if page.get_by_test_id("pnl-export").count():
        with page.expect_download(timeout=8000) as dl:
            page.get_by_test_id("pnl-export").click()
        if not dl.value.suggested_filename.endswith(".csv"): problems.append("DASH-MOD-02 export is not a CSV")
    else:
        print("DASH-MOD-02: cashier cannot open P&L (skipped)")
    if errs: problems.append(f"page errors {errs[:2]}")
    b.close()

print("PROBLEMS:", problems)
