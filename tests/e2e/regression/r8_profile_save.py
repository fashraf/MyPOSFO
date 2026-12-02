"""PROFILE-SAVE: a person whose username is their email (every account made by Ayn or sign-up) could not save the
Profile page ("Some fields need attention"), so the starter name kept coming back. Mock mode, dev server on :5173."""
from playwright.sync_api import sync_playwright

B = "http://localhost:5173"
fails = []

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:300]))
    pg.goto(B + "/login"); pg.wait_for_timeout(900)
    pg.locator("input[autocomplete=username]").fill("owner@alnoor.sa")
    pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(2500)

    # Make the signed-in owner look like a server-made account: username = email.
    pg.evaluate("""async () => {
        const s = window.__pos.userService; const me = await s.current();
        await s.update(me.id, { ...me, username: me.email, password: '' });
    }""")

    pg.goto(B + "/profile"); pg.wait_for_timeout(1500)
    # One Name field (same as Users → Edit), email read-only, mobile.
    if not pg.locator("main input[type=email], main input[disabled]").first.is_disabled(): fails.append("email field should be read-only")
    pg.get_by_test_id("profile-name").fill("Fahad Ashraf")
    # Username is editable on Profile too (it used to be read-only, so a seeded "faisal" could never change).
    pg.get_by_test_id("profile-username").fill("fa")
    if "3–40 characters" not in pg.locator("main").inner_text(): fails.append("short username not flagged")
    pg.get_by_test_id("profile-username").fill("fahad.a")
    pg.get_by_role("button", name="Save").first.click(); pg.wait_for_timeout(600)
    pg.get_by_role("button", name="Confirm and save").click(); pg.wait_for_timeout(1500)
    if "Could not save" in pg.locator("body").inner_text(): fails.append("save refused")

    pg.reload(); pg.wait_for_timeout(2500)
    name = pg.get_by_test_id("profile-name").input_value()
    # Users → Edit shows the same name (one record).
    me_id = pg.evaluate("async () => (await window.__pos.userService.current()).id")
    pg.goto(B + f"/users/{me_id}/edit"); pg.wait_for_timeout(1500)
    if pg.get_by_test_id("user-name").input_value() != "Fahad Ashraf": fails.append("Users → Edit shows a different name")
    uname = pg.evaluate("async () => (await window.__pos.userService.current()).username")
    if uname != "fahad.a": fails.append(f"username after save = {uname!r}")
    pg.goto(B + "/profile"); pg.wait_for_timeout(1200)
    if name != "Fahad Ashraf": fails.append(f"name after reload = {name!r}")
    if "Fahad Ashraf" not in pg.locator("aside").inner_text(): fails.append("sidebar still shows the old name")
    if errs: fails.append(f"page errors: {errs[:2]}")
    b.close()

print("FAIL: " + "; ".join(fails) if fails else "PASS r8_profile_save")
