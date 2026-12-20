"""
Device QA, Nazad POS 2.3.3 retest on a SUNMI V2 (2026-12-19). Plays the app (bridge + user agent, 360 px). Mock mode :5173.

01  "This session" showed all history until Business day was opened: the session list had not been read yet, and an
    unknown session counted as "no filter". Now: loading state and "—" until the session is known, then the session's
    own figures; the totals always describe the same invoices as the list.
02  Terms of use: the summary opens with every point's text in the page (the coloured blocks were the app's drawing
    path, fixed in app 2.3.4: device check REP-MAJ-12).
03  The welcome tour waited for nothing and opened on top of the required terms. Now it waits until they are accepted.
05  "Sign in" stays in the page after switching language (drawing fixed in app 2.3.4: device check REP-MOD-07).
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
UA = ("Mozilla/5.0 (Linux; Android 7.1.1; V2 Build/NMF26F; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Version/4.0 Chrome/119.0.6045.194 Mobile Safari/537.36 NazadPOSApp/2.3.4")
BRIDGE = """(() => { window.PosAppBridge = { postMessage(raw) { const m = JSON.parse(raw);
  setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, true, null,
    m.type === 'deviceInfo' ? { manufacturer: 'SUNMI', model: 'V2', appVersion: '2.3.4', sunmi: true } : {}), 5); } }; })();"""
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

def sign_in(pg, extra=""):
    pg.goto(B + "/login")
    pg.evaluate(f"() => {{ localStorage.setItem('app.language','en'); {extra} }}")
    pg.reload()
    pg.get_by_label(re.compile("Email", re.I)).first.fill("owner@lazeez.sa")
    pg.get_by_label(re.compile("Password", re.I)).first.fill("Demo@1234")
    pg.keyboard.press("Enter")
    pg.wait_for_function("() => !location.pathname.startsWith('/login')", timeout=20000)
    pg.wait_for_function("() => !!window.__pos", timeout=20000)

with sync_playwright() as p:
    b = p.chromium.launch()
    def ctx():
        c = b.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True, user_agent=UA)
        c.add_init_script(BRIDGE)
        return c

    # ---------------------------------------------------------------- 01
    c = ctx(); pg = c.new_page(); errors = []; pg.on("pageerror", lambda e: errors.append(str(e)))
    sign_in(pg)
    pg.evaluate("""() => { const s = window.__pos.sessionScope; s.setScopeEnabled(true);
      s.setScopeLoader(() => new Promise((ok) => { window.__releaseScope = ok; })); }""")
    pg.evaluate("() => { history.pushState({}, '', '/sales'); dispatchEvent(new PopStateEvent('popstate')); }")
    pg.locator("[data-testid=session-scope]").wait_for(timeout=15000)
    pg.wait_for_timeout(800)
    loading = pg.locator("[data-testid=scope-loading]").count() > 0
    dashes = pg.locator("[data-testid=summary-pending]").count()
    check("01 session not known yet: loading shown, totals show — (not all history)", loading and dashes >= 3, f"loading={loading} dashes={dashes}")
    pg.evaluate("() => window.__releaseScope()")
    pg.locator("[data-testid=scope-number]").wait_for(timeout=10000)
    pg.wait_for_timeout(1500)
    want = pg.evaluate("""() => { const w = window.__pos.sessionScope.scopeWindow(null);
      const mine = window.__pos.salesSnapshot().sales.filter((s) => s.sessionId === w.sessionId);
      return { n: w.number, count: mine.length }; }""")
    number = pg.locator("[data-testid=scope-number]").inner_text()
    def invoices_shown():
        m = re.search(r"Invoices\s*\n\s*([\d,]+)", pg.locator("#main-content").inner_text(), re.I)
        return int(m.group(1).replace(",", "")) if m else None
    session_count = invoices_shown()
    check("01 the invoice count is this session's", session_count == want["count"], f"shown {session_count} want {want['count']}")
    pg.locator("[data-testid=scope-all]").click(); pg.wait_for_timeout(1500)
    all_count = invoices_shown()
    check("01 All history differs from This session (the demo has older invoices)", all_count is not None and all_count > want["count"], f"all {all_count} session {want['count']}")
    check("01 no script errors", not errors, errors)
    c.close()

    # ---------------------------------------------------------------- 03
    c = ctx(); pg = c.new_page()
    sign_in(pg, "localStorage.setItem('mock.mustAcceptTerms','1'); localStorage.setItem('help.forceWelcome','1'); localStorage.setItem('help.welcomeDelayMs','500'); Object.keys(localStorage).filter(k => k.startsWith('help.seen')).forEach(k => localStorage.removeItem(k));")
    pg.locator("[data-testid=terms-gate]").wait_for(timeout=15000)
    pg.wait_for_timeout(2500)
    check("03 the welcome tour waits while the required terms are open", pg.locator("[data-testid=welcome-tour]").count() == 0)
    pg.locator("[data-testid=terms-tick]").check()
    pg.locator("[data-testid=terms-accept]").click()
    pg.locator("[data-testid=welcome-tour]").wait_for(timeout=8000)
    check("03 after accepting, the tour comes (one panel at a time)", pg.locator("[data-testid=terms-gate]").count() == 0)
    c.close()

    # ---------------------------------------------------------------- 02, 05 (page side)
    c = ctx(); pg = c.new_page()
    pg.goto(B + "/login"); pg.evaluate("() => localStorage.setItem('app.language','ar')"); pg.reload()
    btn = pg.locator("form button[type=submit]")
    btn.first.wait_for(timeout=15000)
    pg.get_by_role("button", name=re.compile("English", re.I)).first.click()
    pg.wait_for_timeout(600)
    vis = btn.first.is_visible() and btn.first.bounding_box()["height"] > 30
    check("05 the Sign in button is still there after switching to English", vis and re.search("Sign in", btn.first.inner_text(), re.I), btn.first.inner_text() if btn.count() else "none")
    pg.get_by_role("button", name=re.compile("^Terms of use", re.I)).first.click()
    dlg = pg.get_by_role("dialog").first
    dlg.wait_for(timeout=8000); pg.wait_for_timeout(500)
    text = dlg.inner_text()
    check("02 the terms summary opens with its points' text and a Close button", len(text) > 200 and re.search("Close", text, re.I), len(text))
    c.close()
    b.close()

print("\n" + ("ALL PASS" if not fails else f"{len(fails)} FAILED: {fails}"))
sys.exit(1 if fails else 0)
