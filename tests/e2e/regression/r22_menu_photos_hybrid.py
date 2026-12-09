"""
AI menu import from photos (hybrid, :5174 + MyPosAPI :5301 started with ANTHROPIC_BASE_URL=http://127.0.0.1:5392).
A fake Claude API answers; the photo goes POSMAIN → API (stored, queued) → background reader → review → saved on the
server. Checks on a phone (390 px) and desktop (1440 px), English and Arabic:
allowance counter, real stage list (no percentage), stats, category → item → options tree, flags (translated, unsure,
combo, not read), duplicate held until decided, edit a missing price, confirm, items saved with a size option group.
"""
import base64, json, random, subprocess, sys, tempfile, threading, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
n = random.randint(1000, 9999)
seen = []
ANSWER = {"stop_reason": "tool_use", "usage": {"input_tokens": 2000, "output_tokens": 600}, "content": [{"type": "tool_use", "name": "menu_extraction", "input": {"currency": "SAR", "items": [
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Flat white {n}", "name_ar": f"فلات وايت {n}", "variant_group_en": "Size", "variant_group_ar": "الحجم",
     "variants": [{"label_en": "Small", "label_ar": "صغير", "price": 14}, {"label_en": "Large", "label_ar": "كبير", "price": 17}], "original_text": "Flat white S 14 L 17", "confidence": {"overall": 0.95}},
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Saffron tea {n}", "name_ar": f"شاي زعفران {n}", "price": 9, "translated": ["name_en"], "confidence": {"overall": 0.9}},
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Date cake {n}", "name_ar": f"كيكة تمر {n}", "uncertain_fields": ["price"], "confidence": {"overall": 0.4}},
    {"category_en": f"Sweets QA {n}", "category_ar": f"حلويات {n}", "name_en": f"Existing QA {n}", "name_ar": f"موجود {n}", "price": 5, "confidence": {"overall": 0.9}},
    {"name_en": f"Breakfast box {n}", "name_ar": f"بوكس فطور {n}", "price": 30, "possible_combo": True, "confidence": {"overall": 0.9}},
    {"name_en": "", "name_ar": "", "price": 3, "confidence": {"overall": 0.1}}]}}]}
class Fake(BaseHTTPRequestHandler):
    def do_POST(self):
        seen.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        out = json.dumps(ANSWER).encode(); self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass
threading.Thread(target=HTTPServer(("127.0.0.1", 5392), Fake).serve_forever, daemon=True).start()

fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
def sql(db, q): return subprocess.run(["sudo", "-u", "postgres", "psql", "-d", db, "-Atc", q], capture_output=True, text=True).stdout.strip()

at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]
call("PUT", "/api/sa/settings/ai", {"apiKey": "sk-ant-test-" + "y" * 34}, at)
call("PUT", "/api/sa/ai-menu/config", {"enabled": True, "killSwitch": False, "maxUploads": 12, "maxFileMb": 10, "clientMonthlyBudgetUsd": 10}, at)
call("PUT", "/api/sa/ai-menu/clients/1", {"enabled": True, "monthlyBudgetUsd": 10}, at)
sql("CLIENT_POS1", "delete from core.menu_correction; delete from core.menu_upload_file; delete from core.menu_upload; delete from core.menu_import;")
l = call("POST", "/api/auth/login", {"identifier": "khalid@najd.sa", "password": "Nazad@1234"})
ct = call("POST", "/api/auth/verify", {"challengeId": l["challengeId"], "code": "1234"})["accessToken"]
existing = call("POST", "/api/catalog/items", {"kind": "product", "nameEn": f"Existing QA {n}", "nameAr": f"موجود {n}", "priceH": 400, "costH": 0, "showOnPos": True, "status": "active"}, ct)

from PIL import Image
img = Image.new("RGB", (2400, 1800), "white"); f = tempfile.NamedTemporaryFile(suffix=".png", delete=False); img.save(f.name)

