"""
Subscription payment with Moyasar's form inside POSMAIN (hybrid :5174 + MyPosAPI :5301 with MOYASAR_BASE_URL=:5393).
Moyasar's CDN script is replaced here by a stand-in with the same Moyasar.init contract (on_completed, callback_url):
it shows mada / Apple Pay / STC Pay buttons, creates the payment in the fake Moyasar API (so the server can fetch it),
calls on_completed, and for "3-D Secure" goes to callback_url?id=…&status=…&message=… like the real one.
Checks: your package (included / missing features, dates), the change preview (from → to, gained and lost features,
dates, price), paying by mada in the form, a declined card, a switch through the 3-D Secure return, STC Pay, the
payment list with receipt number, method, masked card, bank reference and every step. Phone 360 px and Arabic.
"""
import base64, json, sys, threading, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
API = "http://127.0.0.1:5301"
SK = "sk_test_" + uuid.uuid4().hex
PK = "pk_test_" + uuid.uuid4().hex
payments = {}

class Fake(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        out = json.dumps(obj).encode(); self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "*"); self.end_headers(); self.wfile.write(out)
    def do_OPTIONS(self): self._send(204, {})
    def do_POST(self):  # the stand-in form creates a payment (Moyasar does this with the publishable key)
        b = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        pid = str(uuid.uuid4())
        src = {"creditcard": {"type": "creditcard", "company": "mada", "number": "4201-32XX-XXXX-1010", "reference_number": "125478454231",
                              "authorization_code": "A1B2C3", "message": "APPROVED" if b["status"] == "paid" else "Insufficient funds", "token": "tok_x"},
               "applepay": {"type": "applepay", "company": "visa", "number": "4111-11XX-XXXX-1111", "reference_number": "500011112222", "message": "APPROVED"},
               "stcpay": {"type": "stcpay", "mobile": "0555555555", "reference_number": "stc_778899", "message": "Paid"}}[b["method"]]
        payments[pid] = {"id": pid, "status": b["status"], "amount": b["amount"], "currency": "SAR", "description": b["description"], "metadata": b["metadata"], "fee": 100, "source": src}
        self._send(201, payments[pid])
    def do_GET(self):
        if self.headers.get("Authorization") != "Basic " + base64.b64encode((SK + ":").encode()).decode(): return self._send(401, {"message": "Invalid authorization credentials"})
        path = self.path.split("?")[0]
        if path == "/v1/payments": return self._send(200, {"payments": []})
        pid = path.rsplit("/", 1)[-1]
        self._send(200, payments[pid]) if pid in payments else self._send(404, {"message": "Object not found"})
    def log_message(self, *a): pass
threading.Thread(target=HTTPServer(("127.0.0.1", 5393), Fake).serve_forever, daemon=True).start()

STAND_IN = """
window.Moyasar = { init(cfg) {
  const el = typeof cfg.element === 'string' ? document.querySelector(cfg.element) : cfg.element;
  window.__mysrCfg = cfg;
  const make = async (method, status, redirect) => {
    const r = await fetch('http://127.0.0.1:5393/v1/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, status, amount: cfg.amount, description: cfg.description, metadata: cfg.metadata }) });
    const p = await r.json();
    if (redirect) { location.href = cfg.callback_url + '&id=' + p.id + '&status=' + p.status + '&message=' + encodeURIComponent(p.source.message); return; }
    await cfg.on_completed(p);
  };
  el.innerHTML = '';
  for (const [label, m, s, red] of [['Pay with mada', 'creditcard', 'paid', false], ['Declined card', 'creditcard', 'failed', false],
      ['mada with 3-D Secure', 'creditcard', 'paid', true], ['Apple Pay', 'applepay', 'paid', false], ['STC Pay', 'stcpay', 'paid', false]]) {
    if ((m === 'creditcard' && !cfg.methods.includes('creditcard')) || (m !== 'creditcard' && !cfg.methods.includes(m))) continue;
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.dataset.mysr = label; b.onclick = () => make(m, s, red); el.appendChild(b);
  }
} };
"""

fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b"null")
at = call("POST", "/api/sa/auth/login", {"email": "admin@possa.local", "password": "Script@2026", "otp": "1234"})["accessToken"]
call("PUT", "/api/sa/billing/settings", {"config": {"trialDays": 15, "graceHours": 24, "keepPriceDays": 7, "publishableKey": PK, "checkoutMode": "form",
     "methods": ["creditcard", "applepay", "stcpay"], "networks": ["mada", "visa", "mastercard"], "applePayLabel": "Nazad"}, "secretKey": SK, "webhookSecret": "wh_x"}, at)
call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Free", "reason": "QA form browser"}, at)

def sign_in(pg, lang="en"):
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

def open_page(pg):
    pg.goto(B + "/subscription"); pg.wait_for_selector("[data-testid=plan-cards]", timeout=20000); pg.wait_for_timeout(1200)

def status(pg): return pg.get_by_test_id("sub-status").get_attribute("data-status")

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); ctx.add_init_script("localStorage.setItem('app.language','en')")
    ctx.route("https://cdn.moyasar.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript" if r.request.url.endswith(".js") else "text/css", body=STAND_IN if r.request.url.endswith(".js") else ""))
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    sign_in(pg); open_page(pg)

    inc = pg.get_by_test_id("sub-includes")
    check("your package: Free, 4 included features, 7 missing listed", status(pg) == "free" and inc.locator("[data-feature-on]").count() == 4 and "Not in your package (7)" in inc.inner_text(), inc.inner_text()[:200])

    pg.get_by_test_id("choose-Basic").click(); pg.wait_for_selector("[data-testid=quote]")
    q = pg.get_by_test_id("quote")
    check("change preview: Free → Basic, dates, price 59", "Free" in q.get_by_test_id("change-from-to").inner_text() and "Basic" in q.get_by_test_id("change-from-to").inner_text()
          and "Starts as soon as you pay" in q.get_by_test_id("change-dates").inner_text() and "Runs until" in q.get_by_test_id("change-dates").inner_text() and "59 SAR" in q.inner_text(), q.inner_text()[:400])
    check("change preview: gains inventory & owner summary, loses nothing", "Basic inventory & expenses" in q.get_by_test_id("change-gain").inner_text()
          and "Daily owner summary" in q.get_by_test_id("change-gain").inner_text() and "You keep everything" in q.get_by_test_id("change-lose").inner_text())
    pg.screenshot(path="/tmp/r27_preview.png")
    pg.get_by_test_id("pay").click(); pg.wait_for_selector("[data-mysr]", timeout=15000)
    cfg = pg.evaluate("window.__mysrCfg && { amount: __mysrCfg.amount, methods: __mysrCfg.methods, networks: __mysrCfg.supported_networks, key: __mysrCfg.publishable_api_key, cb: __mysrCfg.callback_url, meta: __mysrCfg.metadata, ap: __mysrCfg.apple_pay }")
    check("Moyasar form set up by the server: 59 SAR, mada/Visa/Mastercard, Apple Pay, STC Pay, our invoice", cfg["amount"] == 5900 and cfg["methods"] == ["creditcard", "applepay", "stcpay"]
          and cfg["networks"] == ["mada", "visa", "mastercard"] and cfg["key"] == PK and "/subscription?pay=" in cfg["cb"] and cfg["meta"]["nazad_invoice"] and cfg["ap"]["label"] == "Nazad", cfg)
    pg.screenshot(path="/tmp/r27_form.png")
    pg.locator("[data-mysr='Declined card']").click(); pg.wait_for_selector("[data-testid=pay-declined]", timeout=20000)
    check("declined card: the plain reason (not the bank text) is shown, still Free", "Not enough balance on the card" in pg.get_by_test_id("pay-declined").inner_text() and status(pg) == "free", pg.get_by_test_id("pay-declined").inner_text())
    pg.locator("[data-mysr='Pay with mada']").click()
    pg.wait_for_function("document.querySelector('[data-testid=sub-status]')?.dataset.status === 'active'", timeout=40000); pg.wait_for_timeout(1500)
    check("paid by mada in the form: Basic active", "Basic" in pg.get_by_test_id("sub-plan-name").inner_text())
    check("your package now shows the period and days left", pg.get_by_test_id("sub-period-bar").count() == 1 and pg.get_by_test_id("sub-days-left").count() == 1)
    row = pg.get_by_test_id("sub-invoice").first
    check("payment row: receipt number, mada card", "Receipt 8" in row.inner_text() and "mada" in row.inner_text() and "4201-32XX-XXXX-1010" in row.inner_text(), row.inner_text())
    row.get_by_test_id("invoice-details").click(); pg.wait_for_selector("[data-testid=invoice-timeline] [data-step]", timeout=15000)
    tl = row.get_by_test_id("invoice-timeline")
    kinds = tl.locator("[data-step]").evaluate_all("els => els.map(e => e.dataset.step)")
    check("payment steps: started, failed attempt, Moyasar answers, activated; bank reference and authorisation shown",
          kinds[0] == "checkout.created" and "customer.completed" in kinds and "activated" in kinds and "125478454231" in tl.inner_text() and "A1B2C3" in tl.inner_text(), kinds)
    pg.screenshot(path="/tmp/r27_paid.png", full_page=True)

    # Switch to Management, paying through a 3-D Secure return (?pay=…&id=…&status=…)
    pg.get_by_test_id("choose-Management").click(); pg.wait_for_selector("[data-testid=quote]")
    q = pg.get_by_test_id("quote")
    check("switch preview: Basic → Management gains 5 features, unused Basic days credited", q.get_by_test_id("change-gain").locator("p").count() == 6
          and "Unused days" in q.inner_text() and "stops when you pay" in q.inner_text(), q.inner_text()[:500])
    pg.get_by_test_id("pay").click(); pg.wait_for_selector("[data-mysr]", timeout=15000)
    pg.locator("[data-mysr='mada with 3-D Secure']").click()
    pg.wait_for_url("**/subscription*", timeout=20000)
    pg.wait_for_function("document.querySelector('[data-testid=sub-plan-name]')?.textContent.includes('Management')", timeout=40000)
    check("back from 3-D Secure: Management active", status(pg) == "active")
    check("the return address is cleaned up", "pay=" not in pg.url, pg.url)

    # STC Pay, yearly
    pg.locator("[data-cycle=annual]").click(); pg.get_by_test_id("choose-Management").click(); pg.wait_for_selector("[data-testid=quote]")
    check("renewal preview: starts when the current period ends, nothing lost", "no days are lost" in pg.get_by_test_id("quote").inner_text(), pg.get_by_test_id("quote").inner_text()[:300])
    pg.get_by_test_id("pay").click(); pg.wait_for_selector("[data-mysr='STC Pay']", timeout=15000)
    pg.locator("[data-mysr='STC Pay']").click(); pg.wait_for_timeout(5000)
    first = pg.get_by_test_id("sub-invoice").first
    check("STC Pay paid: listed with STC Pay and the mobile number", "STC Pay" in first.inner_text() and "0555555555" in first.inner_text() and "Paid" in first.inner_text(), first.inner_text())
    check("no page errors", not errs, errs)
    ctx.close()

    # Phone + Arabic
    ctx = b.new_context(viewport={"width": 360, "height": 740}); ctx.add_init_script("localStorage.setItem('app.language','ar')")
    ctx.route("https://cdn.moyasar.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=STAND_IN))
    pg = ctx.new_page(); sign_in(pg, "ar"); open_page(pg)
    check("phone, Arabic: right to left, no sideways scroll", pg.evaluate("document.documentElement.dir") == "rtl" and pg.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    pg.screenshot(path="/tmp/r27_phone_ar.png", full_page=True)
    pg.get_by_test_id("choose-Basic").click(); pg.wait_for_selector("[data-testid=quote]"); pg.wait_for_timeout(500)
    check("phone, Arabic: change preview fits", pg.evaluate("document.documentElement.scrollWidth <= innerWidth + 1") and "ستفقد" in pg.get_by_test_id("quote").inner_text())
    pg.screenshot(path="/tmp/r27_phone_preview.png")
    ctx.close(); b.close()

call("POST", "/api/sa/billing/clients/1/plan", {"plan": "Management", "cycle": "annual", "endsUtc": "2027-12-31T00:00:00Z", "reason": "QA reset"}, at)
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
