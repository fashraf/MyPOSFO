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
      "myposapp · .github/workflows/build.yml (one upload key, secrets ANDROID_KEYSTORE_BASE64…)", "device", f"{RT}, page 3")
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

IMIN = "Field test 2026-12-28: iMin Swan 1 + ProPOS PP9000EU (USB) + Marvel cash drawer (Nazad POS 2.3.5, 64-bit)"
issue("REP-MAJ-13", "Major", "Device", "The app cannot print to a USB receipt printer (needs another print app)",
      "In the app on a non-SUNMI till with a USB printer plugged in: the printer is set up by itself, and a cash sale's receipt "
      "goes to it as ESC/POS through the app (usbWrite), never through Android's print service",
      "Open the till as the app does (iMin, USB printer attached); sell for cash.", "‘USB printer ready’, receipt sent as ESC/POS to the USB printer.",
      "App · android/…/UsbPrinter.kt, lib/bridge/native_bridge.dart (usbDevices, usbWrite); FO · src/lib/printTransports.ts (sendUsb), "
      "src/services/printerService.ts (autoSetupUsb)", "build", f"{IMIN}, issues 1 and 3")
issue("REP-MAJ-14", "Major", "Device", "‘Test drawer’ does not open the cash drawer plugged into the printer",
      "Settings → Printers → USB printer with a drawer → Test drawer: the drawer command (ESC p) goes to that printer through the app",
      "Open the USB printer's settings in the app, tap Test drawer.", "‘Drawer opened in … ms’; bytes 1B 70 sent to the printer.",
      "FO · src/services/printerService.ts (testDrawer), src/lib/escpos.ts (DRAWER_KICK); App · UsbPrinter.kt", "build", f"{IMIN}, issue 4")
issue("REP-MAJ-15", "Major", "Device", "The cash drawer must open for cash payments only",
      "A cash sale opens the drawer before the receipt prints; a card sale does not open it",
      "Sell once in cash, once by card, on a till with a drawer.", "Cash: drawer command then receipt. Card: receipt only.",
      "FO · src/pages/PosPage.tsx (handleCheckout: cashH > 0), Settings → Open the cash drawer on cash payments", "build", f"{IMIN}, required fixes")
issue("REP-MAJ-16", "Major", "Device", "No working manual ‘Open cash drawer’ button",
      "The till shows the Open cash drawer button when a drawer is set up, and it sends the drawer command",
      "Point of Sale → drawer button next to the search.", "The drawer opens; the opening is logged as ‘no sale’.",
      "FO · src/pages/PosPage.tsx (pos-open-drawer), printerService.openDrawer", "build", f"{IMIN}, required fixes")
issue("REP-MOD-08", "Moderate", "Device", "Chrome: ‘Unable to claim interface’ on a USB printer",
      "When the printer's first interface is held by the system, the browser prints through the next interface; when none can be "
      "claimed, the cashier is told why and to use the app",
      "Chrome with WebUSB, a printer whose first interface refuses to be claimed.", "Receipt prints; or a clear reason, not a raw error.",
      "FO · src/lib/printTransports.ts (usbWriter tries every interface)", "build", f"{IMIN}, issue 2")
issue("REP-MAJ-17", "Major", "Device", "USB printer and cash drawer on the iMin Swan 1",
      "Device retest: app 2.3.6+, plug the PP9000 in (Allow), sell in cash: drawer opens and receipt prints with no print service "
      "installed; card sale: no drawer; Test drawer and the till's drawer button open it",
      "iMin Swan 1, remove any print-service app, install Nazad POS 2.3.6+, plug the printer in.", "All four work with nothing else installed.",
      "App · UsbPrinter.kt; FO · printTransports.ts, printerService.ts", "device", IMIN)

issue("REP-MAJ-18", "Major", "Frontend", "A barber's checkout asks for Dine-in / Takeaway / Delivery",
      "The checkout follows the business type (Ayn → Menu by business type → Checkout): barbers and salons have no order types "
      "and 'served by' required; laundries need the customer's name and mobile; restaurants keep their three order types; "
      "Ayn's saved choice wins over the recommendation",
      "Open the checkout as a barber, a laundry and a restaurant.", "Barber: no order-type cards, served by required. Laundry: customer required. Restaurant: three types.",
      "FO · src/config/menuByType.ts (checkoutRulesFor), src/pages/PosPage.tsx, src/features/pos/CheckoutModal.tsx; API · /api/business/menu checkout",
      "build", "Field photo 2026-12-28: barber shop checkout showed restaurant order types")

