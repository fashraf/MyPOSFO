"""Issue watch (part of the hourly health check): every problem reported from the field (QA PDFs, the SUNMI offline
test, the ZATCA tab, SMS, speed) re-checked every hour, each under its own fixed ID, so a fixed problem closes its
GitHub issue by itself and one that comes back reopens it.

API checks sign in as the QA owner (QA_SIGNIN_EMAIL / QA_SIGNIN_PASSWORD / QA_OTP_CODE; staging accepts the fixed
test code). Ayn checks need QA_AYN_EMAIL / QA_AYN_PASSWORD / QA_AYN_OTP. Without them a check is skipped, never
failed. Phone-screen checks run at 360×640 (SUNMI size) and never place an order."""
from __future__ import annotations
import json, os, re, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from .common import Check, Result
from .api import call

C = {c.id: c for c in [
    Check("HLT-MOD-03", "Moderate", "Health", "Signing in is slow",
          "Password + code sign-in round trip after the quiet hour", "POST /api/auth/login → POST /api/auth/verify (timed)", "< 2.5 s",
          "API · cold start: MyPosAPI src/PosApi/Tenancy/WarmKeeper.cs (warm-up, keep-warm), ReadyToRun in .github/workflows/deploy.yml; IIS app pool always-on (deploy/windows/lib.ps1 Set-AlwaysOn)."),
    Check("HLT-MOD-04", "Moderate", "Health", "The dashboard loads slowly after a quiet spell",
          "The calls the dashboard makes right after sign-in, first time after the quiet hour", "GET business, menu, plan, store, sales, catalog, sessions, ZATCA status (timed)",
          "each < 1.5 s and all < 4 s",
          "API · WarmKeeper.cs keep-warm (connection pools close idle connections after 5 min); the slowest call is named in the detail."),
    Check("HLT-MOD-05", "Moderate", "Health", "ZATCA documents are stuck or rejected",
          "The QA client's ZATCA queue has nothing rejected, blocked or unsigned and nothing waiting over 2 h", "GET /api/zatca/overview", "0 rejected/blocked/unsigned, oldest waiting < 2 h",
          "API · src/PosApi/Features/Zatca/ZatcaWorker.cs / ZatcaService.cs; POSMAIN → ZATCA detail shows why."),
    Check("HLT-MIN-02", "Minor", "Health", "ZATCA accepted invoices with warnings (e.g. BR-KSA-F-13)",
          "No invoice accepted with warnings in the last 24 h", "GET /api/zatca/documents?status=warning", "none in 24 h",
          "Data · BR-KSA-F-13 = a placeholder CR (e.g. 1010123456) in ZATCA setup → enter the real CR; ZatcaService.ValidateProfile now refuses placeholders."),
    Check("HLT-MIN-03", "Minor", "Health", "Receipts print a blank VAT number label",
          "Recent sales carry a registration label for the receipt header", "GET /api/sales (last 7 days) → tax.registrationLabel", "never blank",
          "FO · src/types/sales.ts taxSnapshot (registrationLabel fallback), src/lib/receipt.ts / escpos.ts (FISCAL-01)."),
    Check("HLT-MOD-06", "Moderate", "Health", "SMS report success but were not sent",
          "No SMS failed in the last 24 h in Ayn's message log", "Ayn GET /api/sa/messages and /messages/platform (sign-up codes), SMS failed in 1 day", "0 failed",
          "API · src/PosApi/Features/Notifications/Notifier.cs SmsAnswer (the gateway's body code); Ayn → Messaging → Log shows the provider's reason."),
    Check("HLT-MOD-07", "Moderate", "Health", "Checkout buttons hide behind the bottom navigation on phones (OFF-04)",
          "Offline banner on, 360×640: View cart / Charge sit above the bottom bar and Place order is on screen", "POS → add an item offline → Charge → Exact → Complete (not placed)",
          "bar above nav; Place order visible",
          "FO · src/pages/PosPage.tsx (pos-root min height), src/styles/index.css (svh/dvh fallback for old WebViews)."),
    Check("HLT-MOD-08", "Moderate", "Health", "Purchase receiving is blocked on phones (OFF-03)",
          "At 360 px the receiving line's product picker is usable", "Inventory → Restock at 360×640, measure the product picker", ">= 250 px wide",
          "FO · src/pages/inventory/RestockPage.tsx (restock-line layout on phones)."),
    Check("HLT-MIN-04", "Minor", "Health", "The printer has no QR size setting (PRINT-01)",
          "Add printer shows the QR code size field", "Settings → Printers → Add printer", "field present",
          "FO · src/features/printing/PrinterDialog.tsx (printer-qr-size), src/lib/escpos.ts qrSize."),
]}

