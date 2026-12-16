"""
Terms of use and cancelling (hybrid :5174 + MyPosAPI :5301 with MOYASAR_BASE_URL=:5393, a fake Moyasar runs here).
- Sign-in page: "By signing in you agree to the Terms of use and the Cancellation policy"; the dialog opens on the
  10-point summary (Summarise), the full text and the policy, in English or Arabic.
- A new version published in Ayn → after sign-in the summary, a tick and Accept; accepted once, not asked again.
- Footer: Terms of use · Cancellation policy on every page.
- Subscription (yearly Basic, 40 days in): Cancel subscription → your time with Nazad + Excel report → what you lose →
  the refund (months used at the monthly price, 10 % fee, back to the card) → reason + tick → cancelled, now on Free.
- Monthly plan: cancel at the end date → "ends on …" note → Keep my subscription.
- Arabic and a 360 px phone.
"""
import base64, json, re, subprocess, sys, threading, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
SK = "sk_test_" + uuid.uuid4().hex
payments, refunds = {}, []

class Fake(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        out = json.dumps(obj).encode(); self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(out)
    def _ok(self): return self.headers.get("Authorization") == "Basic " + base64.b64encode((SK + ":").encode()).decode()
    def do_GET(self):
        if not self._ok(): return self._send(401, {"message": "Invalid authorization credentials"})
        path = self.path.split("?")[0]
        if path == "/v1/payments": return self._send(200, {"payments": []})
        pid = path.rsplit("/", 1)[-1]
        self._send(200, payments[pid]) if pid in payments else self._send(404, {"message": "Object not found"})
    def do_POST(self):
        if not self._ok(): return self._send(401, {"message": "Invalid authorization credentials"})
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        parts = self.path.split("/")
        if len(parts) == 5 and parts[4] == "refund" and parts[3] in payments:
            refunds.append((parts[3], body.get("amount"))); return self._send(200, {**payments[parts[3]], "refunded": body.get("amount")})
        self._send(404, {"message": "Object not found"})
    def log_message(self, *a): pass
threading.Thread(target=HTTPServer(("127.0.0.1", 5393), Fake).serve_forever, daemon=True).start()

fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e: return json.loads(e.read() or b"null")
def sql(q): return subprocess.run(["sudo", "-u", "postgres", "psql", "-d", "MYPOS_CONTROL", "-Atc", q], capture_output=True, text=True).stdout.strip()

at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]
call("PUT", "/api/sa/billing/settings", {"config": {"trialDays": 15, "graceHours": 24, "keepPriceDays": 7, "publishableKey": "pk_test_" + "q" * 30, "checkoutMode": "form",
     "methods": ["creditcard", "applepay", "stcpay"], "networks": ["mada", "visa", "mastercard"], "applePayLabel": "Nazad"}, "secretKey": SK, "webhookSecret": "wh_x"}, at)
call("PUT", "/api/sa/billing/cancellation-policy", {"moneyBackDays": 7, "monthly": "period_end", "annual": "used_months", "countMonthAfterDays": 15, "feePct": 10,
     "feeFixedH": 0, "minRefundH": 1000, "reviewRefunds": True, "dataDays": 90}, at)
# A new version of the terms, so this run sees the acceptance step.
d = call("POST", "/api/sa/legal", token=at); draft = call("GET", f"/api/sa/legal/{d['docId']}", token=at)
call("POST", f"/api/sa/legal/{d['docId']}/publish", {**{k: draft[k] for k in ("version", "titleEn", "titleAr", "bodyEn", "bodyAr", "summary")}, "changeNote": "QA browser run", "requireAccept": True}, at)

# A yearly Basic plan paid 40 days ago (through the API, as the payment tests do).
l = call("POST", "/api/auth/login", {"identifier": "khalid@najd.sa", "password": "Nazad@1234"})
ct = call("POST", "/api/auth/verify", {"challengeId": l["challengeId"], "code": "1234"})["accessToken"]
sql("update control.billing_invoice set status='cancelled' where status='pending' and tenant_id=1")
sql("update control.billing_invoice set period_end_utc = now() - interval '1 day' where tenant_id=1 and status='paid' and period_end_utc > now()")
sql("update control.tenant set cancel_at_period_end=false where tenant_id=1")
call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Free", "reason": "QA r29"}, at)
def buy(cycle, days_in):
    co = call("POST", "/api/business/billing/checkout", {"plan": "Basic", "cycle": cycle, "returnUrl": B}, ct)
    pid = str(uuid.uuid4()); f = co["form"]
    payments[pid] = {"id": pid, "status": "paid", "amount": f["amount"], "fee": 100, "currency": "SAR", "description": f["description"], "metadata": f["metadata"],
                     "source": {"type": "creditcard", "company": "mada", "number": "4201-32XX-XXXX-1010", "reference_number": "1254", "message": "APPROVED", "authorization_code": "A1"}}
    call("POST", f"/api/business/billing/invoices/{co['invoiceId']}/payment", {"stage": "completed", "paymentId": pid, "status": "paid", "method": "creditcard"}, ct)
    span = "1 year" if cycle == "annual" else "1 month"
    sql(f"update control.billing_invoice set period_start_utc = now() - interval '{days_in} days', period_end_utc = now() - interval '{days_in} days' + interval '{span}', paid_at_utc = now() - interval '400 days' where invoice_id={co['invoiceId']}")
    sql(f"update control.tenant set subscription_starts = now() - interval '{days_in} days', subscription_ends = now() - interval '{days_in} days' + interval '{span}' where tenant_id=1")
    sql("update control.billing_invoice set paid_at_utc = least(paid_at_utc, now() - interval '400 days') where tenant_id=1 and status='paid'")
    return co["invoiceId"], pid
