"""
Subscriptions in POSMAIN (hybrid :5174 + MyPosAPI :5301 started with MOYASAR_BASE_URL=http://127.0.0.1:5393).
A fake Moyasar runs here: its "payment page" marks the invoice paid and sends the customer back like the real one.
Checks on a phone (360 px) and desktop, English and Arabic:
  Free → plans table (Free / Basic / Management, 11 features + the sales cap row), locked pages show an upgrade
  card, a coupon in the quote, Pay → Moyasar → back → the server checks → Basic active; expired → red banner that
  cannot be hidden and the status says "no new shifts"; trial ending → amber banner.
"""
import base64, json, sys, threading, time, urllib.parse, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
SK = "sk_test_" + uuid.uuid4().hex
invoices = {}
class Fake(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        out = json.dumps(obj).encode(); self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(out)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        iid = str(uuid.uuid4())
        invoices[iid] = {"id": iid, "status": "initiated", "amount": body["amount"], "currency": body["currency"], "url": f"http://127.0.0.1:5393/pay/{iid}",
                         "success_url": body["success_url"], "payments": []}
        self._send(201, invoices[iid])
    def do_GET(self):
        if self.path.startswith("/pay/"):
            inv = invoices[self.path.split("/")[2]]
            inv["status"] = "paid"; inv["payments"] = [{"id": "pay_1", "status": "paid"}]
            self.send_response(302); self.send_header("Location", inv["success_url"]); self.end_headers(); return
        iid = self.path.rsplit("/", 1)[-1]
        self._send(200, invoices[iid]) if iid in invoices else self._send(404, {})
    def log_message(self, *a): pass
threading.Thread(target=HTTPServer(("127.0.0.1", 5393), Fake).serve_forever, daemon=True).start()

fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]
call("PUT", "/api/sa/billing/settings", {"config": {"trialDays": 15, "graceHours": 24, "keepPriceDays": 7, "mode": "test", "checkoutMode": "invoice", "methods": ["creditcard"], "networks": ["mada"]}, "secretKey": SK, "webhookSecret": "wh_x"}, at)
code = "QA" + uuid.uuid4().hex[:6].upper()
call("POST", "/api/sa/billing/coupons", {"code": code, "kind": "amount", "value": 9, "oncePerClient": True}, at)
call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Free", "reason": "QA browser"}, at)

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
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 360, "height": 740}, is_mobile=True, has_touch=True)
    ctx.add_init_script("localStorage.setItem('app.language','en'); localStorage.removeItem('sub.banner.hidden')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
    sign_in(pg)
    pg.goto(B + "/finance/expenses"); pg.wait_for_timeout(2500)
    check("Free: expenses page shows the upgrade card", pg.get_by_test_id("locked-feature").count() == 1 and pg.get_by_test_id("locked-feature").get_attribute("data-feature") == "inventory_expenses")
    pg.goto(B + "/subscription"); pg.wait_for_selector("[data-testid=plan-cards]", timeout=20000); pg.wait_for_timeout(800)
    rows = pg.get_by_test_id("plan-table").locator("tbody tr").count()
    check("plans table: 3 plans, 11 features + no-cap row; a card per plan", pg.locator("th[data-plan]").count() == 3 and rows == 12 and pg.locator("[data-plan-card]").count() == 3, rows)
    check("status: Free", pg.get_by_test_id("sub-status").get_attribute("data-status") == "free")
    check("phone: the page does not scroll sideways", pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), pg.evaluate("[document.documentElement.scrollWidth, window.innerWidth]"))
    pg.screenshot(path="/tmp/r23_plans_phone.png", full_page=True)
    pg.get_by_test_id("coupon").fill(code)
    pg.get_by_test_id("choose-Basic").click(); pg.wait_for_selector("[data-testid=quote]")
    q = pg.get_by_test_id("quote").inner_text()
    check("quote: 59 − 9 coupon = 50", "59" in q and "−9" in q and "50 SAR" in q, q)
    pg.get_by_test_id("pay").click()
    pg.wait_for_url("**/subscription?paid=*", timeout=20000)
    pg.wait_for_function("document.querySelector('[data-testid=sub-status]')?.dataset.status === 'active'", timeout=40000)
    check("back from Moyasar: the server confirmed, Basic is active", "Basic" in pg.get_by_test_id("sub-status").inner_text(), pg.get_by_test_id("sub-status").inner_text())
    pg.wait_for_timeout(1500)
    check("payment listed", pg.get_by_test_id("sub-invoices").count() == 1 and "Paid" in pg.get_by_test_id("sub-invoices").inner_text())
    pg.goto(B + "/finance/expenses"); pg.wait_for_timeout(2500)
    check("Basic: expenses open now", pg.get_by_test_id("locked-feature").count() == 0)
    pg.goto(B + "/finance/profit-loss"); pg.wait_for_timeout(2000)
    check("Basic: profit reports still locked (Management)", pg.get_by_test_id("locked-feature").get_attribute("data-feature") == "profit_reports")

    past = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 3 * 86400))
    call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Basic", "cycle": "monthly", "endsUtc": past, "reason": "QA expired"}, at)
    pg.goto(B + "/subscription"); pg.wait_for_timeout(3000)
    banner = pg.get_by_test_id("sub-banner")
    check("expired: red banner, cannot be hidden", banner.get_attribute("data-warning") == "expired" and banner.get_by_role("button").count() == 0, banner.inner_text() if banner.count() else "none")
    check("expired (grace over): status says no new shifts and selling paused", "No new shifts, and selling is paused" in pg.get_by_test_id("sub-status-text").inner_text())
    pg.screenshot(path="/tmp/r23_expired_phone.png", full_page=True)

    soon = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 2 * 86400))
    call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Management", "trial": True, "endsUtc": soon, "reason": "QA trial"}, at)
    ctx2 = b.new_context(viewport={"width": 1440, "height": 900})
    ctx2.add_init_script("localStorage.setItem('app.language','ar'); localStorage.removeItem('sub.banner.hidden')")
    pg = ctx2.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
    sign_in(pg)
    pg.goto(B + "/subscription"); pg.wait_for_selector("[data-testid=plan-cards]", timeout=20000); pg.wait_for_timeout(1500)
    check("Arabic: right to left", pg.evaluate("document.documentElement.dir") == "rtl")
    check("trial ending: amber banner that can be hidden", pg.get_by_test_id("sub-banner").get_attribute("data-warning") == "trial_ending" and pg.get_by_test_id("sub-banner").get_by_role("button").count() == 1)
    pg.screenshot(path="/tmp/r23_trial_desktop_ar.png", full_page=True)
    check("no page errors", not errs, errs)
    b.close()

call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Management", "cycle": "annual", "endsUtc": "2027-12-31T00:00:00Z", "reason": "QA reset"}, at)
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