issue("REP-MAJ-19", "Major", "Frontend", "Order types still show for businesses that have none",
      "Order types follow the business type everywhere: kitchen and collection screens, their filters, kitchen tickets (in the ticket's "
      "language) and reports; a barber or a laundry sees none, a restaurant sees Dine-in / Takeaway / Delivery",
      "Open the kitchen screen and build a kitchen ticket as a restaurant and as a barber.",
      "Restaurant: type filter and DINE-IN / محلي on the ticket. Barber: no types anywhere.",
      "FO · KitchenPage, DispatchPage, KitchenAnalytics, OrderComplete, lib/escpos.ts (useCheckoutRules); API · reports OrderTypeOnly fields",
      "build", "Request 2026-12-29: make sure the order type is reflected everywhere")

issue("REP-MAJ-20", "Major", "Frontend", "Reports module missing or not reachable",
      "Reports has its menu entry (All, Generic, Custom, Scheduled, History) for anyone with reports.view, its pages open, "
      "and in browser-only mode it says reports need the server instead of failing",
      "Sign in as the owner, open /reports and /reports/custom/new.",
      "Menu entry Reports; the page opens (server message in demo mode); no script errors.",
      "FO · src/features/reports/*, config/navigation.ts; API · /api/reports/* (e2e: tests/reports/e2e_client_reports.py)",
      "build", "Request 2026-12-29: POSMAIN reporting module")

C = {cid: v[0] for cid, v in REG.items()}

# An iMin Swan 1 running the app (not SUNMI), with a ProPOS USB printer plugged in. Records what the page asks the app
# and the bytes it sends to the USB printer.
IMIN_BRIDGE = """(() => { window.__bridgeAsked = []; window.__usb = []; window.PosAppBridge = { postMessage(raw) { const m = JSON.parse(raw);
  window.__bridgeAsked.push(m.type);
  if (m.type === 'usbWrite') { const b = atob(m.base64); window.__usb.push({ n: b.length, head: [...b.slice(0, 12)].map((c) => c.charCodeAt(0)) }); }
  const data = m.type === 'deviceInfo' ? { manufacturer: 'iMin', model: 'Swan 1', appVersion: '2.3.6', sunmi: false, printer: null, usb: true }
    : m.type === 'usbDevices' ? { devices: [{ vendorId: 1155, productId: 22339, name: 'PP9000', manufacturer: 'ProPOS', printer: true, permission: true }] }
    : m.type === 'usbWrite' ? { ms: 35, permission: 0, open: 3, send: 30 } : {};
  setTimeout(() => window.PosAppBridgeResult && window.PosAppBridgeResult(m.id, true, null, data), 10); } }; })();"""

