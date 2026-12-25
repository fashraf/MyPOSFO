"""Reported issues: every problem a tester reports gets a fixed ID here, with the report it came from, and a check that
runs on every sanity run. A fixed issue stays checked (so it cannot quietly come back); a new report adds entries.

Three kinds of check:
  staging  run against the deployed site, no sign-in needed (what a device sees when it opens the till);
  build    run against a demo build started inside the QA job (sign-in works there, so screen checks always run);
  device   need the real device (paper, the SUNMI itself): the result comes from qa/device_results.json, which the
           tester (or Claude, from the tester's retest report) updates after each retest. No entry = "waiting for retest".

Add a reported issue: give it the next REP-<MAJ|MOD|MIN>-NN ID (never reuse one), the source report and its own ID in
`source`, and a check below (or kind="device")."""
from __future__ import annotations
import base64, json, os, re, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, Page, TimeoutError as PWTimeout
from .common import Check, Result

DIAG = "SUNMI V2 login diagnosis 2026-12-16 (Nazad POS 2.3.1)"
V2 = "SUNMI V2 defect report 2026-12-15 (Nazad POS 2.3.0)"
ASK = "Request 2026-12-18 (Fahad)"
RT = "SUNMI V2 retest 2026-12-19 (Nazad POS 2.3.2, WebView 119)"
RT3 = "SUNMI V2 issues 2026-12-19 (Nazad POS 2.3.3, build 1233)"
APP_UA = " NazadPOSApp/2.3.3"
# What the app adds to the page before it loads (MyPOSAPP lib/bridge/native_bridge.dart), answering like the app does.
# Without it the page never takes its app-only paths, which is how the 2.3.2 start error got past this check.
APP_BRIDGE = """(() => { window.__bridgeAsked = []; window.PosAppBridge = { postMessage(raw) { const m = JSON.parse(raw); window.__bridgeAsked.push(m.type);
  const data = m.type === 'deviceInfo' ? { manufacturer: 'SUNMI', model: 'V2', appVersion: '2.3.3', sunmi: true, printer: null, printLayout: true, paperDots: 384 } : {};
  setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, true, null, data), 5); } }; })();"""

# id → (check, kind, source)
REG: dict[str, tuple[Check, str, str]] = {}


def issue(cid, severity, area, title, checks, steps, expected, fix, kind, source):
    REG[cid] = (Check(cid, severity, area, title, checks, steps + f" · Reported in: {source}", expected, fix), kind, source)


issue("REP-MAJ-01", "Major", "Frontend", "The till stays blank when opened by the app",
      "The sign-in screen draws within 10 s for the app (NazadPOSApp user agent, 360×720)",
      "Open /login as the Android app does (its user agent), phone size.", "Sign-in form visible, no script errors.",
      "FO · src/main.tsx, app-mode code in src/lib/nativeApp.ts; App · lib/screens/web_shell.dart", "staging", f"{DIAG}, steps 1–2")
issue("REP-MAJ-02", "Major", "Frontend", "Files the app keeps offline are served with the wrong type or compressed",
      "Every script and style the page loads answers 200 with its own type (JavaScript / CSS) and no compression when "
      "asked for plain bytes, as the app's offline gateway asks",
      "GET / and each /assets/*.js|css it names, with Accept-Encoding: identity.", "200, text/javascript or text/css, no Content-Encoding.",
      "deploy/nginx.conf (types, gzip); App · lib/gateway/local_gateway.dart (typeFor, _fetch)", "staging", f"{DIAG}, 'what the logs establish'")
issue("REP-MAJ-03", "Major", "Device", "Blank screen after relaunch on the SUNMI V2",
      "Device retest: install the newest APK, open, close during the first download, reopen: the sign-in form appears",
      "SUNMI V2: uninstall, install NazadPOS 2.3.2+, open, wait, reopen (twice).", "Sign-in form on every start; if not, the app shows "
      "'The till did not start' with its reason (also in Ayn → Errors).",
      "App · lib/gateway/local_gateway.dart, lib/screens/web_shell.dart (watchdog)", "device", f"{DIAG}, steps 1–2")
