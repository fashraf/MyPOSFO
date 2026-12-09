"""
Menu import in mock mode (:5173): Excel and typing in, through the same review as AI, saved through the services.
  - AI methods (photo, PDF, camera) are off in demo mode with a note; Excel and typing work
  - Excel: columns found by header; rows with the same name and a Size column become ONE item with options
  - a row that matches an existing item is held until the person picks skip / update / add as new
  - a row without a price blocks saving until a price is typed
  - confirm → saved: one item with a required size group (base = lowest price), a new category
  - typing: a service with its own options (Shirt / Suit), not S/M/L
  - template downloads; no page errors
"""
import random, sys, tempfile
import openpyxl
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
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
    ex = pg.evaluate(f"async () => {{ {WAIT} const l = await P.catalogService.list({{pageSize: 500}}); const i = l.items[0]; return {{id: i.id, en: i.nameEn, ar: i.nameAr, priceH: i.priceH}}; }}")
    n = random.randint(1000, 9999)
    head = ["Category (EN)", "التصنيف (عربي)", "Name (EN)", "الاسم (عربي)", "Size (EN)", "الحجم (عربي)", "Type", "Price (SAR)"]
    rows = [
        [f"Import QA {n}", f"استيراد {n}", f"Mango juice {n}", f"عصير مانجو {n}", "Small", "صغير", "menu item", "12"],
        [f"Import QA {n}", f"استيراد {n}", f"Mango juice {n}", f"عصير مانجو {n}", "Large", "كبير", "menu item", "16"],
        [f"Import QA {n}", f"استيراد {n}", f"No price {n}", f"بلا سعر {n}", "", "", "menu item", ""],
        ["", "", ex["en"], ex["ar"], "", "", "menu item", "99"],
    ]
    path = xlsx(rows, head)

    pg.goto(B + "/catalog/import"); pg.wait_for_selector("[data-testid=menu-import]"); pg.wait_for_timeout(800)
    check("demo mode: photo, PDF and camera off; Excel and typing on",
          all(not pg.locator(f"[data-method={m}]").is_enabled() for m in ("image", "pdf", "camera")) and pg.locator("[data-method=excel]").is_enabled() and pg.locator("[data-method=manual]").is_enabled())
    with pg.expect_download() as dl:
        pg.get_by_role("button", name="Download Excel template").click()
    check("template downloads", dl.value.suggested_filename.endswith(".xlsx"))

    pg.get_by_test_id("excel-input").set_input_files(path)
    pg.wait_for_selector("[data-testid=menu-import-review]", timeout=20000); pg.wait_for_timeout(600)
    mango = pg.locator("[data-testid=import-row]", has_text=f"Mango juice {n}")
    check("same name + Size column → one item with two options", mango.count() == 1 and "Small 12" in mango.inner_text() and "Large 16" in mango.inner_text(), mango.all_inner_texts())
    check("category shown as a group", pg.locator("[data-testid=tree-category]", has_text="").count() >= 1 and pg.locator(f"[data-category='Import QA {n}']").count() == 1)
    check("existing item held until decided", pg.get_by_test_id("dupes-alert").count() == 1 and not pg.get_by_test_id("import-next").is_enabled())
    pg.locator("[data-testid=import-row]", has_text=ex["en"]).locator("[data-decision=skip]").first.click()
    check("a row without a price blocks saving", pg.get_by_test_id("broken-alert").count() == 1 and not pg.get_by_test_id("import-next").is_enabled())
    np_ = pg.locator("[data-testid=import-row]", has_text=f"No price {n}")
    np_.get_by_test_id("row-toggle").click(); np_.locator("[data-field=price]").fill("8"); pg.wait_for_timeout(300)
    check("price typed: saving allowed", pg.get_by_test_id("import-next").is_enabled())
    pg.get_by_test_id("import-next").click(); pg.wait_for_selector("[data-testid=import-summary]")
    pg.get_by_test_id("import-confirm").click(); pg.wait_for_selector("[data-testid=menu-import-done]", timeout=20000)
    check("done: 2 items saved", pg.get_by_test_id("imported-list").locator("button").count() == 2, pg.get_by_test_id("imported-list").inner_text())
    saved = pg.evaluate(f"async () => {{ {WAIT} const l = await P.catalogService.list({{pageSize: 5000, filters: {{status: 'all'}}}}); const m = l.items.find(i => i.nameEn === 'Mango juice {n}'); const e = l.items.find(i => i.id === '{ex['id']}'); const cats = await P.categoryService.list(); return {{m, e, cat: cats.find(c => c.nameEn === 'Import QA {n}')}}; }}")
    g = (saved["m"] or {}).get("modifierGroups") or [{}]
    check("saved with a required size group, base = lowest price", saved["m"] and saved["m"]["priceH"] == 1200 and g[0].get("kind") == "size" and g[0]["required"] and [o["priceDeltaH"] for o in g[0]["options"]] == [0, 400], saved["m"])
    check("new category created and used", saved["cat"] and saved["m"]["categoryId"] == saved["cat"]["id"])
    check("the existing item was not touched", saved["e"]["priceH"] == ex["priceH"])

    # Typing: a laundry-style service with its own options
    pg.get_by_role("button", name="Import more").click(); pg.wait_for_selector("[data-testid=menu-import]")
    pg.locator("[data-kind=service]").click(); pg.locator("[data-method=manual]").click()
    pg.wait_for_selector("[data-testid=menu-import-review]")
    row = pg.get_by_test_id("import-row").first
    row.get_by_test_id("row-toggle").click()
    row.locator("[data-field=nameEn]").fill(f"Suit {n}"); row.locator("[data-field=nameAr]").fill(f"بدلة {n}")
    row.get_by_test_id("add-variant").click(); row.get_by_test_id("add-variant").click()
    vr = row.get_by_test_id("variant-row")
    for i, (en, ar, price) in enumerate([("Wash", "غسيل", "25"), ("Iron", "كي", "10")]):
        vr.nth(i).locator("[data-field=labelEn]").fill(en); vr.nth(i).locator("[data-field=labelAr]").fill(ar); vr.nth(i).locator("[data-field=variantPrice]").fill(price)
    pg.wait_for_timeout(300)
    pg.get_by_test_id("import-next").click(); pg.wait_for_selector("[data-testid=import-summary]")
    pg.get_by_test_id("import-confirm").click(); pg.wait_for_selector("[data-testid=menu-import-done]", timeout=20000)
    suit = pg.evaluate(f"async () => {{ {WAIT} const l = await P.catalogService.list({{pageSize: 5000, filters: {{status: 'all'}}}}); return l.items.find(i => i.nameEn === 'Suit {n}'); }}")
    sg = (suit or {}).get("modifierGroups") or [{}]
    check("typed service saved with its own options (Wash 25 / Iron 10 → base 10)", suit and suit["kind"] == "service" and suit["priceH"] == 1000
          and [o["nameEn"] for o in sg[0]["options"]] == ["Wash", "Iron"] and sg[0]["options"][0]["priceDeltaH"] == 1500, suit)
    check("no page errors", not errs, errs)
    b.close()

print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