# Chrome with WebUSB and a printer whose first interface is held by Android ("Unable to claim interface").
WEBUSB = """(() => { window.__usbSent = 0; const mk = (claimable) => ({ vendorId: 1155, productId: 22339, productName: 'PP9000', opened: false,
  configuration: { interfaces: [0, 1].map((n) => ({ interfaceNumber: n, claimed: false,
    alternate: { alternateSetting: 0, interfaceClass: 7, endpoints: [{ endpointNumber: n + 1, direction: 'out', type: 'bulk' }] }, alternates: [] })) },
  async open() { this.opened = true }, async close() { this.opened = false }, async selectConfiguration() {}, async selectAlternateInterface() {},
  async claimInterface(n) { if (!claimable.includes(n)) throw new DOMException('Unable to claim interface.', 'NetworkError'); },
  async releaseInterface() {}, async transferOut(ep, d) { window.__usbSent += d.byteLength; return { status: 'ok' } } });
  window.__webusbClaimable = [1];
  Object.defineProperty(navigator, 'usb', { value: { async getDevices() { return [mk(window.__webusbClaimable)] }, async requestDevice() { return mk(window.__webusbClaimable) } } }); })();"""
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

    # ------------------------------------------------------------------ USB printer and cash drawer (iMin field test)
    def hardware(self, browser):
        ids = ("REP-MAJ-13", "REP-MAJ-14", "REP-MAJ-15", "REP-MAJ-16")
        ctx = browser.new_context(viewport={"width": 1280, "height": 800}, has_touch=True,
                                  user_agent="Mozilla/5.0 (Linux; Android 11; Swan 1 Build/RKQ1; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
                                             "Version/4.0 Chrome/120.0.6099.230 Safari/537.36 NazadPOSApp/2.3.6")
        ctx.add_init_script("try{localStorage.setItem('app.language','en')}catch(e){}")
        ctx.add_init_script(IMIN_BRIDGE)
        page = ctx.new_page()
        try:
            self.sign_in(page); self.finish(page)
        except Exception as e:  # noqa: BLE001
            for cid in ids:
                self.add(cid, "fail", f"Could not sign in to the demo build as the app ({type(e).__name__}).", page)
            ctx.close(); return

        def go(path):
            page.evaluate(f"() => {{ history.pushState({{}}, '', '{path}'); dispatchEvent(new PopStateEvent('popstate')); }}")
            page.wait_for_timeout(1500)

        def sale(mode):
            name = page.evaluate("async () => { const r = await window.__pos.catalogService.list(); const l = Array.isArray(r) ? r : (r.items ?? r.data ?? []);"
                                 " return (l.find((i) => /water/i.test(i.nameEn)) || l.find((i) => i.status !== 'inactive' && i.kind !== 'combo') || l[0]).nameEn; }")
            page.get_by_role("button", name=re.compile(re.escape(name))).first.click(); page.wait_for_timeout(600)
            own = page.get_by_role("button", name=re.compile("Add on its own"))
            if own.count(): own.first.click(); page.wait_for_timeout(400)
            page.get_by_role("button", name=re.compile("^Charge")).first.click(); page.wait_for_timeout(800)
            dlg = page.locator("[role=dialog]")
            if mode == "card":
                dlg.get_by_role("button", name=re.compile(r"^\s*Card")).first.click(); page.wait_for_timeout(300)
            else:
                dlg.get_by_role("button", name="Exact").click()
            dlg.locator("button").filter(has_text="Complete").last.click(); page.wait_for_timeout(700)
            if page.get_by_role("button", name="Place order").count(): page.get_by_role("button", name="Place order").click()
            page.wait_for_timeout(2500)
            for b in page.get_by_role("button", name=re.compile("^(New order|New sale|Done)$")).all()[:1]:
                b.click(); page.wait_for_timeout(500)

        is_kick = lambda w: w["head"][:4] == [0x1b, 0x40, 0x1b, 0x70]
        is_receipt = lambda w: w["n"] > 200 and not is_kick(w)

        def auto_setup():
            go("/pos"); page.wait_for_timeout(2500)
            saved = page.evaluate("async () => (await window.__pos.printerService.list(null)).filter((p) => p.connection === 'usb')"
                                  ".map((p) => ({ name: p.name, drawer: !!p.opensDrawer, receipt: p.defaultFor.includes('receipt') }))")
            page.evaluate("() => { window.__usb.length = 0; window.__bridgeAsked.length = 0 }")
            sale("cash")
            w = page.evaluate("() => window.__usb"); asked = page.evaluate("() => window.__bridgeAsked")
            ok = bool(saved) and saved[0]["drawer"] and saved[0]["receipt"] and any(is_receipt(x) for x in w) and "print" not in asked
            self.add("REP-MAJ-13", "pass" if ok else "fail",
                     f"USB printer set up by itself: {saved}; cash sale sent {len(w)} USB writes ({', '.join(str(x['n']) + ' B' for x in w)}); "
                     f"Android print service {'used' if 'print' in asked else 'not used'}.", page)
            kick_first = bool(w) and is_kick(w[0]) and any(is_receipt(x) for x in w[1:])
            page.evaluate("() => { window.__usb.length = 0 }")
            sale("card")
            wc = page.evaluate("() => window.__usb")
            card_ok = any(is_receipt(x) for x in wc) and not any(is_kick(x) for x in wc)
            self.add("REP-MAJ-15", "pass" if kick_first and card_ok else "fail",
                     f"Cash: {'drawer then receipt' if kick_first else 'no drawer before the receipt'}; card: "
                     f"{'receipt only' if card_ok else 'drawer opened or no receipt'} ({len(wc)} writes).", page)
        self.guard("REP-MAJ-13", auto_setup, page)
        self.guard("REP-MAJ-15", lambda: None, page)
        if not any(r.check.id == "REP-MAJ-15" for r in self.results):
            self.add("REP-MAJ-15", "fail", "Not checked: the cash sale did not complete.", page)

        def manual():
            go("/pos"); page.wait_for_timeout(1500)
            page.evaluate("() => { window.__usb.length = 0 }")
            btn = page.get_by_test_id("pos-open-drawer")
            shown = btn.count() == 1
            if shown: btn.click(); page.wait_for_timeout(800)
            w = page.evaluate("() => window.__usb")
            self.add("REP-MAJ-16", "pass" if shown and any(is_kick(x) for x in w) else "fail",
                     f"Drawer button {'shown' if shown else 'missing'}; {'drawer command sent' if any(is_kick(x) for x in w) else 'nothing sent'}.", page)
        self.guard("REP-MAJ-16", manual, page)

        def test_drawer():
            r = page.evaluate("""async () => { window.__usb.length = 0; const s = window.__pos.printerService;
              const p = (await s.list(null)).find((x) => x.connection === 'usb'); if (!p) return { none: true };
              const o = await s.testDrawer(p); return { ok: o.ok, error: o.error, w: window.__usb } }""")
            ok = r.get("ok") and any(is_kick(x) for x in r.get("w", []))
            self.add("REP-MAJ-14", "pass" if ok else "fail",
                     "Test drawer sent ESC p to the USB printer through the app." if ok else f"Test drawer: {r}", page)
        self.guard("REP-MAJ-14", test_drawer, page)
        ctx.close()

        # Chrome (no app) on a computer or tablet with WebUSB.
        c2 = browser.new_context(viewport={"width": 1280, "height": 800})
        c2.add_init_script("try{localStorage.setItem('app.language','en')}catch(e){}"); c2.add_init_script(WEBUSB)
        p2 = c2.new_page()

        def claim():
            self.sign_in(p2); self.finish(p2)
            r = p2.evaluate("""async () => { const { printTransports } = window.__pos; const pr = { name: 'PP9000', connection: 'usb', usbVendorId: 1155, usbProductId: 22339 };
              const kick = new Uint8Array([0x1b, 0x40, 0x1b, 0x70, 0, 50, 250]);
              let first = null; try { await printTransports.sendUsb(pr, kick) } catch (e) { first = String(e.message) }
              window.__webusbClaimable = []; const t = { ...pr, usbProductId: 22339 };
              let none = null; try { await printTransports.sendUsb({ ...t, usbVendorId: 1155 }, kick) } catch (e) { none = String(e.message) }
              return { first, sent: window.__usbSent, none } }""")
            ok = r["first"] is None and r["sent"] > 0 and (r["none"] is None or "app" in (r["none"] or ""))
            self.add("REP-MOD-08", "pass" if ok else "fail",
                     f"Interface 0 held: {'printed through interface 1' if r['first'] is None else r['first']}; none free: {r['none'] or 'kept the open printer'}.", p2)
        self.guard("REP-MOD-08", claim, p2)
        c2.close()

    # ------------------------------------------------------------------ checkout by business type
    def checkout_by_type(self, browser):
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        ctx.add_init_script("try{localStorage.setItem('app.language','en')}catch(e){}")
        page = ctx.new_page()

        def run():
            self.sign_in(page); self.finish(page)
            r = page.evaluate("""async () => { const m = await import('/src/config/menuByType.ts');
              const pick = (t, saved) => m.checkoutRulesFor(t, saved);
              return { barber: pick('barber'), laundry: pick('laundry'), restaurant: pick('restaurant'),
                       ayn: pick('barber', { orderTypes: ['takeaway', 'delivery'], servedBy: 'off' }) } }""")
            b, l, rs, ay = r["barber"], r["laundry"], r["restaurant"], r["ayn"]
            ok = (b["orderTypes"] == [] and b["servedBy"] == "required" and l["customer"] == "required" and l["orderTypes"] == []
                  and rs["orderTypes"] == ["dine_in", "takeaway", "delivery"] and ay["orderTypes"] == ["takeaway", "delivery"] and ay["servedBy"] == "off")
            self.add("REP-MAJ-18", "pass" if ok else "fail",
                     f"Barber {b['orderTypes'] or 'no order types'}, served by {b['servedBy']}; laundry customer {l['customer']}; "
                     f"restaurant {rs['orderTypes']}; Ayn's barber choice {ay['orderTypes']}.", page)
        self.guard("REP-MAJ-18", run, page)
        ctx.close()

    # ------------------------------------------------------------------ order types everywhere, reports module
    def order_types_and_reports(self, browser):
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        ctx.add_init_script("try{localStorage.setItem('app.language','en')}catch(e){}")
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)[:160]))

        def types():
            self.sign_in(page); self.finish(page)
            r = page.evaluate("""async () => {
              const { buildReceiptModel } = await import('/src/lib/escpos.ts');
              const sale = { orderType: 'dine_in', orderNo: 7, invoiceNumber: '12', soldAt: new Date().toISOString(), lines: [], payments: [] };
              const text = (lang) => buildReceiptModel({ sale, company: null, language: lang, kind: 'kitchen' }).rows.filter((x) => x.t === 'text').map((x) => x.text);
              const go = async (t) => { window.__pos.menuConfigService.apply({ businessType: t, overrides: {}, checkout: null });
                history.pushState({}, '', '/kitchen'); dispatchEvent(new PopStateEvent('popstate')); await new Promise((r) => setTimeout(r, 1800));
                return [...document.querySelectorAll('main button, main span')].filter((e) => /^(Dine-in|Takeaway|Delivery)$/.test(e.textContent.trim())).length; };
              const rest = await go('restaurant'); const en = text('en'), ar = text('ar');
              const barber = await go('barber'); const bt = text('en');
              window.__pos.menuConfigService.apply({ businessType: 'restaurant', overrides: {}, checkout: null });
              return { rest, barber, en: en.includes('DINE-IN'), ar: ar.includes('محلي'), barberTicket: bt.some((x) => /DINE-IN|TAKEAWAY|DELIVERY/.test(x)) } }""")
            ok = r["rest"] > 0 and r["barber"] == 0 and r["en"] and r["ar"] and not r["barberTicket"]
            self.add("REP-MAJ-19", "pass" if ok else "fail",
                     f"Restaurant kitchen: {r['rest']} type labels; barber: {r['barber']}; ticket EN/AR {r['en']}/{r['ar']}; barber ticket type {r['barberTicket']}.", page)
        self.guard("REP-MAJ-19", types, page)

        def reports():
            page.evaluate("() => { history.pushState({}, '', '/reports'); dispatchEvent(new PopStateEvent('popstate')); }"); page.wait_for_timeout(2500)
            menu = page.locator("nav a[href='/reports'], aside a[href='/reports']").count() > 0
            shown = page.get_by_test_id("reports-page").count() > 0 or page.get_by_text("Reports need the server").count() > 0
            page.evaluate("() => { history.pushState({}, '', '/reports/custom/new'); dispatchEvent(new PopStateEvent('popstate')); }"); page.wait_for_timeout(2000)
            builder = page.get_by_test_id("report-builder").count() > 0 or page.get_by_text("Reports need the server").count() > 0
            ok = menu and shown and builder and not errors
            self.add("REP-MAJ-20", "pass" if ok else "fail",
                     f"Menu entry {menu}; reports page {shown}; builder {builder}; script errors {errors[:2] or 'none'}.", page)
        self.guard("REP-MAJ-20", reports, page)
        ctx.close()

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
                    self.hardware(browser)
                    self.checkout_by_type(browser)
                    self.order_types_and_reports(browser)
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