inv, pid = buy("annual", 40)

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
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True); ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))

    # ------------------------------------------------ sign-in page
    pg.goto(B + "/login"); pg.wait_for_selector("[data-testid=signin-terms]", timeout=20000)
    line = pg.get_by_test_id("signin-terms").inner_text()
    check("sign-in: 'By signing in you agree to the Terms of use and the Cancellation policy'", "By signing in you agree to the" in line and "Terms of use" in line and "Cancellation policy" in line, line)
    pg.get_by_test_id("signin-terms").get_by_text("Terms of use").click(); pg.wait_for_selector("[data-testid=legal-summary]", timeout=15000)
    pts = pg.locator("[data-testid=legal-summary] li")
    check("dialog opens on the 10-point summary with icons", pts.count() == 10 and pg.locator("[data-testid=legal-summary] li svg").count() >= 10, pts.count())
    pg.screenshot(path="/tmp/r29_summary.png")
    pg.locator("[data-tab=terms]").click(); pg.wait_for_timeout(400)
    check("full terms: articles as headings", pg.locator("[data-legal-heading]").count() >= 30 and "Article 7 Subscriptions and Fees" in pg.locator("[data-testid=legal-dialog]").locator("xpath=..").inner_text())
    pg.get_by_test_id("legal-lang").click(); pg.wait_for_timeout(300)
    check("switch to Arabic inside the dialog", pg.locator("[dir=rtl] [data-legal-heading]").first.inner_text().startswith("التمهيد"), pg.locator("[data-legal-heading]").first.inner_text())
    pg.locator("[data-tab=cancellation]").click(); pg.wait_for_timeout(500)
    check("cancellation policy tab (from Ayn's settings)", "سياسة الإلغاء والاسترداد" in pg.locator("[data-legal-heading]").first.inner_text())
    pg.keyboard.press("Escape")

    # ------------------------------------------------ acceptance after sign-in
    sign_in(pg)
    try: pg.wait_for_selector("[data-testid=terms-gate]", timeout=15000); gate = True
    except Exception: gate = False
    check("after sign-in: the new version asks to be accepted (summary + what changed)", gate and "QA browser run" in pg.get_by_test_id("terms-gate").inner_text())
    check("Accept stays off until the box is ticked", pg.get_by_test_id("terms-accept").is_disabled())
    pg.screenshot(path="/tmp/r29_gate.png")
    pg.get_by_test_id("terms-tick").check(); pg.get_by_test_id("terms-accept").click(); pg.wait_for_timeout(1500)
    check("accepted: the step closes", pg.get_by_test_id("terms-gate").count() == 0)
    pg.reload(); pg.wait_for_timeout(4000)
    check("not asked again after a reload", pg.get_by_test_id("terms-gate").count() == 0)
    pg.goto(B + "/settings"); pg.wait_for_timeout(2500)
    check("footer: Terms of use · Cancellation policy", pg.get_by_test_id("legal-links").count() >= 1 and "Terms of use" in pg.get_by_test_id("legal-links").first.inner_text())

    # ------------------------------------------------ cancel a yearly plan, 40 days in
    pg.goto(B + "/subscription"); pg.wait_for_selector("[data-testid=cancel-open]", timeout=20000)
    pg.get_by_test_id("cancel-open").click(); pg.wait_for_selector("[data-testid=cancel-journey]", timeout=20000)
    j = pg.get_by_test_id("cancel-journey").inner_text()
    check("step 1: your time with Nazad (since, orders, sales, users, branches, items)", all(w in j for w in ["With Nazad since", "Orders", "Sales", "Active users", "Branches", "Items"]), j[:300])
    with pg.expect_download(timeout=30000) as dl:
        pg.get_by_test_id("cancel-excel").click()
    check("Excel activity report downloads", dl.value.suggested_filename.endswith(".xlsx"), dl.value.suggested_filename)
    pg.screenshot(path="/tmp/r29_journey.png")
    pg.get_by_test_id("cancel-next").click(); pg.wait_for_selector("[data-testid=cancel-lose]")
    lose = pg.get_by_test_id("cancel-lose").inner_text()
    check("step 2: features you lose and what stays", "Features you will lose" in lose and "Basic inventory" in lose and "What stays" in lose, lose[:300])
    pg.get_by_test_id("cancel-next").click(); pg.wait_for_selector("[data-testid=cancel-refund]")
    q = call("GET", "/api/business/billing/cancel", token=ct)["quote"]
    total = pg.get_by_test_id("refund-total").inner_text()
    expect = f"{q['refundH'] / 100:,.2f}".rstrip("0").rstrip(".")
    check("step 3: cancel now recommended, refund shown = server's amount", pg.locator("[data-mode=now][aria-checked=true]").count() == 1 and expect in total.replace(",", ""), (total, q["refundH"]))
    bd = pg.get_by_test_id("refund-breakdown").inner_text()
    check("breakdown: paid, used (days), fee 10%, back to the card", "Paid" in bd and "Used (" in bd and "Cancellation fee (10%)" in bd and "4201-32XX-XXXX-1010" in bd and "within 1 working day" in bd, bd)
    check("cannot cancel before a reason and the tick", pg.get_by_test_id("cancel-submit").is_disabled())
    pg.locator("[data-reason=too_expensive]").click(); pg.get_by_test_id("cancel-sure").check()
    pg.screenshot(path="/tmp/r29_refund.png")
    pg.get_by_test_id("cancel-submit").click(); pg.wait_for_selector("[data-testid=cancel-done]", timeout=20000)
    done = pg.get_by_test_id("cancel-done").inner_text()
    check("done: cancelled, amount back to the card, checked within 1 working day", "Your subscription is cancelled." in done and "comes back" in done and "1 working day" in done, done)
    pg.get_by_test_id("cancel-close").click(); pg.wait_for_timeout(2500)
    check("now on Free", pg.get_by_test_id("sub-status").get_attribute("data-status") == "free")
    check("refund waits in Ayn (review)", sql(f"select status from control.billing_refund where invoice_id={inv}") == "review")

    # ------------------------------------------------ monthly: cancel at the end, then keep it (Arabic, phone)
    buy("monthly", 20)
    ctx2 = b.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True)
    ctx2.add_init_script("localStorage.setItem('app.language','ar')")
    ph = ctx2.new_page(); ph.on("pageerror", lambda e: errs.append(str(e)[:200]))
    sign_in(ph)
    ph.goto(B + "/subscription"); ph.wait_for_selector("[data-testid=cancel-open]", timeout=20000)
    ph.get_by_test_id("cancel-open").click(); ph.wait_for_selector("[data-testid=cancel-journey]", timeout=20000)
    ph.get_by_test_id("cancel-next").click(); ph.get_by_test_id("cancel-next").click(); ph.wait_for_selector("[data-testid=cancel-refund]")
    check("monthly 20 days in: keep until the end is chosen, no refund", ph.locator("[data-mode=period_end][aria-checked=true]").count() == 1 and ph.get_by_test_id("refund-breakdown").count() == 0)
    check("Arabic: right to left, Arabic text", ph.evaluate("document.documentElement.dir") == "rtl" and "لماذا تغادر؟" in ph.get_by_test_id("cancel-refund").inner_text())
    check("phone: dialog fits the screen", ph.evaluate("document.documentElement.scrollWidth") <= 362)
    ph.screenshot(path="/tmp/r29_phone_ar.png")
    ph.locator("[data-reason=temporary]").click(); ph.get_by_test_id("cancel-sure").check(); ph.get_by_test_id("cancel-submit").click()
    ph.wait_for_selector("[data-testid=cancel-done]", timeout=20000); ph.get_by_test_id("cancel-close").click()
    try: ph.wait_for_selector("[data-testid=cancel-scheduled]", timeout=15000); sched = True
    except Exception: sched = False
    check("ends on its date: the note with 'Keep my subscription'", sched)
    ph.get_by_test_id("cancel-undo").click(); ph.wait_for_selector("[data-testid=cancel-open]", timeout=15000)
    check("Keep my subscription: back to renewing", ph.get_by_test_id("cancel-scheduled").count() == 0 and ph.get_by_test_id("cancel-open").count() == 1)
    check("no script errors", not errs, errs)
    b.close()
print("ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
