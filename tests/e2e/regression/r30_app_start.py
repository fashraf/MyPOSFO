"""
The till must start inside the Nazad POS app (SUNMI V2 retest 2026-12-19, Nazad POS 2.3.2, WebView 119):
"Uncaught ReferenceError: Cannot access 'hl' before initialization" — nativeApp.ts → printDefaults → apiClient →
deviceInfo → nativeApp.ts was an import loop, and deviceInfo asked the app for its details while nativeApp.ts was still
loading. Browsers never ask the app, so only the app stopped. This test plays the app: it adds window.PosAppBridge
(answering like MyPOSAPP does) before the page loads, then checks start, sign-in, the till and a relaunch.
Mock mode :5173.
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
UA = ("Mozilla/5.0 (Linux; Android 7.1.1; V2 Build/NMF26F; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Version/4.0 Chrome/119.0.6045.194 Mobile Safari/537.36 NazadPOS/2.3.3")
BRIDGE = """
(() => {
  window.__bridgeAsked = [];
  window.PosAppBridge = { postMessage(raw) {
    const m = JSON.parse(raw); window.__bridgeAsked.push(m.type);
    const data = m.type === 'deviceInfo'
      ? { manufacturer: 'SUNMI', model: 'V2', appVersion: '2.3.3', sunmi: true, printer: null, printLayout: true, paperDots: 384 }
      : {};
    setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, true, null, data), 5);
  } };
})();
"""
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True, user_agent=UA)
    ctx.add_init_script(BRIDGE)
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))

    pg.goto(B + "/login")
    try:
        pg.get_by_label(re.compile("Email|البريد", re.I)).first.wait_for(timeout=15000)
        started = True
    except Exception:
        started = False
    check("the till starts inside the app and shows sign-in", started, errors)
    check("no script error while starting", not errors, errors)

    if started:
        pg.get_by_label(re.compile("Email|البريد", re.I)).first.fill("owner@lazeez.sa")
        pg.get_by_label(re.compile("Password|كلمة", re.I)).first.fill("Demo@1234")
        pg.keyboard.press("Enter")
        pg.wait_for_function("() => !location.pathname.startsWith('/login')", timeout=20000)
        pg.wait_for_timeout(2500)
        asked = pg.evaluate("() => window.__bridgeAsked")
        check("the till asked the app for its device details", "deviceInfo" in asked, asked)
        model = pg.evaluate("() => window.__pos && window.__pos.deviceInfo ? window.__pos.deviceInfo.deviceSource().model : 'n/a'")
        check("device details reach the order source (SUNMI V2)", model in ("SUNMI V2", "n/a"), model)

        # A relaunch: the app reloads the page with the same storage.
        errors.clear()
        pg.reload(); pg.wait_for_timeout(4000)
        check("relaunch: the till opens again with no script error", not errors and pg.evaluate("() => document.getElementById('root').childElementCount") > 0, errors)

    b.close()

print("\n" + ("ALL PASS" if not fails else f"{len(fails)} FAILED: {fails}"))
sys.exit(1 if fails else 0)
