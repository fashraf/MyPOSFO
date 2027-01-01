"""POS price / discount dialog on an Android till (1 Jan 2027): deleting the number closed the keyboard and the next key went
nowhere. Root cause: Modal re-ran its "focus the panel" effect on every render (onClose is a new function each render), so
every keystroke moved focus off the field. Earlier tests used fill() (one event), which never notices lost focus.
Here: a touch device, the field typed one key at a time, focus checked after every key. Mock mode, dev server on :5173."""
import re
from playwright.sync_api import sync_playwright

B = "http://localhost:5173"
fails = []; passes = []
def check(name, ok, detail=""):
    (passes if ok else fails).append(f"{name}{(' — ' + detail) if detail else ''}")

with sync_playwright() as p:
    b = p.chromium.launch()
    c = b.new_context(viewport={"width": 1366, "height": 768}, has_touch=True, is_mobile=False)
    c.add_init_script("localStorage.setItem('app.language','en')")
    pg = c.new_page()
    pg.goto(B + "/login"); pg.wait_for_timeout(1000)
    pg.locator("input[autocomplete=username]").fill("owner@alnoor.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("form button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    pg.evaluate("""async () => { for (let i = 0; i < 80 && !window.__pos; i++) await new Promise(r => setTimeout(r, 100));
      const P = window.__pos; const me = await P.userService.current(); const b = me.defaultBranchId || me.branchIds[0];
      const s = await P.restaurantSessionService.status(b);
      if (!s.open) await P.restaurantSessionService.open({ branchId: b, openingBalanceH: 0 }, { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS }); }""")
    pg.goto(B + "/pos"); pg.wait_for_timeout(1800)
    # a plain product (a combo or an item with options has no single price to change)
    pg.locator("main button").filter(has_text="Date Cake").first.click(); pg.wait_for_timeout(600)
    pg.locator("[data-testid^=price-override-]").first.click(); pg.wait_for_timeout(500)
    field = pg.locator("[data-testid=price-override-value]")
    field.tap(); pg.wait_for_timeout(300)
    lost = []
    start = field.input_value()
    for i in range(len(start)):                       # delete the number one key at a time, as on the till
        pg.keyboard.press("Backspace"); pg.wait_for_timeout(120)
        if not pg.evaluate("document.activeElement?.dataset?.testid === 'price-override-value'"): lost.append(f"after delete {i + 1}")
    for ch in "17.5":                                 # then type the new price one key at a time
        pg.keyboard.type(ch); pg.wait_for_timeout(120)
        if not pg.evaluate("document.activeElement?.dataset?.testid === 'price-override-value'"): lost.append(f"after '{ch}'")
    check("Price dialog keeps the field focused while deleting and typing", not lost, f"lost focus {lost[:4]}")
    check("Price dialog ends with exactly what was typed", field.input_value() == "17.5", f"started {start!r}, now {field.input_value()!r}")
    reason = pg.locator("[data-testid=price-override-reason]")
    reason.tap(); pg.keyboard.type("damaged box", delay=60)
    check("Reason box takes a whole word typed key by key", reason.input_value() == "damaged box", repr(reason.input_value()))
    b.close()

for x in passes: print("PASS", x)
for x in fails: print("FAIL", x)
raise SystemExit(1 if fails else 0)