def sign_in(pg):
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email").or_(pg.get_by_role("tab", name="البريد الإلكتروني"))
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
    pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1: otp.first.fill("1234")
    else:
        for i, c in enumerate("1234"): otp.nth(i).fill(c)
    pg.wait_for_timeout(5000)

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(pg.url + " :: " + str(e)[:120]))
    sign_in(pg)
    pg.goto(B + "/catalog/import"); pg.wait_for_selector("[data-testid=menu-import]"); pg.wait_for_timeout(2000)
    check("allowance counter shown", "0 / 12 files used" in pg.get_by_test_id("allowance").inner_text(), pg.get_by_test_id("allowance").inner_text() if pg.get_by_test_id("allowance").count() else "missing")
    check("photo, PDF and camera are on", all(pg.locator(f"[data-method={m}]").is_enabled() for m in ("image", "pdf", "camera")))
    pg.locator("[data-method=image]").click(); pg.wait_for_selector("[data-testid=menu-import-files]")
    pg.get_by_test_id("file-input").set_input_files(f.name); pg.wait_for_timeout(500)
    check("file listed with what is left", pg.get_by_test_id("file-list").locator("li").count() == 1 and "11 of 12" in pg.get_by_test_id("files-left").inner_text())
    pg.get_by_test_id("upload-files").click()
    pg.wait_for_selector("[data-testid=menu-import-processing]", timeout=30000)
    check("stage list shown (no percentage bar)", pg.get_by_test_id("file-stages").count() == 1 and "%" not in pg.get_by_test_id("file-stages").inner_text())
    pg.wait_for_selector("[data-testid=go-review]", timeout=60000)
    stats = pg.get_by_test_id("read-stats").inner_text()
    check("stats after reading", "6" in stats and "2" in stats, stats)
    src = seen[-1]["messages"][0]["content"][0]["source"] if seen else {}
    raw = base64.b64decode(src.get("data", ""))
    check("the photo was shrunk to a JPEG before upload", src.get("media_type") == "image/jpeg" and raw[:3] == b"\xff\xd8\xff" and len(raw) < 400_000, (src.get("media_type"), len(raw)))
    pg.get_by_test_id("go-review").click(); pg.wait_for_selector("[data-testid=menu-import-review]"); pg.wait_for_timeout(800)

    tree = pg.get_by_test_id("review-tree")
    check("tree: two categories plus 'No category'", tree.get_by_test_id("tree-category").count() == 3, tree.get_by_test_id("tree-category").count())
    fw = pg.locator("[data-testid=import-row]", has_text=f"Flat white {n}")
    check("sizes on one item: 'Small 14 · Large 17'", "Small 14" in fw.inner_text() and "Large 17" in fw.inner_text(), fw.inner_text())
    check("flags: translated, unsure, maybe a combo",
          pg.locator("[data-testid=import-row]", has_text=f"Saffron tea {n}").get_by_text("Translated").count() == 1
          and pg.locator("[data-testid=import-row]", has_text=f"Date cake {n}").get_by_text("Unsure").count() == 1
          and pg.locator("[data-testid=import-row]", has_text=f"Breakfast box {n}").get_by_text("Maybe a combo").count() == 1)
    check("an entry with no name is set aside (skipped)", pg.locator("[data-testid=import-row][data-status=failed][data-action=skip]").count() == 1)
    check("a look-alike of an existing item is held", pg.get_by_test_id("dupes-alert").count() == 1 and not pg.get_by_test_id("import-next").is_enabled())
    pg.locator("[data-testid=import-row]", has_text=f"Existing QA {n}").locator("[data-decision=skip]").click()
    check("missing price blocks saving", pg.get_by_test_id("broken-alert").count() == 1 and not pg.get_by_test_id("import-next").is_enabled())
    dc = pg.locator("[data-testid=import-row]", has_text=f"Date cake {n}")
    dc.get_by_test_id("row-toggle").click(); dc.locator("[data-field=price]").fill("12.5"); pg.wait_for_timeout(300)
    check("price filled: saving allowed", pg.get_by_test_id("import-next").is_enabled())
    fw.get_by_test_id("row-toggle").click(); fw.get_by_test_id("variant-row").nth(1).locator("[data-field=variantPrice]").fill("18"); pg.wait_for_timeout(300)
    pg.screenshot(path="/tmp/r22_review_phone.png", full_page=True)

    pg.set_viewport_size({"width": 1440, "height": 900}); pg.wait_for_timeout(500)
    check("desktop: summary in one row", pg.get_by_test_id("review-summary").bounding_box()["height"] < 120, pg.get_by_test_id("review-summary").bounding_box())
    pg.screenshot(path="/tmp/r22_review_desktop.png", full_page=True)
    pg.get_by_test_id("import-next").click(); pg.wait_for_selector("[data-testid=import-summary]")
    summary = pg.get_by_test_id("import-summary").inner_text()
    check("confirm shows what will happen", "New items" in summary and "Rows skipped" in summary, summary)
    pg.get_by_test_id("import-confirm").click(); pg.wait_for_selector("[data-testid=menu-import-done]", timeout=30000)
    done = pg.get_by_test_id("imported-list").inner_text()
    check("done: 4 items listed with 'Customise'", pg.get_by_test_id("imported-list").locator("button").count() == 4, done)

    items = call("GET", "/api/catalog/items?pageSize=500&status=all", token=ct)
    rows = items.get("items", items) if isinstance(items, dict) else items
    fwi = next((x for x in rows if x.get("nameEn") == f"Flat white {n}"), None)
    grp = (fwi or {}).get("modifierGroups") or [{}]
    check("saved with one size group (14 / +4) and the edited price", fwi and fwi["priceH"] == 1400 and grp[0].get("kind") == "size" and [o["priceDeltaH"] for o in grp[0]["options"]] == [0, 400], fwi)
    check("the existing item was left alone", next(x for x in rows if x["id"] == existing["id"])["priceH"] == 400)
    check("saved on the server catalog with its source", (fwi or {}).get("import", {}).get("source") == "ai")

    # Arabic, right to left: the history lists the imported batch
    ctx_ar = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    ctx_ar.add_init_script("localStorage.setItem('app.language','ar')")
    pg = ctx_ar.new_page(); pg.on("pageerror", lambda e: errs.append(pg.url + " :: " + str(e)[:120]))
    sign_in(pg)
    pg.goto(B + "/catalog/import"); pg.wait_for_selector("[data-testid=menu-import]"); pg.wait_for_timeout(2000)
    check("Arabic page is right to left", pg.evaluate("document.documentElement.dir") == "rtl")
    check("history lists the import", pg.get_by_test_id("import-history").count() == 1 and "تم الاستيراد" in pg.get_by_test_id("import-history").inner_text())
    pg.screenshot(path="/tmp/r22_setup_ar.png", full_page=True)
    check("no page errors", not errs, errs)
    b.close()

print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
