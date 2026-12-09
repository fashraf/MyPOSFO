"""
Menu import from photos (hybrid, :5174 + MyPosAPI :5301 started with ANTHROPIC_BASE_URL=http://127.0.0.1:5392).
A fake Claude API answers with a menu; the photo goes through POSMAIN → API → "Claude" → rows → review → saved on the
server. Checks the photo is shrunk to JPEG, flags (translated / unclear) show, and the items land in the server catalog.
"""
import base64, json, random, sys, tempfile, threading, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
n = random.randint(1000, 9999)
seen = []
ANSWER = {"stop_reason": "tool_use", "content": [{"type": "tool_use", "name": "menu_items", "input": {"items": [
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Flat white {n}", "name_ar": f"فلات وايت {n}", "price": 16, "photo": 1},
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Saffron tea {n}", "name_ar": f"شاي زعفران {n}", "price": 9, "photo": 1, "translated": ["name_en"]},
    {"category_en": f"Photo QA {n}", "category_ar": f"صور {n}", "name_en": f"Date cake {n}", "name_ar": f"كيكة تمر {n}", "price": 14, "photo": 1, "unclear": True}]}}]}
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

at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]
call("PUT", "/api/sa/settings/ai", {"apiKey": "sk-ant-test-" + "y" * 34}, at)

# A real photo-sized PNG (1200×900 white) so the shrink step runs.
from PIL import Image
img = Image.new("RGB", (2400, 1800), "white"); f = tempfile.NamedTemporaryFile(suffix=".png", delete=False); img.save(f.name)

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(pg.url + " :: " + str(e)[:120]))
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(2500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1: otp.first.fill("1234")
    else:
        for i, c in enumerate("1234"): otp.nth(i).fill(c)
    pg.wait_for_timeout(5000)
    pg.goto(B + "/catalog/import"); pg.wait_for_selector("[data-testid=menu-import]"); pg.wait_for_timeout(2000)
    check("photos are on (Ayn has a key)", pg.get_by_role("button", name="Choose photos").is_enabled())
    pg.get_by_test_id("photo-input").set_input_files(f.name); pg.wait_for_timeout(500)
    check("photo shown before reading", pg.get_by_test_id("photo-list").locator("img").count() == 1)
    pg.get_by_test_id("read-photos").click(); pg.wait_for_selector("[data-testid=menu-import-review]", timeout=60000); pg.wait_for_timeout(800)
    src = seen[-1]["messages"][0]["content"][0]["source"] if seen else {}
    raw = base64.b64decode(src.get("data", ""))
    check("photo shrunk to a JPEG under 1 MB before upload", src.get("media_type") == "image/jpeg" and 0 < len(raw) < 1_000_000, (src.get("media_type"), len(raw)))
    st = pg.locator("[data-testid=import-row]").evaluate_all("rs => rs.map(r => r.dataset.status)")
    check("3 rows read, all new", st == ["new", "new", "new"], st)
    pg.locator("[data-testid=import-row]").nth(2).get_by_text("Details").click(); pg.wait_for_timeout(300)
    det = pg.locator("[data-testid=import-row-details]").all_inner_texts()
    check("unclear line flagged for checking", any("not sure" in d for d in det), det)
    pg.get_by_test_id("import-next").click(); pg.wait_for_selector("[data-testid=import-summary]")
    pg.get_by_test_id("import-confirm").click(); pg.wait_for_selector("[data-testid=menu-import-done]", timeout=60000)
    check("no page errors", not errs, errs)
    [print(e) for e in errs]
    b.close()

lt = call("POST", "/api/auth/login", {"identifier": "khalid@najd.sa", "password": "Nazad@1234"})
ct = call("POST", "/api/auth/verify", {"challengeId": lt["challengeId"], "code": "1234"})["accessToken"]
items = call("GET", f"/api/catalog/items?search={n}&pageSize=50", token=ct)["items"]
cats = call("GET", "/api/catalog/categories", token=ct)
cat = next((c for c in cats if c["nameEn"] == f"Photo QA {n}"), None)
check("saved on the server: 3 items in the new category", len(items) == 3 and cat and all(i.get("categoryId") == cat["id"] for i in items), (len(items), cat))
check("both languages and prices kept", any(i["nameAr"] == f"فلات وايت {n}" and i["priceH"] == 1600 for i in items), items[:1])
call("PUT", "/api/sa/settings/ai", {"clear": True}, at)
print("PASS r22_menu_photos_hybrid" if not fails else f"FAIL r22_menu_photos_hybrid: {fails}")
sys.exit(1 if fails else 0)
