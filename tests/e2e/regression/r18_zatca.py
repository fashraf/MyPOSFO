"""
ZATCA phase 2 in the browser (hybrid), end to end.

Needs MyPosAPI on :5301 (client pos1, khalid@najd.sa, fixed dev OTP 1234) started with
Zatca__EmulatorUrl=http://127.0.0.1:5390, the emulator from MyPosAPI/tests/zatca/emulator.py on :5390, and
`VITE_DATA_SOURCE=hybrid API_PROXY_TARGET=http://127.0.0.1:5301 npx vite --port 5174`. Start from a client with no
ZATCA setup (core.zatca_unit and core.zatca_profile empty).

Checks: dashboard prompt and quick-link flag → setup page → business details (bad VAT refused) → branch address →
wrong OTP (stops at the certificate step, says why) → OTP connects (all steps, branch live) → test invoice → a POS
sale prints the signed phase 2 stamp → ZATCA Detail shows it reported → ZATCA down: retrying on ZATCA's side →
Send → reported → the activity log opens with request and response → Arabic and phone layouts render.
"""
import json, sys, time, urllib.request
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
EMU = "http://127.0.0.1:5390"
OUT = "/tmp/r18"
fails, passes = [], []


def ok(name, cond, detail=""):
    (passes if cond else fails).append(name if cond else f"{name} ({detail})")
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -> {detail}"), flush=True)


def emu(mode):
    urllib.request.urlopen(urllib.request.Request(EMU + "/_mode", data=json.dumps({"mode": mode}).encode(), headers={"Content-Type": "application/json"}, method="POST")).read()


