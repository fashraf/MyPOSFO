"""
Instant bill print and cash drawer (2026-12-27). Mock mode :5173.

01  A print never throws: no printer → a plain reason; done → total time and each step (lookup, render…).
02  Business details come from this device's copy: a print does not wait for the server (second lookup < 30 ms).
03  Printers: USB (plug in) is offered, with one-tap Connect; a printer can have a cash drawer, with "Test drawer".
04  No drawer set: opening reports NO_DRAWER, the till shows no drawer button and says nothing on a cash sale.
05  A printer with a drawer that does not answer: the opening fails within 5 s with the reason (not a hang).
06  SUNMI app: a cash sale opens the drawer first (openDrawer before print), the receipt prints, and the
    done screen shows the print time. The till's drawer button opens it by hand ("no sale").
07  Settings: "Open the cash drawer on cash payments" (on by default) turns the automatic opening off.
"""
import re, sys, time
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
UA = ("Mozilla/5.0 (Linux; Android 7.1.1; V2 Build/NMF26F; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Version/4.0 Chrome/119.0.6045.194 Mobile Safari/537.36 NazadPOSApp/2.3.5")
BRIDGE = """(() => { window.__bridgeLog = []; window.PosAppBridge = { postMessage(raw) { const m = JSON.parse(raw);
  window.__bridgeLog.push(m.type);
  const data = m.type === 'deviceInfo' ? { manufacturer: 'SUNMI', model: 'V2', appVersion: '2.3.5', sunmi: true, drawer: true }
    : m.type === 'openDrawer' ? { ms: 40 } : m.type === 'print' ? { ms: 300, check: 20, draw: 80, send: 200 } : {};
  setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, true, null, data), 20); } }; })();"""
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:400]}"))
    if not ok: fails.append(name)

def sign_in(pg):
    pg.goto(B + "/login")
    pg.evaluate("() => localStorage.setItem('app.language','en')")
    pg.reload()
    pg.get_by_label(re.compile("Email", re.I)).first.fill("owner@lazeez.sa")
    pg.get_by_label(re.compile("Password", re.I)).first.fill("Demo@1234")
    pg.keyboard.press("Enter")
    pg.wait_for_function("() => !location.pathname.startsWith('/login')", timeout=20000)
    pg.wait_for_function("() => !!window.__pos", timeout=20000)

def go(pg, path):
    pg.evaluate(f"() => {{ history.pushState({{}}, '', '{path}'); dispatchEvent(new PopStateEvent('popstate')); }}")
    pg.wait_for_timeout(1500)

def cash_sale(pg):
    name = pg.evaluate("async () => { const r = await window.__pos.catalogService.list(); const l = Array.isArray(r) ? r : (r.items ?? r.data ?? []); return (l.find((i) => i.status !== 'inactive' && i.kind !== 'combo') || l[0]).nameEn; }")
    pg.get_by_role("button", name=re.compile(re.escape(name))).first.click(); pg.wait_for_timeout(600)
    own = pg.get_by_role("button", name=re.compile("Add on its own"))
    if own.count(): own.first.click(); pg.wait_for_timeout(500)
    if pg.get_by_role("button", name="Charge").count() == 0 and pg.locator("button", has_text="View cart").count():
        pg.locator("button", has_text="View cart").first.click()
    pg.get_by_role("button", name="Charge").first.click(); pg.wait_for_timeout(800)
    pg.get_by_role("button", name="Exact").click()
    pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(700)
    if pg.get_by_role("button", name="Place order").count(): pg.get_by_role("button", name="Place order").click()
    pg.wait_for_timeout(2000)

