"""
QR size, part 2 (root cause): a printer saved with its own QR size overrode Ayn → Settings → QR code, so raising the
size in Ayn changed nothing on that printer's bills. And the QR on the order-complete screen was a fixed 88 px, too
small for a customer to scan from the screen.
Now: Ayn's size wins whenever it is set (a printer's own size only applies while Ayn has none); the on-screen QR is at
least 140 px and opens full screen on tap.
A: hybrid :5174 + API :5301.  B: mock :5173 (a sale at the till).
"""
import json, sys, urllib.request
from playwright.sync_api import sync_playwright

H, M, API = "http://localhost:5174", "http://localhost:5173", "http://127.0.0.1:5301"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]

def login(pg, base, email, pw, otp=True):
    pg.goto(base + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill(email); pg.locator("input[autocomplete=current-password]").fill(pw)
    pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    if otp:
        o = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
        if o.count() == 1: o.first.fill("1234")
        elif o.count() > 1:
            for i, c in enumerate("1234"): o.nth(i).fill(c)
    pg.wait_for_timeout(5000)

SIZE = "async (own) => { for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100)); localStorage.removeItem('pos.printDefaults'); return window.__pos.printDefaults.receiptQrSize(own); }"
with sync_playwright() as p:
    b = p.chromium.launch()
    call("PUT", "/api/sa/settings/qr", {"widthPx": 480, "heightPx": 480}, at)
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); login(pg, H, "khalid@najd.sa", "Nazad@1234")
    got = pg.evaluate(SIZE, 160)
    check("Ayn 480 px + a printer saved with 160 px → the bill prints 480 px", got == 480, got)
    ctx.close()
    call("PUT", "/api/sa/settings/qr", {"widthPx": None, "heightPx": None}, at)
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); login(pg, H, "khalid@najd.sa", "Nazad@1234")
    got = pg.evaluate(SIZE, 160)
    check("Ayn empty → the printer's own 160 px applies", got == 160, got)
    ctx.close()

    for vw, vh in ((1280, 900), (360, 720)):
        ctx = b.new_context(viewport={"width": vw, "height": vh}); ctx.add_init_script("localStorage.setItem('app.language','en')")
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
        login(pg, M, "owner@lazeez.sa", "Demo@1234", otp=False)
        name = f"QR item {vw}"
        pg.evaluate("""async (name) => { for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100));
          await window.__pos.catalogService.create({ kind:'service', nameAr:name, nameEn:name, categoryId:null, description:'', priceH:1500, costH:0, showOnPos:true, status:'active', durationMinutes:null }); }""", name)
        pg.goto(M + "/pos"); pg.wait_for_timeout(3500)
        pg.get_by_role("button", name=name).first.click(); pg.wait_for_timeout(600)
        if pg.get_by_role("button", name="Charge").count() == 0 and pg.locator("button", has_text="View cart").count(): pg.locator("button", has_text="View cart").first.click()
        pg.get_by_role("button", name="Charge").first.click(); pg.wait_for_timeout(800)
        pg.get_by_role("button", name="Exact").click()
        pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(700)
        if pg.get_by_role("button", name="Place order").count(): pg.get_by_role("button", name="Place order").click()
        pg.wait_for_timeout(3000)
        summ = pg.locator("summary", has_text="ZATCA")
        if summ.count() and not pg.get_by_test_id("qr-zoom").first.is_visible(): summ.first.click(); pg.wait_for_timeout(400)
        z = pg.get_by_test_id("qr-zoom")
        w = z.first.bounding_box()["width"] if z.count() else 0
        check(f"{vw}px: on-screen QR is at least 140 px (was 88)", w >= 140, w)
        if z.count():
            z.first.click(); pg.wait_for_timeout(400)
            big = pg.get_by_test_id("qr-zoomed").locator("div").first.bounding_box()
            check(f"{vw}px: tap shows it full screen", big and big["width"] >= min(300, vw * 0.8), big)
            pg.screenshot(path=f"/tmp/r26_{vw}.png")
            pg.get_by_test_id("qr-zoomed").click(); pg.wait_for_timeout(300)
            check(f"{vw}px: tap again closes it", pg.get_by_test_id("qr-zoomed").count() == 0)
        check(f"{vw}px: no page errors", not errs, errs)
        ctx.close()
    b.close()
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