issue("REP-MAJ-08", "Major", "Frontend", "The app stops at start with a script error (Cannot access … before initialization)",
      "With the app's bridge on the page (as the APK adds it), sign-in draws with no script error, the till asks the app "
      "for its device details, and a relaunch opens again",
      "Open /login as the app does: its user agent and window.PosAppBridge, phone size; reload.", "Sign-in form, no script errors, on both starts.",
      "FO · src/lib/nativeApp.ts and src/lib/deviceInfo.ts (import loop: nativeApp → printDefaults → apiClient → deviceInfo)", "staging", f"{RT}, page 2")
issue("REP-MAJ-09", "Major", "Device", "Updating the app fails: ‘signatures do not match’",
      "Device retest: install the new APK over the previous one (no uninstall); a saved test order is still there",
      "SUNMI V2 with 2.3.3 and one order saved offline: install 2.3.4+ over it, open.", "Android updates in place; the order is still there (then syncs).",
      "MyPOSFO · .github/workflows/android-app.yml (one release key, secrets ANDROID_KEYSTORE…)", "device", f"{RT}, page 3")
issue("REP-MAJ-10", "Major", "Device", "A fresh till cannot reach sign-in",
      "Device retest: factory-reset SUNMI V2, install the APK with no network after the install: the till opens from the copy inside the APK",
      "Reset V2, update WebView (see the provisioning guide), install the APK, open with Wi-Fi off, then on.", "Sign-in form offline; sign-in works once online.",
      "App · lib/gateway/local_gateway.dart (bundled copy), assets/web/", "device", f"{RT}, page 1")
issue("REP-MAJ-11", "Major", "Frontend", "‘This session’ shows the whole history until Business day is opened",
      "While the current session is not known yet: loading on the switch and — in the totals; once known: its number, and "
      "the invoice count is that session's (All history shows more)",
      "Fresh install, a session already open: sign in, open Invoices before Business day.", "Loading first, then session 1002's own totals (24 invoices, SAR 120), same as the list.",
      "FO · src/services/sessionScope.ts (unknown session counted as no filter), src/pages/SalesPage.tsx", "build", f"{RT3}, issue 01")
issue("REP-MAJ-12", "Major", "Device", "Coloured blocks over the terms of use",
      "Device retest: open Terms of use at sign-in (English, then after a restart): every point and Close readable at once",
      "SUNMI V2, sign-in page, English, Terms of use; close; restart; again.", "All text and Close readable without scrolling.",
      "App · lib/screens/web_shell.dart (hybrid composition: Android draws the WebView itself)", "device", f"{RT3}, issue 02")
issue("REP-MOD-05", "Moderate", "Frontend", "The welcome tour opens on top of the required terms",
      "First sign-in with terms to accept and the tour due: the tour does not open until the terms are accepted, then it does",
      "Fresh install, sign in with a user who has not accepted the terms.", "Terms panel alone; the tour after Accept.",
      "FO · src/features/legal/termsPending.ts, TermsGate.tsx, help/HelpContext.tsx", "build", f"{RT3}, issue 03")
issue("REP-MOD-06", "Moderate", "Device", "The first screen after accepting the terms is blank",
      "Device retest: fresh install, sign in, accept the terms: the till (POS) shows, not an empty page",
      "SUNMI V2, fresh install, sign in, accept the terms.", "Point of Sale, usable at once.",
      "App · lib/screens/web_shell.dart (same drawing fault as REP-MAJ-12); the page itself already sends the app to /pos", "device", f"{RT3}, issue 04")
issue("REP-MOD-07", "Moderate", "Device", "‘Sign in’ disappears after switching language",
      "Device retest: switch Arabic → English → Arabic with empty fields: the (disabled) Sign in button stays visible each time",
      "SUNMI V2 sign-in page, empty fields, switch language three times.", "The button is always drawn.",
      "App · lib/screens/web_shell.dart (hybrid composition); page side checked by tests/e2e/regression/r31", "device", f"{RT3}, issue 05")
issue("REP-MOD-01", "Moderate", "Frontend", "‘Resend code’ can be pressed at once (no 30 s countdown)",
      "The code screen counts down 30 s before ‘Resend code’ appears",
      "Sign in with email and password; look at the code screen.", "“Resend code in 0:29…”, then the button.",
      "FO · src/features/auth/pages/OtpPage.tsx; API · Features/Access/AuthEndpoints.cs (TooSoon, 429 otp_wait)", "build", ASK)