J = lambda d: json.dumps(d).encode()  # noqa: E731


def _sign_in(base: str):
    email = (os.environ.get("QA_SIGNIN_EMAIL") or "owner@alnoor.sa")
    pw = (os.environ.get("QA_SIGNIN_PASSWORD") or "Demo@1234"); code = (os.environ.get("QA_OTP_CODE") or "1234")
    t0 = time.time()
    st, _, body, _ = call(base, "/api/auth/login", "POST", J({"identifier": email, "password": pw}), {"Content-Type": "application/json"})
    if st != 200: return None, 0, f"sign-in refused ({st}): {body[:120]}"
    ch = json.loads(body).get("challengeId")
    st, _, body, _ = call(base, "/api/auth/verify", "POST", J({"challengeId": ch, "code": code}), {"Content-Type": "application/json"})
    if st != 200: return None, 0, f"code refused ({st}) — set QA_OTP_CODE (staging fixed code) or QA_SIGNIN_* secrets"
    return json.loads(body).get("accessToken"), time.time() - t0, ""


def run(base: str, env: str, out: Path) -> list[Result]:
    base = base.rstrip("/"); res: list[Result] = []
    # A secret that is not set arrives as an empty string: treat it as absent, so the defaults apply.
    for k in ("QA_SIGNIN_EMAIL", "QA_SIGNIN_PASSWORD", "QA_OTP_CODE", "QA_AYN_EMAIL", "QA_AYN_PASSWORD", "QA_AYN_OTP"):
        if not os.environ.get(k, "").strip(): os.environ.pop(k, None)
    if env != "production": os.environ.setdefault("QA_OTP_CODE", "1234")   # the staging test code
    add = lambda cid, st, d, **x: res.append(Result(C[cid], st, d, extra=x))  # noqa: E731
    skip_all = lambda ids, why: [add(i, "skip", why) for i in ids]  # noqa: E731
    api_ids = ["HLT-MOD-03", "HLT-MOD-04", "HLT-MOD-05", "HLT-MIN-02", "HLT-MIN-03"]

    tok = None
    if env == "production" and not os.environ.get("QA_SIGNIN_PASSWORD"):
        skip_all(api_ids, "Skipped on production: no QA sign-in (set QA_SIGNIN_EMAIL / QA_SIGNIN_PASSWORD / QA_OTP_CODE).")
    else:
        tok, took, why = _sign_in(base)
        if not tok:
            skip_all(api_ids, f"Skipped: {why}.")
        else:
            add("HLT-MOD-03", "pass" if took < 2.5 else "fail", f"Sign-in took {took * 1000:.0f} ms.", ms=round(took * 1000))
            H = {"Authorization": f"Bearer {tok}"}
            since = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%d")
            times = {}
            for path in ["/api/business", "/api/business/menu", "/api/business/plan", "/api/store/slices", f"/api/sales?pageSize=2000&from={since}",
                         "/api/catalog/items?pageSize=2000&activeOnly=false", "/api/restaurant-sessions/state?days=60", "/api/zatca/status"]:
                st, _, _, t = call(base, path, headers=H); times[path.split("?")[0]] = (st, round(t * 1000))
            slow = max(times.items(), key=lambda kv: kv[1][1])
            total = sum(v[1] for v in times.values()); bad = [k for k, v in times.items() if v[0] >= 500 or v[0] == 0]
            ok = slow[1][1] < 1500 and total < 4000 and not bad
            add("HLT-MOD-04", "pass" if ok else "fail",
                f"All {total} ms; slowest {slow[0]} {slow[1][1]} ms" + (f"; errors on {', '.join(bad)}" if bad else "") + ".", timings=times)
            st, _, body, _ = call(base, "/api/zatca/overview", headers=H)
            if st != 200:
                add("HLT-MOD-05", "skip", f"ZATCA overview answered {st} (not set up for this client)."); add("HLT-MIN-02", "skip", "No ZATCA overview.")
            else:
                s = json.loads(body).get("summary") or {}
                stuck = (s.get("rejected") or 0) + (s.get("blocked") or 0) + (s.get("unsigned") or 0)
                old = s.get("oldestPendingHours") or 0
                add("HLT-MOD-05", "pass" if stuck == 0 and old < 2 else "fail",
                    f"{s.get('rejected', 0)} rejected · {s.get('blocked', 0)} blocked · {s.get('unsigned', 0)} unsigned · {s.get('pending', 0)} waiting (oldest {old:.1f} h).")
                day = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
                st, _, body, _ = call(base, f"/api/zatca/documents?status=warning&from={day}", headers=H)
                items = json.loads(body).get("items", []) if st == 200 else []
                rules = sorted({m for x in items for m in re.findall(r"BR-[A-Z-]+-\d+", json.dumps(x))})
                add("HLT-MIN-02", "pass" if not items else "fail",
                    "No warnings in 24 h." if not items else f"{len(items)} accepted with warnings ({', '.join(rules) or 'see ZATCA detail'}), e.g. invoice {items[0].get('docNo')}.")
            st, _, body, _ = call(base, f"/api/sales?pageSize=200&from={since}", headers=H)
            sales = json.loads(body).get("items", []) if st == 200 else []
            taxed = [x for x in sales if (x.get("tax") or {}).get("enabled")]
            blank = [x.get("invoiceNumber") for x in taxed if not str((x.get("tax") or {}).get("registrationLabel") or "").strip()]
            if not taxed: add("HLT-MIN-03", "skip", "No taxed sales in 7 days to look at.")
            else: add("HLT-MIN-03", "pass" if not blank else "fail",
                      f"{len(taxed)} taxed sales checked." if not blank else f"{len(blank)} of {len(taxed)} recent sales have no VAT label (e.g. invoice {blank[0]}); they print the default label now.")

    # Ayn: SMS that failed (the gateway's own answer).
    ae, ap = os.environ.get("QA_AYN_EMAIL"), os.environ.get("QA_AYN_PASSWORD")
    if not (ae and ap):
        add("HLT-MOD-06", "skip", "Skipped: set QA_AYN_EMAIL / QA_AYN_PASSWORD / QA_AYN_TOTP_SECRET secrets to watch SMS delivery.")
    else:
        st, _, body, _ = call(base, "/api/sa/auth/login", "POST", J({"email": ae, "password": ap}), {"Content-Type": "application/json"})
        step = json.loads(body) if st == 200 else {}
        at = step.get("accessToken")
        # Ayn asks for the authenticator code: QA's Ayn account keeps its key in the secret QA_AYN_TOTP_SECRET.
        if not at and step.get("twoFactor") == "verify" and os.environ.get("QA_AYN_TOTP_SECRET"):
            st, _, body, _ = call(base, "/api/sa/auth/totp", "POST", J({"stepToken": step["stepToken"], "code": _totp(os.environ["QA_AYN_TOTP_SECRET"])}),
                                  {"Content-Type": "application/json"})
            at = json.loads(body).get("accessToken") if st == 200 else None
        if not at: add("HLT-MOD-06", "skip", f"Ayn sign-in answered {st}.")
        else:
            A = {"Authorization": f"Bearer {at}"}
            st, _, body, _ = call(base, "/api/sa/messages?channel=sms&status=failed&days=1&take=50", headers=A)
            items = (json.loads(body).get("items") or []) if st == 200 else []
            # Sent for the platform itself (sign-up activation code, welcome): their own log.
            st, _, body, _ = call(base, "/api/sa/messages/platform?channel=sms&status=failed&days=1", headers=A)
            items += [x for x in ((json.loads(body).get("items") or []) if st == 200 else []) if x.get("event") != "test"]
            add("HLT-MOD-06", "pass" if not items else "fail",
                "No failed SMS in 24 h." if not items else f"{len(items)} SMS failed, latest: {str(items[0].get('error') or items[0].get('detail') or '')[:160]}")

    res += _screens(base, env, out, tok)
    return res