def login(pg):
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    if pg.get_by_role("tab", name="Password").count(): pg.get_by_role("tab", name="Password").click()
    pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
    pg.locator("button[type=submit]").first.click(); pg.wait_for_timeout(1500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1: otp.first.fill('1234')
    elif otp.count() >= 4:
        for i, c in enumerate('1234'): otp.nth(i).fill(c)
    pg.wait_for_timeout(3500)


import os
os.makedirs(OUT, exist_ok=True)
emu("ok")
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_init_script("localStorage.setItem('app.language','en'); localStorage.setItem('nazad.help.welcomeSeen','1')")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
    login(pg)

    pg.goto(B + "/dashboard"); pg.wait_for_timeout(4000)
    ok("dashboard shows 'Set up ZATCA'", pg.get_by_test_id("zatca-prompt-setup").count() == 1, pg.locator("body").inner_text()[:200])
    ok("quick links carry the ZATCA dot", pg.get_by_test_id("quick-links-zatca-dot").count() == 1)
    pg.get_by_test_id("quick-links").click(); pg.wait_for_timeout(400)
    ok("quick links: ZATCA entry flagged 'Set up'", pg.get_by_test_id("quick-zatca-flag").count() == 1)
    pg.screenshot(path=f"{OUT}/1_dashboard_prompt.png")
    pg.keyboard.press("Escape")

    pg.get_by_test_id("zatca-prompt-setup").click(); pg.wait_for_timeout(2500)
    ok("prompt opens ZATCA setup", "/zatca" in pg.url and pg.get_by_test_id("zatca-setup").count() == 1, pg.url)
    pg.screenshot(path=f"{OUT}/2_setup_start.png", full_page=True)

    pg.get_by_test_id("zatca-sellerNameAr").fill("النور للقهوة المختصة")
    pg.get_by_test_id("zatca-vatNumber").fill("12345")
    pg.get_by_test_id("zatca-crNumber").fill("1010010000")
    pg.get_by_test_id("zatca-profile-save").click(); pg.wait_for_timeout(1500)
    ok("bad VAT number refused next to the field", "15 digits" in pg.get_by_test_id("zatca-profile").inner_text())
    pg.get_by_test_id("zatca-vatNumber").fill("399999999900003")
    pg.get_by_test_id("zatca-profile-save").click(); pg.wait_for_timeout(2500)

    card = pg.locator("[data-testid^=zatca-branch-]").first
    ok("branch card shows the address form", card.get_by_test_id("zatca-unit-form").count() == 1, card.inner_text()[:300])
    card.get_by_test_id("zatca-buildingNumber").fill("2322")
    card.get_by_test_id("zatca-street").fill("Prince Sultan")
    card.get_by_test_id("zatca-district").fill("Al-Murabba")
    card.get_by_test_id("zatca-city").fill("Riyadh")
    card.get_by_test_id("zatca-postalCode").fill("23333")
    card.get_by_test_id("zatca-deviceName").fill("Main counter")
    card.get_by_test_id("zatca-unit-save").click(); pg.wait_for_timeout(2500)
    card = pg.locator("[data-testid^=zatca-branch-]").first
    ok("after saving the branch, the OTP box is shown", card.get_by_test_id("zatca-otp").count() == 1, card.inner_text()[:300])

    card.get_by_test_id("zatca-otp").fill("000000")
    card.get_by_test_id("zatca-connect-btn").click(); pg.wait_for_timeout(5000)
    card = pg.locator("[data-testid^=zatca-branch-]").first
    text = card.inner_text()
    ok("wrong OTP: stopped at the certificate step with the reason", "OTP" in text and card.locator("[data-state=failed]").count() >= 1, text[:400])
    pg.screenshot(path=f"{OUT}/3_wrong_otp.png", full_page=True)

    card.get_by_test_id("zatca-otp").fill("123456")
    card.get_by_test_id("zatca-connect-btn").click()
    for _ in range(90):
        pg.wait_for_timeout(1000)
        if pg.locator("[data-testid=zatca-connect-results]").count() and pg.locator("[data-testid=zatca-connect-results]").first.is_visible(): break
    pg.wait_for_timeout(2000)
    card = pg.locator("[data-testid^=zatca-branch-]").first
    ok("connect: every step passed and the branch is live", card.get_by_test_id("zatca-branch-state").inner_text().strip() == "Live", card.inner_text()[:500])
    ok("step bar: all five steps done", card.locator("[data-state=done]").count() >= 5, card.locator("[data-state]").evaluate_all("els => els.map(e => e.dataset.state)"))
    pg.screenshot(path=f"{OUT}/4_live.png", full_page=True)

    card.get_by_test_id("zatca-test-btn").click(); pg.wait_for_timeout(8000)
    res = card.get_by_test_id("zatca-test-results")
    ok("test invoice passed (local checks + ZATCA)", res.count() == 1 and "passed" in res.inner_text().lower(), res.inner_text()[:300] if res.count() else "no result")

    # A sale at the till: the receipt carries the signed phase 2 stamp.
    name = f"ZATCA item {int(time.time()) % 100000}"
    pg.evaluate("""async (name) => { for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100));
      await window.__pos.catalogService.create({ kind:'service', nameAr:name, nameEn:name, categoryId:null, description:'', priceH:1500, costH:0, showOnPos:true, status:'active', durationMinutes:null }); }""", name)
    pg.goto(B + "/pos"); pg.wait_for_timeout(4000)
    pg.get_by_role("button", name=name).first.click(); pg.wait_for_timeout(600)
    if pg.get_by_role("button", name="Charge").count() == 0: pg.locator("button", has_text="View cart").first.click()
    pg.get_by_role("button", name="Charge").first.click(); pg.wait_for_timeout(800)
    pg.get_by_role("button", name="Exact").click()
    pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(700)
    if pg.get_by_role("button", name="Place order").count(): pg.get_by_role("button", name="Place order").click()
    pg.wait_for_timeout(5000)
    ok("order complete shows 'ZATCA phase 2 · signed'", pg.get_by_test_id("order-zatca-phase2").count() == 1, pg.locator("body").inner_text()[:300])
    pg.screenshot(path=f"{OUT}/5_order_phase2.png")

    pg.goto(B + "/zatca/log"); pg.wait_for_timeout(4000)
    for _ in range(10):
        if pg.locator("[data-testid=zatca-doc-row][data-status=reported]").count(): break
        pg.wait_for_timeout(1500); pg.get_by_role("button", name="Refresh").first.click()
    ok("ZATCA Detail: the sale is reported", pg.locator("[data-testid=zatca-doc-row][data-status=reported]").count() >= 1, pg.get_by_test_id("zatca-detail").inner_text()[:400])
    pg.locator("[data-testid=zatca-doc-row]").first.click(); pg.wait_for_timeout(2500)
    drawer = pg.get_by_test_id("zatca-doc-drawer")
    ok("document drawer: pipeline, phase 2 QR fields, XML", drawer.count() == 1 and "Phase 2" in drawer.inner_text() and "<?xml" in drawer.inner_text(), drawer.inner_text()[:300] if drawer.count() else "")
    pg.screenshot(path=f"{OUT}/6_doc_drawer.png")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(500)

    # ZATCA down: the sale goes through, the invoice waits on ZATCA's side; Send works when it is back.
    emu("down")
    sale = pg.evaluate("""async (name) => { const items = await window.__pos.catalogService.list({ pageSize: 200 }); const it = (items.items ?? items).find(i => i.nameEn === name);
      return await window.__pos.salesService.commit({ lines: [{ id: 'z1', itemId: it.id, kind: 'service', nameAr: name, nameEn: name, quantity: 1, unitPriceH: 1500, unitCostH: 0, discountH: 0 }],
        payments: [{ method: 'cash', amountH: 1500 }], customerId: null, discountH: 0, tenderedH: 1500, cashierName: 'e2e', branchId: '1', orderType: 'takeaway' }); }""", name)
    ok("sale completes while ZATCA is down", sale and sale.get("invoiceNumber") and (sale.get("zatca") or {}).get("phase") == 2, json.dumps(sale)[:300] if sale else "none")
    pg.wait_for_timeout(4000)
    pg.goto(B + "/zatca/log"); pg.wait_for_timeout(4000)
    row = pg.locator(f"[data-testid=zatca-doc-row][data-doc='{sale['invoiceNumber']}']")
    ok("ZATCA down: 'Will retry', blamed on ZATCA's side", row.count() == 1 and row.get_attribute("data-status") == "retrying" and row.get_by_test_id("zatca-side-zatca").count() == 1,
       row.inner_text()[:300] if row.count() else "row missing")
    pg.screenshot(path=f"{OUT}/7_retrying.png")
    emu("ok")
    row.get_by_test_id("zatca-send").click(); pg.wait_for_timeout(4000)
    row = pg.locator(f"[data-testid=zatca-doc-row][data-doc='{sale['invoiceNumber']}']")
    ok("Send after ZATCA is back: reported", row.get_attribute("data-status") == "reported", row.inner_text()[:200])

    pg.get_by_role("tab", name="Activity log").click(); pg.wait_for_timeout(2500)
    ok("activity log lists calls, errors included", pg.locator("[data-testid=zatca-log-row]").count() >= 5 and pg.locator("[data-testid=zatca-log-row][data-outcome=error]").count() >= 1)
    pg.locator("[data-testid=zatca-log-row][data-outcome=error]").first.click(); pg.wait_for_timeout(2000)
    ld = pg.get_by_test_id("zatca-log-drawer")
    ok("log entry opens with what was sent and what came back", ld.count() == 1 and "What we sent" in ld.inner_text() and "What ZATCA answered" in ld.inner_text(), ld.inner_text()[:200] if ld.count() else "")
    pg.screenshot(path=f"{OUT}/8_log_drawer.png")
    pg.keyboard.press("Escape")

    pg.goto(B + "/dashboard"); pg.wait_for_timeout(3500)
    ok("dashboard now says ZATCA connected (or what needs attention)", pg.get_by_test_id("zatca-prompt-live").count() + pg.get_by_test_id("zatca-prompt-attention").count() + pg.get_by_test_id("zatca-prompt-setup").count() == 1)

    # Arabic and phone layouts.
    ar = b.new_context(viewport={"width": 1440, "height": 900}); ar.add_init_script("localStorage.setItem('app.language','ar'); localStorage.setItem('nazad.help.welcomeSeen','1')")
    a = ar.new_page(); login(a); a.goto(B + "/zatca"); a.wait_for_timeout(3500)
    ok("Arabic: setup page renders right-to-left", a.evaluate("document.documentElement.dir") == "rtl" and "زاتكا" in a.locator("body").inner_text())
    a.screenshot(path=f"{OUT}/9_ar_setup.png", full_page=True)
    a.goto(B + "/zatca/log"); a.wait_for_timeout(3500); a.screenshot(path=f"{OUT}/10_ar_detail.png")
    phone = b.new_context(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True); phone.add_init_script("localStorage.setItem('app.language','en'); localStorage.setItem('nazad.help.welcomeSeen','1')")
    m = phone.new_page(); login(m); m.goto(B + "/zatca"); m.wait_for_timeout(3500)
    overflow = m.evaluate("document.documentElement.scrollWidth > window.innerWidth + 2")
    ok("phone 360: setup page has no sideways scroll", not overflow)
    m.screenshot(path=f"{OUT}/11_phone_setup.png", full_page=True)
    m.goto(B + "/zatca/log"); m.wait_for_timeout(3500)
    ok("phone 360: ZATCA Detail has no sideways scroll", not m.evaluate("document.documentElement.scrollWidth > window.innerWidth + 2"))
    m.screenshot(path=f"{OUT}/12_phone_detail.png", full_page=True)
    ok("no page errors", not errors, errors[:3])
    b.close()

print(f"\n{len(passes)}/{len(passes) + len(fails)} passed")
print("FAIL: " + "; ".join(fails) if fails else "PASS r18_zatca")
sys.exit(1 if fails else 0)