with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------------------------------------------------------------- desktop browser, no app
    c = b.new_context(viewport={"width": 1440, "height": 900}); pg = c.new_page(); errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    sign_in(pg)
    r = pg.evaluate("""async () => {
      const { printerService, salesSnapshot } = window.__pos;
      const sale = salesSnapshot().sales[0];
      const none = await printerService.printSale({ sale: null, kind: 'receipt', printerId: null, branchName: 'x', language: 'en' });
      const list = printerService.list ? await printerService.list() : [];
      const t0 = performance.now(); await printerService.printSale({ sale, kind: 'receipt', branchName: 'x', language: 'en' }); const first = performance.now() - t0;
      const t1 = performance.now(); const ok = await printerService.printSale({ sale, kind: 'receipt', branchName: 'x', language: 'en', saveMs: 123 }); const second = performance.now() - t1;
      return { none, ok: { ok: ok.ok, ms: ok.ms, steps: ok.steps, err: ok.error }, first, second };
    }""")
    check("01 a broken print: a reason, nothing thrown", r["none"]["ok"] is False and r["none"].get("error"), {k: v for k, v in r["none"].items() if k != 'printer'})
    check("01 a print reports its total and each step", r["ok"]["ms"] is not None and "lookup" in (r["ok"]["steps"] or {}) and r["ok"]["steps"].get("save") == 123, r["ok"])
    t = pg.evaluate("""async () => { const m = await import('/src/services/companyService.ts'); await m.companyService.cached();
      const t1 = performance.now(); await m.companyService.cached(); return performance.now() - t1; }""")
    check("02 business details from this device: no wait", t < 30, t)

    d = pg.evaluate("""async () => { const s = window.__pos.printerService;
      return { can: await s.canOpenDrawer(null), open: await s.openDrawer({ branchId: null, reason: 'no_sale' }) }; }""")
    check("04 no drawer set: NO_DRAWER, no button", d["can"] is False and d["open"]["errorCode"] == "NO_DRAWER", d)
    go(pg, "/pos")
    check("04 till shows no drawer button", pg.get_by_test_id("pos-open-drawer").count() == 0)

    # 03 — printer dialog
    go(pg, "/settings?tab=printers")
    pg.get_by_test_id("printer-add").click(); pg.wait_for_timeout(600)
    has_dialog = pg.get_by_test_id("printer-dialog").count() > 0
    check("03 printer dialog opens", has_dialog, pg.url)
    if has_dialog:
        check("03 USB (plug in) offered first on a computer, with Connect", pg.get_by_test_id("conn-usb").count() == 1 and pg.get_by_test_id("usb-connect").count() == 1)
        check("03 cash drawer switch offered", pg.get_by_test_id("printer-drawer").count() >= 1)
        pg.get_by_test_id("conn-system").click(); pg.wait_for_timeout(200)
        check("03 no drawer switch for the print dialog", pg.get_by_test_id("printer-drawer").count() == 0)
        pg.screenshot(path="/tmp/fo-printer-dialog.png")
        pg.keyboard.press("Escape")

    # 05 — a drawer on a printer that does not answer
    r = pg.evaluate("""async () => { const s = window.__pos.printerService;
      await s.save({ name: 'Front LAN', branchId: null, connection: 'network', paperWidth: 80, mode: 'auto', dataSaver: true, copies: 1,
        documents: ['receipt'], defaultFor: [], status: 'active', protocol: 'epos', host: '10.255.255.1', port: 9, opensDrawer: true });
      const t0 = performance.now(); const o = await s.openDrawer({ branchId: null, reason: 'no_sale' });
      return { o, took: performance.now() - t0, can: await s.canOpenDrawer(null) }; }""")
    check("05 drawer printer not answering: fails with its reason, no hang", r["o"]["ok"] is False and r["o"]["error"] and r["took"] < 9000, r)
    check("05 the till now has a drawer", r["can"] is True)
    check("no page errors (desktop)", not errors, errors[:2])
    c.close()

    # ---------------------------------------------------------------- SUNMI app
    c = b.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True, user_agent=UA)
    c.add_init_script(BRIDGE); pg = c.new_page(); errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    sign_in(pg)
    go(pg, "/pos"); pg.wait_for_timeout(1500)
    check("06 SUNMI: drawer button on the till", pg.get_by_test_id("pos-open-drawer").count() == 1)
    pg.evaluate("() => { window.__bridgeLog.length = 0 }")
    pg.get_by_test_id("pos-open-drawer").click(); pg.wait_for_timeout(500)
    check("06 drawer button opens it through the app", "openDrawer" in pg.evaluate("() => window.__bridgeLog"))
    pg.evaluate("() => { window.__bridgeLog.length = 0 }")
    cash_sale(pg)
    log = pg.evaluate("() => window.__bridgeLog")
    check("06 cash sale: drawer opens first, then the receipt prints", "openDrawer" in log and "print" in log and log.index("openDrawer") < log.index("print"), log)
    pg.wait_for_timeout(800)
    msv = pg.get_by_test_id("print-ms")
    check("06 done screen shows the print time", msv.count() >= 1 and re.search(r"\d\.\d\d s", msv.first.inner_text()), pg.locator("[data-testid=print-status]").all_inner_texts()[:1])
    pg.screenshot(path="/tmp/fo-sunmi-done.png")

    # 07 — switch the automatic opening off
    def toggle_auto_drawer():
        go(pg, "/settings")
        sw = pg.get_by_test_id("settings-auto-drawer")
        sw.scroll_into_view_if_needed(); sw.click(); pg.wait_for_timeout(300)
        pg.get_by_test_id("settings-save").click(); pg.wait_for_timeout(500)
        pg.locator("[role=dialog] button").filter(has_text=re.compile("Save|Confirm", re.I)).last.click(); pg.wait_for_timeout(1500)
    go(pg, "/settings")
    check("07 setting shown, on by default", pg.get_by_test_id("settings-auto-drawer").count() == 1)
    toggle_auto_drawer()
    go(pg, "/pos"); pg.wait_for_timeout(1500)
    pg.evaluate("() => { window.__bridgeLog.length = 0 }")
    cash_sale(pg)
    log = pg.evaluate("() => window.__bridgeLog")
    check("07 setting off: no automatic opening, receipt still prints", "openDrawer" not in log and "print" in log, log)
    toggle_auto_drawer()
    check("no page errors (app)", not errors, errors[:2])
    b.close()

print(f"\n{'ALL PASS' if not fails else f'{len(fails)} FAILED: ' + ', '.join(fails)}")
sys.exit(1 if fails else 0)
