"""
Sign-up, tax step, at 01:30 in Riyadh (22:30 UTC the day before): "Today" as the tax registration start date must be
accepted. Before the fix, new Date('YYYY-MM-DD') was read as UTC midnight, so between 00:00 and 03:00 Saudi time
today counted as a future date and Next stayed off. Mock dev server on :5173 (or pass a base URL).
"""
import re, random, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 860}, timezone_id="Asia/Riyadh")
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page()
    pg.clock.set_fixed_time("2026-12-03T22:30:00Z")   # 01:30 on 4 December in Riyadh
    pg.goto(B + "/register"); pg.wait_for_timeout(1500)
    A = lambda a, i=0: pg.locator(f"input[autocomplete={a}]").nth(i)
    A("given-name").fill("QA"); A("family-name").fill("Night"); A("email").fill(f"night{random.randint(1000, 9999)}@ex.com")
    A("tel").fill(f"05{random.randint(10000000, 99999999)}"); A("new-password", 0).fill("Owner@2026x"); A("new-password", 1).fill("Owner@2026x")
    nxt = pg.get_by_role("button", name=re.compile("^(Next|Continue)"))
    nxt.last.click(); pg.wait_for_timeout(800)
    ins = pg.locator("main input:visible"); ins.nth(0).fill("QA Night"); ins.nth(1).fill("اختبار")
    pg.get_by_text(re.compile("^Select")).nth(0).click(); pg.wait_for_timeout(300); pg.get_by_role("option").first.click(); pg.wait_for_timeout(300)
    pg.get_by_text(re.compile("^Select")).nth(0).click(); pg.wait_for_timeout(300); pg.get_by_role("option").first.click(); pg.wait_for_timeout(300)
    nxt.last.click(); pg.wait_for_timeout(800)
    pg.locator("main input:visible").nth(0).fill("1010" + str(random.randint(100000, 999999)))
    pg.locator("main input:visible").nth(1).fill("3" + str(random.randint(10**12, 10**13 - 1)) + "3")
    pg.locator("main form button, main button").filter(has_text=re.compile("Select|Pick|date", re.I)).last.click(); pg.wait_for_timeout(400)
    pg.get_by_role("button", name="Today").click(); pg.wait_for_timeout(400)
    body = pg.locator("main").inner_text()
    ok = nxt.last.is_enabled() and "Dec 04, 2026" in body and "future" not in body.lower()
    print("PASS r19_tax_date_riyadh_night" if ok else f"FAIL r19: Next enabled={nxt.last.is_enabled()} · {re.sub(chr(10), ' ', body)[-200:]}")
    b.close()
    sys.exit(0 if ok else 1)
