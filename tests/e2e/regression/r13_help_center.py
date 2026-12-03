"""HELP-CENTER (Dec 3): sign-in page is the platform's (Nazad on top, "More than a POS", no Nazad at the bottom);
the header has an icon-only Quick links and a dark blue Help; Help has "On this page" and "Everything", a search, and
the welcome tour opens once on a first visit (forced here; automated browsers skip it otherwise).
Mock mode, dev server on :5173. Runs in English and Arabic, desktop and phone."""
from playwright.sync_api import sync_playwright

B = "http://localhost:5173"
fails = []

def check(lang, w, h):
    tag = f"[{lang} {w}px]"
    ctx = b.new_context(viewport={"width": w, "height": h})
    ctx.add_init_script(
        f"localStorage.setItem('app.language','{lang}');"
        "localStorage.setItem('help.forceWelcome','1');localStorage.setItem('help.welcomeDelayMs','600')"
    )
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:200]))

    pg.goto(B + "/login"); pg.wait_for_timeout(1200)
    if w >= 1024 and not pg.get_by_test_id("auth-nazad").is_visible(): fails.append(f"{tag} Nazad mark not at the top")
    if not pg.locator("text=" + ("More than a POS" if lang == "en" else "أكثر من نقطة بيع")).locator("visible=true").count(): fails.append(f"{tag} 'More than a POS' missing")
    if pg.locator("text=Powered by Nazad").count() and pg.locator("text=Powered by Nazad").first.is_visible(): fails.append(f"{tag} Nazad still at the bottom")

    # Every kind of business, not only restaurants, with a short line each.
    tiles = pg.get_by_test_id("industry-tiles").locator("visible=true")
    if tiles.count() == 0 or tiles.first.locator("li").count() != 6: fails.append(f"{tag} industry tiles missing on sign-in")
    elif ("Laundry" if lang == "en" else "المغاسل") not in tiles.first.inner_text(): fails.append(f"{tag} laundry not listed on sign-in")
    pg.locator("input[autocomplete=username]").fill("owner@alnoor.sa")
    pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("form button[type=submit]").last.click(); pg.wait_for_timeout(2500)

    # The welcome tour, once.
    try:
        pg.wait_for_selector("[data-testid=welcome-tour]", timeout=6000)
    except Exception:
        fails.append(f"{tag} welcome tour did not open on the first visit")
    else:
        for _ in range(7): pg.get_by_test_id("welcome-next").click(); pg.wait_for_timeout(250)
        pg.get_by_test_id("welcome-next").click(); pg.wait_for_timeout(900)  # "Start working" ends on Help
        if not pg.get_by_test_id("help-panel").is_visible(): fails.append(f"{tag} finishing the tour should open Help")
        pg.keyboard.press("Escape"); pg.wait_for_timeout(400)
        pg.reload(); pg.wait_for_timeout(2500)
        if pg.get_by_test_id("welcome-tour").count(): fails.append(f"{tag} welcome tour came back after it was seen")

    # Header: Quick links is an icon only; Help is dark blue with a white icon.
    ql = pg.get_by_test_id("quick-links")
    if ql.count() and ql.inner_text().strip(): fails.append(f"{tag} Quick links still shows text: {ql.inner_text()!r}")
    hb = pg.get_by_test_id("help-button")
    if not hb.is_visible(): fails.append(f"{tag} Help button not visible")
    bg = hb.evaluate("e => getComputedStyle(e).backgroundColor")
    if bg != "rgb(30, 58, 138)": fails.append(f"{tag} Help button colour {bg}")

    # On this page, on the till.
    pg.goto(B + "/pos"); pg.wait_for_timeout(1500)
    hb.click(); pg.wait_for_timeout(700)
    if not pg.get_by_test_id("help-guide-pos").is_visible(): fails.append(f"{tag} 'On this page' is not the POS guide")
    if not pg.get_by_test_id("help-flow").is_visible(): fails.append(f"{tag} workflow animation missing")
    # Everything → another guide → open it.
    pg.get_by_test_id("help-tab-all").click(); pg.wait_for_timeout(300)
    if not pg.get_by_test_id("help-industries").is_visible(): fails.append(f"{tag} industries missing in Help → Everything")
    pg.get_by_test_id("help-topic-inventory").click(); pg.wait_for_timeout(400)
    pg.get_by_test_id("help-open-page").click(); pg.wait_for_timeout(1200)
    if "/inventory" not in pg.url: fails.append(f"{tag} 'Open this page' went to {pg.url}")
    # Search.
    pg.keyboard.press("?"); pg.wait_for_timeout(500)
    if not pg.get_by_test_id("help-panel").is_visible(): fails.append(f"{tag} '?' did not open Help")
    pg.get_by_test_id("help-search").fill("refund" if lang == "en" else "استرجاع"); pg.wait_for_timeout(300)
    if "Sales" not in pg.get_by_test_id("help-panel").inner_text() and "المبيعات" not in pg.get_by_test_id("help-panel").inner_text():
        fails.append(f"{tag} search for refund did not find Sales")
    sw = pg.evaluate("document.documentElement.scrollWidth")
    if sw > w: fails.append(f"{tag} page wider than the screen ({sw})")
    if errs: fails.append(f"{tag} page errors: {errs[:2]}")
    ctx.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    for lang in ("en", "ar"):
        check(lang, 1440, 900)
        check(lang, 390, 844)
    b.close()

print("FAIL: " + "; ".join(fails) if fails else "PASS r13_help_center")
