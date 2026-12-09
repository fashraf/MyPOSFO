"""
Menu import from Excel (mock mode, :5173): read → check → match → overwrite/skip → confirm → save → customise.
  - columns found by header (English and Arabic), template downloads
  - new items, a new category, an empty Arabic name (warning, copied), a bad price (blocked until fixed)
  - an existing item matched by name with a new price: needs overwrite/skip; shows old → new
  - an existing item unchanged: "same", nothing to do
  - a SKU twice in the file: blocked
  - nothing saved before Import now; then saved; the same file again → everything "same"
"""
import os, random, sys, tempfile
import openpyxl
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {detail}"))
    if not ok: fails.append(name)

def xlsx(rows, headers):
    wb = openpyxl.Workbook(); ws = wb.active; ws.append(headers)
    for r in rows: ws.append(r)
    f = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False); wb.save(f.name); return f.name

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill("owner@lazeez.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(3500)

    WAIT = "for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100)); const P = window.__pos;"
    pg.goto(B + "/catalog"); pg.wait_for_timeout(2500)
    existing = pg.evaluate(f"async () => {{ {WAIT} const l = await P.catalogService.list({{pageSize: 500}}); return l.items.filter(i => i.kind === 'service' || i.kind === 'product').slice(0, 2).map(i => ({{id: i.id, en: i.nameEn, ar: i.nameAr, price: i.priceH / 100, kind: i.kind}})); }}")
    a, s_ = existing[0], existing[1]
    n = random.randint(1000, 9999)
    head = ["Category (EN)", "التصنيف (عربي)", "Name (EN)", "الاسم (عربي)", "Type", "Price (SAR)", "SKU"]
    rows = [
        [f"Import QA {n}", f"استيراد {n}", f"Mango juice {n}", f"عصير مانجو {n}", "menu item", "12", ""],
        [f"Import QA {n}", f"استيراد {n}", f"Lemon mint {n}", "", "menu item", "10", ""],
        [f"Import QA {n}", f"استيراد {n}", f"Broken price {n}", f"سعر خاطئ {n}", "menu item", "abc", ""],
        ["", "", a["en"], a["ar"], "menu item" if a["kind"] == "service" else "product", f"{a['price'] + 1:.2f}", ""],
        ["", "", s_["en"], s_["ar"], "menu item" if s_["kind"] == "service" else "product", f"{s_['price']:.2f}", ""],
        [f"Import QA {n}", "", f"Beans A {n}", f"بن أ {n}", "product", "40", f"SKU{n}"],
        [f"Import QA {n}", "", f"Beans B {n}", f"بن ب {n}", "product", "45", f"SKU{n}"],
    ]
    path = xlsx(rows, head)

    pg.get_by_test_id("catalog-import").click(); pg.wait_for_selector("[data-testid=menu-import]")
    check("Import items opens from the catalog", "/catalog/import" in pg.url, pg.url)
    check("photos say they are not switched on in this mode", pg.get_by_test_id("import-photos").locator("text=not switched on").count() > 0)
    with pg.expect_download() as dl: pg.get_by_role("button", name="Download template").click()
    check("template downloads", dl.value.suggested_filename.endswith(".xlsx"), dl.value.suggested_filename)

    pg.get_by_test_id("excel-input").set_input_files(path); pg.wait_for_selector("[data-testid=menu-import-review]", timeout=20000); pg.wait_for_timeout(800)
    status = lambda: pg.locator("[data-testid=import-row]").evaluate_all("rs => rs.map(r => r.dataset.status)")
    st = status()
    check("7 rows read; statuses new/new/error/changed/same/new/error (second use of a SKU blocked)", st == ["new", "new", "error", "changed", "same", "new", "error"], st)
    before = pg.evaluate(f"async () => {{ {WAIT} return (await P.catalogService.list({{pageSize: 2000}})).items.length; }}")
    check("next step blocked until overwrite/skip is chosen", pg.get_by_test_id("import-next").is_disabled())
    details = pg.locator("[data-testid=import-row-details]").all_inner_texts()
    check("the changed item shows old → new price", any(f"{a['price']:.2f}" in d and f"{a['price'] + 1:.2f}" in d for d in details), details)
    check("duplicate SKU explained", any("also on line" in d for d in details), details)

    # Fix the bad price in place; leave out the second Beans row.
    pg.locator("[data-testid=import-row]").nth(2).locator("[data-field=price]").fill("9.5")
    pg.locator("[data-testid=import-row]").nth(6).locator("input[type=checkbox]").uncheck()
    pg.wait_for_timeout(300)
    st = status()
    check("fixed price → new; left-out row frees the SKU", st == ["new", "new", "new", "changed", "same", "new", "excluded"], st)

    pg.get_by_test_id("overwrite-all").click(); pg.wait_for_timeout(200)
    pg.get_by_test_id("import-next").click(); pg.wait_for_selector("[data-testid=import-summary]")
    summ = pg.get_by_test_id("import-summary").inner_text()
    check("summary: 1 category, 4 new, 1 overwrite, 1 same", "1\nnew categories" in summ and "4\nnew items" in summ and "1\nexisting items to overwrite" in summ and "1\nalready the same" in summ, summ)
    after_review = pg.evaluate(f"async () => {{ {WAIT} return (await P.catalogService.list({{pageSize: 2000}})).items.length; }}")
    check("nothing saved before Import now", after_review == before, (before, after_review))
    pg.get_by_test_id("import-confirm").click(); pg.wait_for_selector("[data-testid=menu-import-done]", timeout=60000)
    done = pg.get_by_test_id("imported-list").locator(":scope > div").count()
    check("done list shows 5 items (4 added + 1 updated)", done == 5, done)
    got = pg.evaluate(f"""async () => {{ {WAIT}
      const items = (await P.catalogService.list({{pageSize: 2000}})).items; const cats = await P.categoryService.list();
      const lemon = items.find(i => i.nameEn === 'Lemon mint {n}'); const cat = cats.find(c => c.nameEn === 'Import QA {n}');
      const upd = items.find(i => i.id === '{a['id']}'); const beans = items.find(i => i.nameEn === 'Beans A {n}');
      return {{ total: items.length, lemonAr: lemon && lemon.nameAr, lemonCat: lemon && cat && lemon.categoryId === cat.id, catAr: cat && cat.nameAr, price: upd.priceH, beans: beans && [beans.kind, beans.sku, beans.priceH] }}; }}""")
    check("saved: items added, Arabic copied, new category used", got["total"] == before + 4 and got["lemonAr"] == f"Lemon mint {n}" and got["lemonCat"] and got["catAr"] == f"استيراد {n}", got)
    check("saved: existing price overwritten; product with SKU", got["price"] == round((a["price"] + 1) * 100) and got["beans"] == ["product", f"SKU{n}", 4000], got)

    # Customise opens the item editor.
    pg.get_by_test_id("imported-list").get_by_role("button", name="Customise").first.click(); pg.wait_for_timeout(2500)
    check("Customise opens the item's editor", "/catalog" in pg.url and pg.locator("[role=dialog]").count() > 0, pg.url)

    # The same file again: everything already there.
    pg.goto(B + "/catalog/import"); pg.wait_for_selector("[data-testid=menu-import]"); pg.wait_for_timeout(1500)
    rows2 = [r for i, r in enumerate(rows) if i not in (2, 6)]
    pg.get_by_test_id("excel-input").set_input_files(xlsx(rows2, head)); pg.wait_for_selector("[data-testid=menu-import-review]", timeout=20000); pg.wait_for_timeout(800)
    st = status()
    check("same file again → all 'same', nothing to import", set(st) == {"same"} and pg.get_by_test_id("import-next").is_disabled(), st)

    # Phone width: page usable.
    pg.set_viewport_size({"width": 390, "height": 800}); pg.wait_for_timeout(500)
    check("review page usable on a phone (table scrolls inside its card)", pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
    check("no page errors", not errs, errs)
    b.close()
print("PASS r21_menu_import" if not fails else f"FAIL r21_menu_import: {fails}")
sys.exit(1 if fails else 0)
