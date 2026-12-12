"""
QR size on the bill (hybrid :5174 + API :5301). Root cause of the bug: the bill printed from Sales (and the browser
print dialog) built the receipt without the platform QR size, so it was always the fixed 34 mm whatever was set in
Ayn → Settings → QR code. Now: set 480 px in Ayn → the bill's QR is 60 mm (480 px / 8 dots per mm); set 200 → 25 mm.
"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]

def qr_mm(pg):
    pg.goto(B + "/sales"); pg.wait_for_timeout(3000)
    pg.locator("tbody tr", has_text="2026").first.click(); pg.wait_for_timeout(1500)
    pg.get_by_role("button", name=re.compile("^Print")).first.click(); pg.wait_for_timeout(2500)
    html = pg.locator("iframe").first.get_attribute("srcdoc") or ""
    m = re.search(r"\.qr \{ width: (\d+)mm", html)
    return int(m.group(1)) if m else None, "<svg" in html

with sync_playwright() as p:
    b = p.chromium.launch()
    for px, mm in ((480, 60), (200, 25)):
        call("PUT", "/api/sa/settings/qr", {"widthPx": px, "heightPx": px}, at)
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script("localStorage.setItem('app.language','en'); localStorage.removeItem('pos.printDefaults')")
        pg = ctx.new_page()
        pg.goto(B + "/login"); pg.wait_for_timeout(1500)
        tab = pg.get_by_role("tab", name="Email")
        if tab.count(): tab.first.click()
        pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
        pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(2500)
        otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
        if otp.count() == 1: otp.first.fill("1234")
        else:
            for i, c in enumerate("1234"): otp.nth(i).fill(c)
        pg.wait_for_timeout(5000)
        got, has_qr = qr_mm(pg)
        check(f"Ayn QR {px} px → bill from Sales prints a {mm} mm QR", got == mm and has_qr, (got, has_qr))
        ctx.close()
    call("PUT", "/api/sa/settings/qr", {"widthPx": None, "heightPx": None}, at)
    b.close()
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