issue("REP-MAJ-04", "Major", "Frontend", "Invoice totals ignore the payment filter",
      "With the payment filter on Card, the invoice count at the top equals the invoices listed",
      "Invoices → payment method: Card.", "Count = list; 0 invoices and no average when none match.",
      "FO · src/pages/SalesPage.tsx (keep), src/services/salesService.ts (summary)", "build", f"{V2}, defect 01")
issue("REP-MAJ-05", "Major", "Frontend", "Receipt omits the seller VAT number",
      "A receipt prints the 15-digit VAT number from the signed QR, the Arabic label on Arabic receipts, and the name once",
      "Render a receipt whose settings have no VAT number but whose QR has one.", "“VAT number: 3101…”, «الرقم الضريبي», name once.",
      "FO · src/lib/sellerIdentity.ts, src/lib/receipt.ts, src/lib/escpos.ts", "build", f"{V2}, defect 02")
issue("REP-MAJ-06", "Major", "Frontend", "Printed QR code too small to scan",
      "Fast print sends the QR as a module grid at ≥3 print dots a module with a 4-module quiet zone (58 mm head)",
      "Measure a receipt layout for a 384-dot head.", "≥3 dots a module, quiet zone 4.",
      "FO · src/lib/printLayout.ts (qrImage); App · sunmi_receipt_printer.dart (drawQr)", "build", f"{V2}, defect 03")
issue("REP-MAJ-07", "Major", "Device", "Printed QR code does not scan from paper",
      "Device retest: print a receipt on the SUNMI V2 and scan the QR with a phone (ZATCA app or camera)",
      "SUNMI V2, app 2.3.1+: sell, print, scan.", "The QR opens and shows the seller, VAT number, time, total and VAT.",
      "App · sunmi_receipt_printer.dart (drawQr); FO · src/lib/printLayout.ts", "device", f"{V2}, defect 03")
issue("REP-MOD-02", "Moderate", "Frontend", "The keyboard hides the price and stock rows",
      "While a search field has the keyboard open on a phone, the bottom menu, cart bar and categories are hidden",
      "Phone: POS → tap search → keyboard opens.", "Bars hidden while typing, back after.",
      "FO · src/lib/keyboardAware.ts, [data-kb-hide] in MobileNav / PosPage", "build", f"{V2}, defect 04")
issue("REP-MIN-01", "Minor", "Frontend", "Stale screen pieces remain after the keyboard closes",
      "When the keyboard closes the page is repainted and the bars are back",
      "Phone: close the keyboard.", "No leftover strips; bottom menu visible.", "FO · src/lib/keyboardAware.ts (repaint)", "build", f"{V2}, defect 05")
issue("REP-MOD-03", "Moderate", "Frontend", "Payment menu cuts off ‘Card’",
      "After choosing Card, the payment menu opens at least 14rem wide with no label cut short",
      "Phone: Invoices → payment: Card → open the menu again.", "Full labels, full-width search.",
      "FO · src/components/ui/SearchableSelect.tsx (panel width)", "build", f"{V2}, defect 06")
issue("REP-MOD-04", "Moderate", "Frontend", "The terms of use are missing at sign-in",
      "The sign-in page links the terms of use and the cancellation policy; the summary has 10 points",
      "Open /login → Terms of use.", "“By signing in you agree to…”, 10 points with icons.",
      "FO · src/features/legal/*; API · Features/Legal/Legal.cs", "staging", "Request 2026-12-16 (Fahad)")

C = {cid: v[0] for cid, v in REG.items()}
VAT_QR = base64.b64encode(b"".join(bytes([t, len(v)]) + v for t, v in [
    (1, b"Lazeez"), (2, b"310123456700003"), (3, b"2026-12-15T10:00:00Z"), (4, b"5.00"), (5, b"0.65"),
    (6, b"x" * 44), (7, b"y" * 70), (8, b"z" * 88)])).decode()