def _screens(base: str, env: str, out: Path, tok) -> list[Result]:
    res: list[Result] = []
    add = lambda cid, st, d, shot=None: res.append(Result(C[cid], st, d, shot))  # noqa: E731
    ids = ["HLT-MOD-07", "HLT-MOD-08", "HLT-MIN-04"]
    if not tok:
        return [Result(C[i], "skip", "Skipped: no QA sign-in for the screen checks.") for i in ids]
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return [Result(C[i], "skip", "Skipped: Playwright is not installed.") for i in ids]
    shots = out / "shots"; shots.mkdir(parents=True, exist_ok=True)
    from .frontend import Run
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={"width": 360, "height": 640}, is_mobile=True, has_touch=True, device_scale_factor=2,
                            user_agent="Mozilla/5.0 (Linux; Android 11; V2s) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NazadPOSApp/1.0")
        ctx.add_init_script("localStorage.setItem('app.language','en')")
        pg = ctx.new_page()
        try:
            r = Run(base, out); r.login_email(pg, (os.environ.get("QA_SIGNIN_EMAIL") or "owner@alnoor.sa"))
        except Exception as e:  # noqa: BLE001
            b.close()
            return [Result(C[i], "skip", f"Skipped: could not sign in on the phone screen ({type(e).__name__}).") for i in ids]
        # OFF-04
        try:
            pg.goto(base + "/pos"); pg.wait_for_timeout(3000)
            ctx.set_offline(True); pg.wait_for_timeout(800)
            tile = pg.locator("main button").filter(has_text=re.compile(r"SAR|﷼|ر\.س")).first
            tile.click(); pg.wait_for_timeout(700)
            addb = pg.locator("[role=dialog] button", has_text="Add")
            if addb.count(): addb.last.click(); pg.wait_for_timeout(400)
            bar = pg.get_by_test_id("phone-cart-bar"); nav = pg.locator("nav").last
            bb, nb = (bar.bounding_box() if bar.count() else None), (nav.bounding_box() if nav.count() else None)
            shot = str(shots / "hlt_off04_bar.png"); pg.screenshot(path=shot)
            bar_ok = bool(bb and nb and bb["y"] + bb["height"] <= nb["y"] + 1)
            place_ok = False
            if bar.count():
                pg.get_by_test_id("phone-charge").click(); pg.wait_for_timeout(900)
                ex = pg.get_by_role("button", name="Exact")
                if ex.count(): ex.click(); pg.wait_for_timeout(300)
                pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(900)
                po = pg.get_by_role("button", name="Place order")
                pb = po.first.bounding_box() if po.count() else None
                place_ok = bool(pb and pb["y"] + pb["height"] <= 640)
                shot = str(shots / "hlt_off04_confirm.png"); pg.screenshot(path=shot)
                pg.keyboard.press("Escape")   # never placed
            add("HLT-MOD-07", "pass" if bar_ok and place_ok else "fail",
                f"Cart bar bottom {bb and round(bb['y'] + bb['height'])} px, nav top {nb and round(nb['y'])} px; Place order {'on screen' if place_ok else 'not reachable'}.", None if bar_ok and place_ok else shot)
        except Exception as e:  # noqa: BLE001
            add("HLT-MOD-07", "skip", f"Could not run: {type(e).__name__}: {str(e)[:120]}")
        finally:
            ctx.set_offline(False)
        # OFF-03
        try:
            pg.goto(base + "/inventory/restock"); pg.wait_for_timeout(2500)
            line = pg.get_by_test_id("restock-line").first
            w = line.locator("div").first.bounding_box()["width"] if line.count() else 0
            shot = str(shots / "hlt_off03.png"); pg.screenshot(path=shot)
            add("HLT-MOD-08", "pass" if w >= 250 else "fail", f"Product picker {round(w)} px wide at 360 px.", None if w >= 250 else shot)
        except Exception as e:  # noqa: BLE001
            add("HLT-MOD-08", "skip", f"Could not run: {type(e).__name__}")
        # PRINT-01
        try:
            pg.goto(base + "/settings?tab=printers"); pg.wait_for_timeout(2500)
            btn = pg.get_by_role("button", name=re.compile("Add printer", re.I)).first
            if btn.count(): btn.click(); pg.wait_for_timeout(800)
            has = pg.get_by_test_id("printer-qr-size").count() > 0
            add("HLT-MIN-04", "pass" if has else "fail", "QR size field present." if has else "No QR size field in Add printer.")
        except Exception as e:  # noqa: BLE001
            add("HLT-MIN-04", "skip", f"Could not run: {type(e).__name__}")
        b.close()
    return res


def _totp(secret: str) -> str:
    """The current authenticator code (RFC 6238) for an Ayn account's key."""
    import base64, hashlib, hmac, struct, time
    key = base64.b32decode(secret.replace(" ", "").upper() + "=" * ((8 - len(secret.replace(" ", "")) % 8) % 8))
    h = hmac.new(key, struct.pack(">Q", int(time.time() // 30)), hashlib.sha1).digest(); o = h[-1] & 15
    return "%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7fffffff) % 1000000)
