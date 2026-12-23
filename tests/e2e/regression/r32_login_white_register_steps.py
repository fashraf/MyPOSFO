"""
Production feedback 2026-12-23. Mock mode, dev server :5173.

01  Sign-in opened in the dark theme on computers set to dark: the default followed the system. Now white unless
    the person chooses dark (new storage key, so the old automatic "system" value is not read).
02  Registration: Next on an incomplete step greyed out with one line; the missing fields were not shown. Now Next
    stays on the step and marks every missing field of that step.
03  The emailed-code failure no longer shows internal details (API sends no reason; the page shows one generic line).
"""
import re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(color_scheme="dark", viewport={"width": 1440, "height": 900})
    pg = ctx.new_page()
    pg.goto(B + "/#/login" if "#" in B else B + "/login"); pg.wait_for_timeout(1500)
    if "login" not in pg.url: pg.goto(B + "/#/login"); pg.wait_for_timeout(1500)
    theme = pg.evaluate("document.documentElement.dataset.theme")
    check("01 sign-in is white on a dark-mode computer", theme == "light", theme)
    pg.evaluate("localStorage.setItem('app.theme', 'system')"); pg.reload(); pg.wait_for_timeout(1200)
    check("01 the old automatic 'system' value is ignored", pg.evaluate("document.documentElement.dataset.theme") == "light")

    pg.goto(pg.url.replace("login", "register")); pg.wait_for_timeout(1800)
    nxt = pg.get_by_role("button", name=re.compile(r"^(Next|التالي)"))
    check("02 Next is pressable on an empty step", nxt.count() > 0 and nxt.first.is_enabled())
    nxt.first.click(); pg.wait_for_timeout(600)
    invalid = pg.locator('[aria-invalid="true"]').count()
    check("02 Next marks the missing fields of the step", invalid >= 4, invalid)
    check("02 still on the first step", pg.locator('[aria-current="step"]').first.inner_text().strip().startswith("1"))
    phone = b.new_page(viewport={"width": 360, "height": 720}, color_scheme="dark")
    phone.goto(pg.url); phone.wait_for_timeout(1500)
    phone.get_by_role("button", name=re.compile(r"^(Next|التالي)")).first.click(); phone.wait_for_timeout(500)
    check("02 the same on a phone", phone.locator('[aria-invalid="true"]').count() >= 4)
    b.close()

src = open("src/i18n/locales/en.ts", encoding="utf-8").read()
check("03 generic text, no Ayn or email-account details", "We could not send the code right now" in src and "check the email account in Ayn" not in src)
for f in ("src/features/auth/pages/OtpPage.tsx", "src/features/auth/pages/ForgotPassword.tsx"):
    check(f"03 {f.rsplit('/',1)[1]} shows no delivery reason", "delivery.error" not in open(f, encoding="utf-8").read())

print(f"\n{'ALL PASS' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