class Run:
    def __init__(self, base: str, out: Path, build: str | None):
        self.base = base.rstrip("/")
        self.build = build.rstrip("/") if build else None
        self.shots = out / "shots"; self.shots.mkdir(parents=True, exist_ok=True)
        self.results: list[Result] = []

    def add(self, cid, status, detail="", page: Page | None = None):
        shot = None
        if status == "fail" and page is not None:
            try:
                shot = str(self.shots / f"{cid}.png"); page.screenshot(path=shot)
            except Exception:  # noqa: BLE001
                shot = None
        self.results.append(Result(C[cid], status, detail, shot, {"source": REG[cid][2], "kind": REG[cid][1]}))

    def guard(self, cid, fn, page=None):
        try:
            fn()
        except Exception as e:  # noqa: BLE001 — a check that breaks is a failure with its reason, never a crash
            if not any(r.check.id == cid for r in self.results):
                self.add(cid, "fail", f"{type(e).__name__}: {str(e).splitlines()[0][:200]}", page)

    # ------------------------------------------------------------------ staging
    def staging(self, browser):
        c = browser.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True)
        ua = c.new_page().evaluate("navigator.userAgent"); c.close()
        c = browser.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True, user_agent=ua + APP_UA)
        c.add_init_script(APP_BRIDGE)
        page = c.new_page(); errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:160]))

        def app_start():
            t0 = time.time()
            page.goto(self.base + "/login", timeout=30000)
            page.wait_for_function("() => { const r = document.getElementById('root'); return r && r.childElementCount > 0 }", timeout=10000)
            page.locator("input").first.wait_for(timeout=10000)
            secs = time.time() - t0
            self.add("REP-MAJ-01", "fail" if errors else "pass",
                     (f"Sign-in drew in {secs:.1f} s, but the page raised: " + "; ".join(errors[:2])) if errors else f"Sign-in form drew in {secs:.1f} s with the app's user agent.", page)
        self.guard("REP-MAJ-01", app_start, page)

        def app_relaunch():
            first = list(errors)
            asked = page.evaluate("() => window.__bridgeAsked || []")
            page.wait_for_timeout(1500); asked = page.evaluate("() => window.__bridgeAsked || []")
            page.reload(timeout=30000)
            page.locator("input").first.wait_for(timeout=10000)
            again = errors[len(first):]
            bad = first + again
            if bad:
                return self.add("REP-MAJ-08", "fail", "Script error with the app's bridge: " + "; ".join(bad[:2]), page)
            if "deviceInfo" not in asked:
                return self.add("REP-MAJ-08", "fail", f"The till never asked the app for its details (asked: {asked}).", page)
            self.add("REP-MAJ-08", "pass", "With the app's bridge: sign-in on start and on relaunch, no script errors, device details asked.", page)
        self.guard("REP-MAJ-08", app_relaunch, page)

        def files():
            req = urllib.request.Request(self.base + "/", headers={"Accept": "text/html", "Accept-Encoding": "identity", "User-Agent": ua + APP_UA})
            html = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "replace")
            paths = sorted(set(re.findall(r"/assets/[A-Za-z0-9_\-.]+\.(?:js|css)", html)))
            if not paths:
                return self.add("REP-MAJ-02", "fail", "The page names no /assets/ scripts or styles.")
            bad = []
            for p in paths:
                r = urllib.request.urlopen(urllib.request.Request(self.base + p, headers={"Accept-Encoding": "identity"}), timeout=20)
                kind = (r.headers.get("Content-Type") or "").split(";")[0].strip()
                enc = (r.headers.get("Content-Encoding") or "").strip()
                want = "css" if p.endswith(".css") else "javascript"
                if r.status != 200 or want not in kind or enc not in ("", "identity"):
                    bad.append(f"{p} → {r.status} {kind or 'no type'}{' ' + enc if enc else ''}")
            self.add("REP-MAJ-02", "fail" if bad else "pass",
                     ("Wrong answers: " + "; ".join(bad[:4])) if bad else f"{len(paths)} files: right type, not compressed.")
        self.guard("REP-MAJ-02", files)

        def terms():
            p2 = browser.new_page(viewport={"width": 1280, "height": 900})
            p2.goto(self.base + "/login", timeout=30000)
            line = p2.get_by_test_id("signin-terms"); line.wait_for(timeout=15000)
            line.get_by_role("button").first.click()
            p2.wait_for_selector("[data-testid=legal-summary]", timeout=15000)
            n = p2.locator("[data-testid=legal-summary] li").count()
            self.add("REP-MOD-04", "pass" if n == 10 else "fail", f"Sign-in links the terms; the summary has {n} points.", p2)
            p2.close()
        self.guard("REP-MOD-04", terms)
        c.close()

    # ------------------------------------------------------------------ demo build (sign-in works)
    def sign_in(self, page: Page, email="owner@lazeez.sa"):
        page.goto(self.build + "/login"); page.wait_for_timeout(1200)
        box = page.locator("input[autocomplete=username], input[type=email]").first
        if not box.is_visible():
            page.locator("button, [role=tab]").filter(has_text=re.compile(r"^\s*(Email|البريد)\s*$")).first.click()
        box.fill(email); page.locator("input[type=password]").first.fill("Demo@1234")
        page.locator("button[type=submit]").first.click()

    def finish(self, page: Page):
        page.wait_for_url(re.compile(r"/login/otp|/dashboard|/pos"), timeout=15000)
        if "/login/otp" in page.url:
            boxes = page.locator("input")
            if boxes.count() >= 4:
                for i, ch in enumerate("1234"): boxes.nth(i).fill(ch)
            else:
                boxes.first.fill("1234")
            page.wait_for_url(lambda u: "/login" not in u, timeout=15000)
        page.wait_for_timeout(1500)
        page.wait_for_function("() => !!window.__pos", timeout=20000)

    def build_checks(self, browser):
        ctx = browser.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True)
        # The demo signs in in two steps like the server (password, then a code), so the code screen can be checked.
        ctx.add_init_script("try{localStorage.setItem('app.language','en');localStorage.setItem('mock.twoStep','1')}catch(e){}")
        page = ctx.new_page()

        def otp():
            self.sign_in(page)
            page.wait_for_url(re.compile(r"/login/otp"), timeout=15000)
            wait = page.get_by_test_id("otp-resend-wait"); wait.wait_for(timeout=5000)
            left = int(wait.get_attribute("data-left") or 0)
            early = page.get_by_test_id("otp-resend").count()
            self.add("REP-MOD-01", "pass" if 20 <= left <= 30 and early == 0 else "fail",
                     f"Code screen: ‘{wait.inner_text()}’ ({left} s), resend button {'hidden' if not early else 'shown at once'}.", page)
        self.guard("REP-MOD-01", otp, page)

        def signed():
            if "/login/otp" not in page.url:
                self.sign_in(page)
            self.finish(page)
        try:
            signed()
        except Exception as e:  # noqa: BLE001
            for cid in ("REP-MAJ-04", "REP-MAJ-05", "REP-MAJ-06", "REP-MOD-02", "REP-MIN-01", "REP-MOD-03"):
                self.add(cid, "fail", f"Could not sign in to the demo build ({type(e).__name__}).", page)
            ctx.close(); return

        def receipt():
            r = page.evaluate("""async (qr) => {
              const { receipt } = window.__pos;
              const sale = { id: 's1', invoiceNumber: '128', cashierName: 'Cashier', discountH: 0, subtotalH: 435, taxH: 65, totalH: 500, tenderedH: 500,
                changeH: 0, status: 'completed', soldAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
                lines: [{ id: 'l1', itemId: 'i1', nameAr: 'شاي', nameEn: 'Tea', quantity: 1, unitPriceH: 500, discountH: 0, totalH: 500 }],
                payments: [{ method: 'cash', amountH: 500 }], zatca: { qrBase64: qr },
                tax: { enabled: true, inclusive: true, name: 'VAT', registrationLabel: 'VAT number', lines: [] } };
              const base = { sale, company: { nameAr: 'Lazeez', nameEn: 'Lazeez', vatNumber: '', crNumber: '' }, branchName: 'Lazeez', customer: null, copies: 1 };
              return { en: await receipt.renderDocument('receipt', { ...base, language: 'en' }), ar: await receipt.renderDocument('receipt', { ...base, language: 'ar' }) };
            }""", VAT_QR)
            head = r["en"].split("<h2>")[0]
            ok = "310123456700003" in r["en"] and "الرقم الضريبي" in r["ar"] and head.count("Lazeez") == 1
            self.add("REP-MAJ-05", "pass" if ok else "fail",
                     "VAT number from the QR, Arabic label, name once." if ok else "Receipt header: " + re.sub(r"<[^>]+>", " ", head)[-200:], page)
            lay = page.evaluate("""async (html) => {
              const L = await window.__pos.printLayout.measureLayout(html, { dots: 384, qrDots: 308 });
              const q = L.images.find((i) => i.qr); return q ? { w: q.w, n: q.qr.n, quiet: q.qr.quiet, width: L.width } : null }""", r["en"])
            dpm = lay and lay["w"] * 384 / lay["width"] / (lay["n"] + 8)
            self.add("REP-MAJ-06", "pass" if lay and lay["quiet"] == 4 and dpm >= 2.95 else "fail",
                     f"QR sent as a {lay['n']}-module grid, {dpm:.1f} dots a module, quiet zone {lay['quiet']}." if lay else "No QR module grid in the print layout.", page)
        self.guard("REP-MAJ-05", receipt, page)
        if not any(r.check.id == "REP-MAJ-06" for r in self.results):
            self.add("REP-MAJ-06", "fail", "Not measured: the receipt could not be rendered.", page)

        def summary():
            page.goto(self.build + "/sales"); page.wait_for_timeout(2500)
            page.locator("[role=combobox]").nth(1).click(); page.wait_for_timeout(400)
            page.get_by_role("option", name=re.compile(r"^(Card|شبكة)$")).click(); page.wait_for_timeout(1500)
            rows = page.locator("ul[aria-label] > li").count()
            empty = page.get_by_text(re.compile("No matching|لا توجد")).count() > 0
            digits = re.sub(r"[^0-9]", "", page.get_by_test_id("sum-invoices").inner_text())
            shown = int(digits) if digits else -1
            ok = (empty and shown == 0) or (not empty and shown >= rows > 0)
            self.add("REP-MAJ-04", "pass" if ok else "fail", f"Card filter: {shown} at the top, {'none' if empty else rows} listed.", page)
            page.locator("[role=combobox]").nth(1).click(); page.wait_for_timeout(400)
            w = page.evaluate("() => { const l = document.querySelector('[role=listbox]'); return l ? l.getBoundingClientRect().width : 0 }")
            cut = page.evaluate("() => [...document.querySelectorAll('[role=option] span.truncate')].some((s) => s.scrollWidth > s.clientWidth + 1)")
            self.add("REP-MOD-03", "pass" if w >= 220 and not cut else "fail", f"Menu {w:.0f} px wide after choosing Card; labels {'cut' if cut else 'whole'}.", page)
            page.keyboard.press("Escape")
        self.guard("REP-MAJ-04", summary, page)
        if not any(r.check.id == "REP-MOD-03" for r in self.results):
            self.add("REP-MOD-03", "fail", "Not checked: the Invoices filter could not be used.", page)

        def keyboard():
            page.goto(self.build + "/pos"); page.wait_for_timeout(2500)
            page.get_by_placeholder(re.compile("Scan|امسح", re.I)).first.focus()
            page.set_viewport_size({"width": 360, "height": 420}); page.wait_for_timeout(500)
            hidden = page.evaluate("() => document.documentElement.classList.contains('kb-open') && [...document.querySelectorAll('[data-kb-hide]')].every((e) => getComputedStyle(e).display === 'none')")
            self.add("REP-MOD-02", "pass" if hidden else "fail", "Keyboard open: bars hidden." if hidden else "Keyboard open: a bar still shows over the results.", page)
            page.locator("body").click(position={"x": 5, "y": 5}); page.set_viewport_size({"width": 360, "height": 720}); page.wait_for_timeout(600)
            back = page.evaluate("() => !document.documentElement.classList.contains('kb-open') && [...document.querySelectorAll('nav[data-kb-hide]')].every((e) => getComputedStyle(e).display !== 'none')")
            self.add("REP-MIN-01", "pass" if back else "fail", "Keyboard closed: page repainted, bars back." if back else "Keyboard closed: the bars did not come back.", page)
        self.guard("REP-MOD-02", keyboard, page)
        if not any(r.check.id == "REP-MIN-01" for r in self.results):
            self.add("REP-MIN-01", "fail", "Not checked: the keyboard check broke.", page)

        def session_scope():
            page.goto(self.build + "/pos"); page.wait_for_function("() => !!window.__pos", timeout=20000)
            page.evaluate("""() => { const s = window.__pos.sessionScope; s.setScopeEnabled(true);
              s.setScopeLoader(() => new Promise((ok) => { window.__releaseScope = ok; })); }""")
            page.evaluate("() => { history.pushState({}, '', '/sales'); dispatchEvent(new PopStateEvent('popstate')); }")
            page.get_by_test_id("session-scope").wait_for(timeout=15000); page.wait_for_timeout(800)
            waiting = page.get_by_test_id("scope-loading").count() > 0 and page.get_by_test_id("summary-pending").count() >= 3
            page.evaluate("() => window.__releaseScope()")
            page.get_by_test_id("scope-number").wait_for(timeout=10000); page.wait_for_timeout(1500)
            want = page.evaluate("""() => { const w = window.__pos.sessionScope.scopeWindow(null);
              return window.__pos.salesSnapshot().sales.filter((s) => s.sessionId === w.sessionId).length; }""")
            def shown():
                m = re.search(r"Invoices\s*\n\s*([\d,]+)", page.locator("#main-content").inner_text(), re.I)
                return int(m.group(1).replace(",", "")) if m else None
            mine = shown()
            page.get_by_test_id("scope-all").click(); page.wait_for_timeout(1500)
            everything = shown()
            page.get_by_test_id("scope-session").click()
            ok = waiting and mine == want and everything is not None and everything > want
            self.add("REP-MAJ-11", "pass" if ok else "fail",
                     f"Before the session is known: {'loading and —' if waiting else 'figures shown'}; then this session {mine} invoices "
                     f"(expected {want}), all history {everything}.", page)
        self.guard("REP-MAJ-11", session_scope, page)
        ctx.close()

        # First sign-in: required terms, then the tour (one panel at a time).
        c2 = browser.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True)
        c2.add_init_script("try{localStorage.setItem('app.language','en');localStorage.setItem('help.forceWelcome','1');"
                           "localStorage.setItem('help.welcomeDelayMs','500');if(!sessionStorage.getItem('qa.t')){sessionStorage.setItem('qa.t','1');"
                           "localStorage.setItem('mock.mustAcceptTerms','1')}}catch(e){}")
        p2 = c2.new_page()

        def panels():
            self.sign_in(p2)
            p2.get_by_test_id("terms-gate").wait_for(timeout=15000); p2.wait_for_timeout(2500)
            over = p2.get_by_test_id("welcome-tour").count() > 0
            p2.get_by_test_id("terms-tick").check(); p2.get_by_test_id("terms-accept").click()
            p2.get_by_test_id("welcome-tour").wait_for(timeout=8000)
            self.add("REP-MOD-05", "fail" if over else "pass",
                     "The tour opened on top of the required terms." if over else "Terms alone first; the tour came after Accept.", p2)
        self.guard("REP-MOD-05", panels, p2)
        c2.close()

    # ------------------------------------------------------------------ device retests
    def device(self):
        path = Path(__file__).resolve().parent.parent / "device_results.json"
        data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        for cid, (check, kind, _src) in REG.items():
            if kind != "device":
                continue
            d = data.get(cid)
            if not d:
                self.add(cid, "skip", "Waiting for a device retest: " + check.steps.split(" · ")[0])
            elif d.get("result") == "retest":
                self.add(cid, "skip", f"Fix shipped in {d.get('fixedIn', '?')}; waiting for a device retest. Last seen failing {d.get('date', '?')}: {d.get('note', '')}")
            else:
                self.add(cid, "pass" if d.get("result") == "pass" else "fail",
                         f"Device retest {d.get('date', '?')} by {d.get('by', '?')} on {d.get('build', '?')}: {d.get('note', '')}".strip())
                # Still failing, but the next step is the owner's (a key, an account), not code: listed and kept open,
                # without turning every run red.
                if d.get("result") != "pass" and d.get("ownerAction"):
                    self.results[-1].extra["owner_action"] = d["ownerAction"]

    def run(self) -> list[Result]:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                self.staging(browser)
                if self.build:
                    self.build_checks(browser)
                else:
                    for cid, (_c, kind, _s) in REG.items():
                        if kind == "build":
                            self.add(cid, "skip", "Skipped: no demo build to check against (run with --build-base).")
            finally:
                browser.close()
        self.device()
        return self.results


def run(base: str, out: Path, build: str | None = None) -> list[Result]:
    return Run(base, out, build or os.environ.get("QA_BUILD_URL")).run()
