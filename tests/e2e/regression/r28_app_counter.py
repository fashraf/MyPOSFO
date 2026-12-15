"""
The Nazad POS app (MyPOSAPP): POSMAIN inside it, with a stand-in for the app's bridge (window.PosAppBridge) that
answers like the APK on a SUNMI till (deviceInfo: sunmi + printLayout) and records what it is sent.
Mock :5173, phone 360×740.
Checks:
  - sign-in: the Nazad mark, the form and the version only (no demo personas, sign-up or business tiles);
  - menu: POS · Invoices · Stock · Settings on the bar; More holds only the business day, shift, plan and activity log;
    no kitchen, products, finance, customers…; their addresses open the point of sale;
  - an order placed: a big tick with the invoice, the phone's success vibration, and the print sent as a measured
    layout (texts, rules, a crisp PNG QR) instead of HTML, measured fast;
  - an order refused: a red cross with the reason, the error vibration;
  - the activity log lists the sign-in, the orders (placed and refused) and the print with its time.
"""
import json, sys
from playwright.sync_api import sync_playwright

M = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
UA = "Mozilla/5.0 (Linux; Android 11; V2s) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36 NazadPOSApp/1.0"
BRIDGE = """
window.__sent = [];
window.PosAppBridge = { postMessage(raw) {
  const m = JSON.parse(raw); window.__sent.push(m);
  const answer = (ok, err, data) => setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, ok, err, data), 30);
  if (m.type === 'deviceInfo') answer(true, null, { manufacturer: 'SUNMI', model: 'V2s', appVersion: '1.1.0 (10)', sunmi: true, printer: 'READY', printLayout: true });
  else answer(true, null, null);
} };
localStorage.setItem('app.language', 'en');
"""
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 360, "height": 740}, user_agent=UA); ctx.add_init_script(BRIDGE)
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))

    pg.goto(M + "/login"); pg.wait_for_timeout(2500)
    body = pg.locator("body").inner_text()
    check("sign-in: Nazad mark and version shown", pg.get_by_test_id("app-brand").count() == 1 and pg.get_by_test_id("app-version").count() == 1)
    check("sign-in: no demo personas, sign-up or business tiles", "Create a business account" not in body and "Demo environment" not in body
          and "Demo@1234" not in body and pg.get_by_test_id("auth-industries-mobile").count() == 0, body[:300])
    pg.screenshot(path="/tmp/r28_login.png")
    tab = pg.get_by_role("tab", name="Email")
    if tab.count(): tab.first.click()
    pg.locator("input[autocomplete=username]").fill("owner@lazeez.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(5000)
    check("signed in: lands on the point of sale", "/pos" in pg.url, pg.url)

    bar = pg.locator("nav").last.inner_text()
    check("bottom bar: POS · Invoices · Stock · Settings · More", all(x in bar for x in ("POS", "Invoices", "Stock", "Settings", "More")) and "Kitchen" not in bar and "Collection" not in bar, bar)
    check("no demo bar, no help button", pg.locator("[data-testid=demo-bar]").count() == 0 and pg.get_by_role("button", name="Help").count() == 0)
    pg.get_by_role("button", name="More").last.click(); pg.wait_for_timeout(800)
    sheet = pg.locator("[role=dialog]").last.inner_text()
    check("More: business day, shift, plan, activity log only", "Activity log" in sheet and not any(x in sheet for x in ("Kitchen", "Products", "Finance", "Customers", "Users", "Vendors", "Discounts")), sheet[:400])
    pg.screenshot(path="/tmp/r28_more.png")
    pg.keyboard.press("Escape")
    for path in ("/catalog", "/kitchen", "/finance", "/customers", "/dashboard"):
        pg.goto(M + path); pg.wait_for_timeout(1800)
        check(f"{path} opens the point of sale in the app", pg.url.rstrip("/").endswith("/pos"), pg.url)

    # an order placed
    name = "App tick item"
    pg.evaluate("""async (name) => { for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100));
      await window.__pos.catalogService.create({ kind:'service', nameAr:name, nameEn:name, categoryId:null, description:'', priceH:2300, costH:0, showOnPos:true, status:'active', durationMinutes:null }); }""", name)
    pg.goto(M + "/pos"); pg.wait_for_timeout(3000)
    def sell():
        pg.get_by_role("button", name=name).first.click(); pg.wait_for_timeout(500)
        if pg.get_by_role("button", name="Charge").count() == 0 and pg.locator("button", has_text="View cart").count(): pg.locator("button", has_text="View cart").first.click()
        pg.get_by_role("button", name="Charge").first.click(); pg.wait_for_timeout(700)
        pg.get_by_role("button", name="Exact").click()
        pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(600)
        if pg.get_by_role("button", name="Place order").count(): pg.get_by_role("button", name="Place order").click()
    pg.evaluate("window.__sent.length = 0")
    sell()
    pg.wait_for_selector("[data-testid=order-signal][data-ok=true]", timeout=15000)
    sig = pg.get_by_test_id("order-signal").inner_text()
    check("order placed: big tick with the invoice and total", "Order placed" in sig and "23.00" in sig, sig)
    pg.screenshot(path="/tmp/r28_tick.png")
    pg.wait_for_timeout(5000)
    check("the tick goes by itself", pg.get_by_test_id("order-signal").count() == 0)
    sent = pg.evaluate("window.__sent")
    check("the phone vibrates: success", any(m["type"] == "feedback" and m["kind"] == "success" for m in sent), [m["type"] for m in sent])
    prints = [m for m in sent if m["type"] == "print"]
    lay = prints[0].get("layout") if prints else None
    check("receipt sent to the SUNMI as a measured layout, not HTML", bool(lay) and "html" not in prints[0], [list(m.keys()) for m in prints])
    if lay:
        texts = " ".join(t["text"] for t in lay["texts"])
        qr = [i for i in lay["images"] if i["crisp"]]
        check("layout: the receipt's texts (total), rules and a crisp PNG QR", "23.00" in texts and len(lay["rules"]) >= 2 and len(qr) == 1 and qr[0]["src"].startswith("data:image/png"), (texts[:200], len(lay["rules"]), [i["src"][:30] for i in lay["images"]]))
        check("layout: everything inside the paper width", all(0 <= t["x"] and t["x"] + t["w"] <= lay["width"] + 1 for t in lay["texts"]), lay["width"])
        json.dump(lay, open("/tmp/r28_layout.json", "w"))

    # an order refused
    pg.evaluate("""() => { const s = window.__pos.salesService; s.__commit = s.commit; s.commit = () => Promise.reject(new Error('Server is down for maintenance')); }""")
    pg.goto(M + "/pos"); pg.wait_for_timeout(2500)
    pg.evaluate("""() => { const s = window.__pos.salesService; if (!s.__commit) { s.__commit = s.commit; } s.commit = () => Promise.reject(new Error('Server is down for maintenance')); }""")
    pg.evaluate("window.__sent.length = 0")
    sell()
    pg.wait_for_selector("[data-testid=order-signal][data-ok=false]", timeout=15000)
    sig = pg.get_by_test_id("order-signal").inner_text()
    check("order refused: red cross with the reason", "Order not placed" in sig and "maintenance" in sig, sig)
    pg.screenshot(path="/tmp/r28_cross.png")
    pg.wait_for_timeout(2500)
    check("the cross stays until tapped", pg.get_by_test_id("order-signal").count() == 1)
    pg.get_by_test_id("order-signal").click()
    check("the phone vibrates: error", any(m["type"] == "feedback" and m["kind"] == "error" for m in pg.evaluate("window.__sent")))

    pg.goto(M + "/activity"); pg.wait_for_selector("[data-testid=activity-row]", timeout=15000)
    log = pg.get_by_test_id("activity-page").inner_text()
    check("activity log: signed in, order placed, printed fast (with ms), order refused", all(x in log for x in ("Signed in", "Order placed", "Printed Receipt (fast)", "Order not placed", "maintenance", " ms")), log[:600])
    check("activity log: no password in it", "Demo@1234" not in log)
    pg.locator("[data-filter=problems]").click(); pg.wait_for_timeout(300)
    check("problems only", all(r.get_attribute("data-ok") == "false" for r in pg.get_by_test_id("activity-row").all()))
    pg.screenshot(path="/tmp/r28_activity.png", full_page=True)
    check("no page errors", not errs, errs)
    ctx.close()

    # the layout drawn like the app draws it, to look at
    pg = b.new_page(viewport={"width": 400, "height": 900})
    pg.set_content("<canvas id=c></canvas>")
    try:
        lay = json.load(open("/tmp/r28_layout.json"))
        pg.evaluate("""async (L) => { const dots = 384, s = dots / L.width, c = document.getElementById('c'); c.width = dots; c.height = Math.ceil(L.height * s) + 8;
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; g.strokeStyle = '#000';
          for (const i of L.images) { const im = new Image(); im.src = i.src; await im.decode(); g.imageSmoothingEnabled = !i.crisp; g.drawImage(im, i.x*s, i.y*s, i.w*s, i.h*s); }
          for (const r of L.rules) { g.setLineDash(r.dashed ? [6, 4] : []); g.beginPath(); g.moveTo(r.x*s, r.y*s+1); g.lineTo((r.x+r.w)*s, r.y*s+1); g.stroke(); }
          for (const t of L.texts) { g.font = `${t.bold ? 800 : 600} ${t.size*s}px sans-serif`; g.direction = t.rtl ? 'rtl' : 'ltr'; g.textBaseline = 'middle';
            const w = g.measureText(t.text).width, x = t.anchor === 'right' ? t.x*s + t.w*s - w : t.anchor === 'center' ? t.x*s + t.w*s/2 - w/2 : t.x*s;
            g.textAlign = 'left'; g.direction = 'ltr'; g.fillText(t.text, x, (t.y + t.h/2)*s); } }""", lay)
        pg.locator("canvas").screenshot(path="/tmp/r28_layout_drawn.png")
    except Exception as e:  # noqa: BLE001
        print("layout drawing skipped:", e)
    b.close()
print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED'}"); sys.exit(1 if fails else 0)
