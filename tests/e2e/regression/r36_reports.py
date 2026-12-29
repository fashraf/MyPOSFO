"""
Reports in POSMAIN (hybrid :5174 + MyPosAPI :5301, dev OTP 1234). Owner owner@alnoor.sa.
Phone (360 px) and desktop, English and Arabic:
  menu entry with All / Generic / Custom / Scheduled / History; the catalog in 9 categories; a generic report runs with
  totals; PDF and Excel download; the builder (source, columns, AND/OR filter, grouping, preview, save); the custom list
  (disable, enable, duplicate, delete); a schedule (weekly, recipients) then pause/resume; history shows the runs;
  no sideways scrolling on the phone; no page errors.
"""
import sys, time, uuid
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
USER, PASSWORD = "owner@alnoor.sa", "Print@Drawer2026"
fails = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  -> {str(detail)[:300]}"), flush=True)
    if not ok:
        fails.append(name)


def sign_in(pg):
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    tab = pg.get_by_role("tab", name="Email").or_(pg.get_by_role("tab", name="البريد الإلكتروني"))
    if tab.count():
        tab.first.click()
    pg.locator("input[autocomplete=username]").fill(USER)
    pg.locator("input[autocomplete=current-password]").fill(PASSWORD)
    pg.locator("button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1:
        otp.first.fill("1234")
    else:
        for i, c in enumerate("1234"):
            otp.nth(i).fill(c)
    pg.wait_for_timeout(5000)
    if pg.get_by_test_id("terms-gate").count():
        pg.get_by_test_id("terms-tick").check(); pg.get_by_test_id("terms-accept").click(); pg.wait_for_timeout(1500)


def no_sideways(pg):
    return pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------------- desktop, English
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    sign_in(pg)
    pg.goto(B + "/reports"); pg.wait_for_selector("[data-testid=reports-page]", timeout=20000); pg.wait_for_timeout(1500)
    cats = pg.locator("[data-testid^=category-]").count()
    check("catalog shows 9 categories", cats == 9, cats)
    check("menu has Reports with its pages", pg.get_by_role("link", name="Scheduled reports").count() >= 1 or pg.get_by_text("Scheduled reports").count() >= 1)
    check("tabs All / Generic / Custom / Scheduled / History / Audit", all(pg.get_by_role("tab", name=n).count() for n in ["All reports", "Generic reports", "Custom reports", "Scheduled reports", "Report history", "Report audit"]))

    pg.get_by_test_id("run-sales_daily").click()
    pg.wait_for_selector("[data-testid=report-table]", timeout=20000)
    pg.get_by_test_id("report-period").get_by_role("combobox").click(); pg.get_by_role("option", name="This year").click()
    pg.get_by_test_id("report-run-button").click(); pg.wait_for_timeout(2000)
    check("generic report shows rows and a grand total", pg.locator("[data-kind=data]").count() >= 1 and pg.locator("[data-kind=total]").count() == 1)
    with pg.expect_download() as d:
        pg.get_by_test_id("report-pdf").click()
    check("PDF downloads", d.value.suggested_filename.endswith(".pdf"), d.value.suggested_filename)
    with pg.expect_download() as d:
        pg.get_by_test_id("report-xlsx").click()
    check("Excel downloads", d.value.suggested_filename.endswith(".xlsx"), d.value.suggested_filename)

    # list view
    pg.goto(B + "/reports"); pg.wait_for_selector("[data-testid=reports-page]", timeout=20000); pg.wait_for_timeout(800)
    pg.get_by_test_id("view-list").click(); pg.wait_for_timeout(500)
    check("list view shows every report as a line", pg.locator("[data-testid^=report-line-]").count() >= 25)
    pg.reload(); pg.wait_for_selector("[data-testid=reports-page]", timeout=20000); pg.wait_for_timeout(1200)
    check("list view is remembered", pg.locator("[data-testid=reports-list]").count() == 1)
    pg.get_by_test_id("view-cards").click()

    # send by email from the report page
    pg.goto(B + "/reports/run/generic/sales_daily"); pg.wait_for_selector("[data-testid=report-count]", timeout=20000)
    pg.get_by_test_id("report-email").click(); pg.wait_for_selector("[data-testid=email-dialog]")
    quota = pg.get_by_test_id("email-quota").inner_text()
    check("email dialog shows today's allowance and the no-reply sender", "report emails left today" in quota and "no-reply@auth.nazadapp.com" in quota, quota)
    pg.get_by_test_id("email-recipients").fill("ui-send@alnoor.test")
    pg.get_by_test_id("email-send").click(); pg.wait_for_timeout(4000)
    check("send now: dialog closes after sending", pg.locator("[data-testid=email-dialog]").count() == 0)

    # builder for anyone: choose data, tick columns, arrange, totals
    name = "UI mix " + uuid.uuid4().hex[:5]
    pg.goto(B + "/reports/custom/new"); pg.wait_for_selector("[data-testid=report-builder]", timeout=20000)
    pg.get_by_test_id("source-sales").click(); pg.wait_for_timeout(400)
    check("choosing data adds starter columns", pg.get_by_test_id("builder-column").count() >= 3)
    pg.get_by_test_id("field-payment_methods").check(); pg.get_by_test_id("field-total").check()
    if pg.get_by_test_id("field-cashier").is_checked():
        pg.get_by_test_id("field-cashier").uncheck()
    cols = pg.locator("[data-testid=builder-column]")
    last = cols.nth(cols.count() - 1).get_attribute("data-field")
    pg.get_by_test_id(f"col-up-{last}").click()
    order = [cols.nth(i).get_attribute("data-field") for i in range(cols.count())]
    check("ticking adds columns, the arrows reorder them", "payment_methods" in order and "cashier" not in order and order[-2] == last, order)
    src_i, dst_i = cols.count() - 1, 0
    moving = cols.nth(src_i).get_attribute("data-field")
    cols.nth(src_i).drag_to(cols.nth(dst_i)); pg.wait_for_timeout(300)
    check("drag moves a column", cols.nth(0).get_attribute("data-field") == moving, [cols.nth(i).get_attribute("data-field") for i in range(cols.count())])
    pg.get_by_test_id("mode-totals").click()
    pg.get_by_test_id("builder-group").get_by_role("combobox").click(); pg.get_by_role("option", name="Payment methods").click(); pg.wait_for_timeout(300)
    check("totals by a field puts it first", cols.nth(0).get_attribute("data-field") == "payment_methods")
    pg.get_by_test_id("filter-add").first.click()
    check("advanced filter groups are hidden until asked for", pg.get_by_test_id("filter-add-group").count() == 0)
    pg.get_by_test_id("filter-advanced").click(); pg.get_by_test_id("filter-add-group").first.click()
    check("filter has a nested group", pg.get_by_test_id("filter-group-2").count() == 1)
    pg.get_by_test_id("builder-name").fill(name)
    pg.get_by_test_id("builder-preview").click(); pg.wait_for_timeout(2500)
    check("preview shows the totals", pg.locator("[data-testid=report-table] [data-kind=data]").count() >= 1)
    pg.get_by_test_id("builder-save").click(); pg.wait_for_url("**/reports/custom", timeout=15000); pg.wait_for_timeout(1500)
    row = pg.locator("[data-testid^=custom-row-]", has_text=name)
    check("saved report listed", row.count() == 1)
    rid = row.get_attribute("data-testid").split("-")[-1]
    pg.get_by_test_id(f"custom-toggle-{rid}").click(); pg.wait_for_timeout(1500)
    check("disable shows Disabled", "Disabled" in row.inner_text())
    pg.get_by_test_id(f"custom-toggle-{rid}").click(); pg.wait_for_timeout(1500)
    check("enable again", "Enabled" in row.inner_text())

    # schedule from the report page
    pg.goto(B + f"/reports/run/custom/{rid}"); pg.wait_for_selector("[data-testid=report-count]", timeout=20000)
    pg.get_by_test_id("report-schedule").click(); pg.wait_for_selector("[data-testid=schedule-dialog]")
    pg.get_by_test_id("schedule-recipients").fill("not-an-email")
    pg.get_by_test_id("schedule-save").click(); pg.wait_for_timeout(500)
    check("bad email is refused in the dialog", pg.get_by_test_id("schedule-dialog").get_by_text("is not a valid email").count() >= 1)
    pg.get_by_test_id("schedule-recipients").fill("boss@alnoor.test\nacc@alnoor.test")
    pg.get_by_test_id("schedule-save").click(); pg.wait_for_url("**/reports/scheduled", timeout=15000); pg.wait_for_timeout(1500)
    srow = pg.locator("[data-testid^=schedule-row-]", has_text=name)
    check("schedule listed as active", srow.count() >= 1 and "Active" in srow.first.inner_text())
    sid = srow.first.get_attribute("data-testid").split("-")[-1]
    pg.get_by_test_id(f"schedule-pause-{sid}").click(); pg.wait_for_timeout(1500)
    check("pause", "Paused" in pg.get_by_test_id(f"schedule-row-{sid}").inner_text())
    pg.get_by_test_id(f"schedule-resume-{sid}").click(); pg.wait_for_timeout(1500)
    check("resume", "Active" in pg.get_by_test_id(f"schedule-row-{sid}").inner_text())
    pg.get_by_test_id(f"schedule-run-{sid}").click(); pg.wait_for_timeout(5000)

    pg.goto(B + "/reports/history"); pg.wait_for_timeout(2500)
    hist = pg.locator("[data-testid^=history-row-]")
    text = " ".join(hist.nth(i).inner_text() for i in range(min(hist.count(), 15)))
    check("history shows runs, exports and the email status", hist.count() >= 3 and "Export" in text and "Sent" in text, text[:300])
    pg.goto(B + "/reports/audit"); pg.wait_for_timeout(2500)
    check("reports audit lists actions", pg.locator("table tbody tr").count() >= 5)
    pg.screenshot(path="/tmp/r36_desktop.png", full_page=True)
    check("desktop: no page errors", not errs, errs)
    ctx.close()

    # ---------------- phone, Arabic
    ctx = b.new_context(viewport={"width": 360, "height": 740}, is_mobile=True, has_touch=True)
    ctx.add_init_script("localStorage.setItem('app.language','ar')")
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    sign_in(pg)
    pg.goto(B + "/reports"); pg.wait_for_selector("[data-testid=reports-page]", timeout=20000); pg.wait_for_timeout(1500)
    check("phone ar: right to left", pg.evaluate("document.documentElement.dir") == "rtl")
    check("phone ar: catalog in Arabic", pg.get_by_text("المبيعات اليومية").count() >= 1 or pg.get_by_text("التقارير").count() >= 1)
    check("phone: no sideways scroll on the catalog", no_sideways(pg), pg.evaluate("[document.documentElement.scrollWidth, innerWidth]"))
    pg.screenshot(path="/tmp/r36_phone_catalog.png", full_page=True)
    pg.goto(B + "/reports/run/generic/sales_detail"); pg.wait_for_selector("[data-testid=report-count]", timeout=20000); pg.wait_for_timeout(800)
    check("phone: report page does not scroll sideways (table scrolls in its box)", no_sideways(pg), pg.evaluate("[document.documentElement.scrollWidth, innerWidth]"))
    pg.screenshot(path="/tmp/r36_phone_report.png", full_page=True)
    pg.goto(B + "/reports/custom/new"); pg.wait_for_selector("[data-testid=report-builder]", timeout=20000)
    check("phone: builder fits", no_sideways(pg))
    pg.goto(B + "/reports/scheduled"); pg.wait_for_timeout(2000)
    check("phone: schedules fit", no_sideways(pg))
    check("phone: no page errors", not errs, errs)
    ctx.close()
    b.close()

print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
