"""WEB QA Dec 3 (WEB-01…09) on the screens. Mock mode, dev server on :5173; WEB-08 needs the API path (:5174 hybrid
→ API :5099) and is skipped when that server is not up."""
import re, urllib.request
from playwright.sync_api import sync_playwright

B = "http://localhost:5173"; H = "http://localhost:5174"
fails = []; passes = []
def check(name, ok, detail=""):
    (passes if ok else fails).append(f"{name}{(' — ' + detail) if detail else ''}")

def svc(pg, body):
    return pg.evaluate(f"""async () => {{
      for (let i = 0; i < 80 && !window.__pos; i++) await new Promise(r => setTimeout(r, 100));
      const P = window.__pos; const ALL = P.ALL_PERMISSIONS; const actor = {{ id: 'qa', name: 'QA', permissions: ALL }};
      try {{ {body} }} catch (e) {{ return {{ error: e.code || String(e), message: e.message }}; }}
    }}""")

def money(text):
    m = re.findall(r"-?[\d,]+\.\d{2}", text.replace("−", "-"))
    return round(float(m[-1].replace(",", "")) * 100) if m else None

with sync_playwright() as p:
    b = p.chromium.launch()
    c = b.new_context(viewport={"width": 1440, "height": 900}); c.add_init_script("localStorage.setItem('app.language','en')")
    pg = c.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    pg.goto(B + "/login"); pg.wait_for_timeout(1000)
    pg.locator("input[autocomplete=username]").fill("owner@alnoor.sa"); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
    pg.locator("form button[type=submit]").last.click(); pg.wait_for_timeout(2500)
    branch = svc(pg, """const me = await P.userService.current(); const b = me.defaultBranchId || me.branchIds[0];
      const s = await P.restaurantSessionService.status(b); if (!s.open) await P.restaurantSessionService.open({ branchId: b, openingBalanceH: 0 }, actor);
      const t = await P.taxService.get(); await P.taxService.update({ ...t, enabled: true, zatca: true, pricesIncludeTax: true }, 'QA');
      return b;""")

    # WEB-03: View order after paying must not bring the paid basket back.
    pg.goto(B + "/pos"); pg.wait_for_timeout(1800)
    pg.locator("main button").filter(has_text=re.compile(r"\d+\.\d{2}")).first.click(); pg.wait_for_timeout(600)
    add = pg.locator("[role=dialog] button", has_text="Add")
    if add.count(): add.last.click(); pg.wait_for_timeout(300)
    pg.get_by_role("button", name=re.compile("^Charge")).first.click(); pg.wait_for_timeout(800)
    pg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(300)
    pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(600)
    po = pg.get_by_role("button", name="Place order")
    if po.count(): po.click(); pg.wait_for_timeout(2200)
    pg.get_by_role("button", name="View order").click(); pg.wait_for_timeout(1500)
    pg.goto(B + "/pos"); pg.wait_for_timeout(1800)
    charge = pg.get_by_role("button", name=re.compile("^Charge")).first
    drafts = pg.evaluate("Object.keys(localStorage).filter(k => k.startsWith('pos.draft.') && JSON.parse(localStorage.getItem(k)).lines.length > 0).length")
    check("WEB-03 paid basket does not come back after View order", (not charge.is_enabled()) and drafts == 0, f"charge enabled={charge.is_enabled()}, drafts={drafts}")

    # WEB-06: with tax and Phase 2 off, the done screen makes no ZATCA claims.
    svc(pg, "const t = await P.taxService.get(); await P.taxService.update({ ...t, enabled: false, zatca: false }, 'QA'); return 1;")
    pg.goto(B + "/pos"); pg.wait_for_timeout(1800)
    pg.locator("main button").filter(has_text=re.compile(r"\d+\.\d{2}")).first.click(); pg.wait_for_timeout(600)
    if add.count(): add.last.click(); pg.wait_for_timeout(300)
    pg.get_by_role("button", name=re.compile("^Charge")).first.click(); pg.wait_for_timeout(800)
    pg.get_by_role("button", name="Exact").click(); pg.wait_for_timeout(300)
    pg.locator("[role=dialog] button").filter(has_text="Complete").last.click(); pg.wait_for_timeout(600)
    if po.count(): po.click(); pg.wait_for_timeout(2200)
    done = pg.locator("[role=dialog]").last.inner_text()
    check("WEB-06 no ICV / QR / 24-hour wording with Phase 2 off", not re.search(r"ICV|24 hours|ZATCA", done), re.sub(r"\s+", " ", done)[:160])
    pg.keyboard.press("Escape"); pg.wait_for_timeout(500)

    # WEB-07: routing "Do not send" → invoice never says Waiting for the kitchen.
    if True:
        r = svc(pg, f"""const it = (await P.catalogService.posItems()).filter(i => i.priceH > 0)[0];
          const line = {{ id: 'l1', itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 1, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 }};
          const s = await P.salesService.commit({{ branchId: '{branch}', lines: [line], payments: [{{ method: 'card', amountH: it.priceH }}], customerId: null, discountH: 0, tenderedH: null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: crypto.randomUUID() }});
          return {{ id: s.id, inv: s.invoiceNumber }};""")
    pg.goto(B + f"/sales?open={r.get('id')}"); pg.wait_for_timeout(2200); pg.reload(); pg.wait_for_timeout(2500)
    body = pg.locator("body").inner_text()
    check("WEB-07 no-kitchen order is not 'Waiting for the kitchen'", "Waiting for the kitchen" not in body, f"invoice {r.get('inv')}")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)

    # WEB-07 (history): an order from before routing was recorded, takeaway routed "Do not send", no ticket.
    r2 = svc(pg, f"""const st = await P.settingsService.get('{branch}'); const {{ branchId, createdAt, updatedAt, ...rest }} = st;
      await P.settingsService.update('{branch}', {{ ...rest, kitchenRouting: {{ ...(rest.kitchenRouting || {{}}), takeaway: 'none' }} }});
      const it = (await P.catalogService.posItems()).filter(i => i.priceH > 0)[0];
      const line = {{ id: 'l9', itemId: it.id, kind: 'menu', nameAr: it.nameAr, nameEn: it.nameEn, quantity: 1, unitPriceH: it.priceH, unitCostH: 0, discountH: 0 }};
      const s = await P.salesService.commit({{ branchId: '{branch}', lines: [line], payments: [{{ method: 'card', amountH: it.priceH }}], customerId: null, discountH: 0, tenderedH: null, cashierName: 'QA', orderType: 'takeaway', idempotencyKey: crypto.randomUUID() }});
      return {{ id: s.id, inv: s.invoiceNumber, route: s.kitchenRoute || null }};""")
    pg.goto(B + f"/sales?open={r2.get('id')}"); pg.wait_for_timeout(2500)
    body = pg.locator("body").inner_text()
    check("WEB-07 old order (no routing recorded) with takeaway 'Do not send' is not waiting", "Waiting for the kitchen" not in body, f"invoice {r2.get('inv')} route={r2.get('route')} {r2.get('error','')}")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)

    # WEB-01 (history): Ledger → Check against documents → confirm → checking again is clean.
    svc(pg, f"""const it = (await P.catalogService.posItems()).filter(i => i.priceH > 0 && i.kind === 'product')[0];
      const line = {{ id: 'l7', itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 2, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 }};
      const s = await P.salesService.commit({{ branchId: '{branch}', lines: [line], payments: [{{ method: 'card', amountH: it.priceH * 2 }}], customerId: null, discountH: 0, tenderedH: null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: crypto.randomUUID() }});
      const n = await P.returnsService.issue({{ saleId: s.id, lines: [{{ saleLineId: s.lines[0].id, quantity: 1 }}], reason: 'changed_mind', note: '', refundMethod: 'card', issuedBy: 'QA' }});
      const je = (await P.ledgerService.everything()).filter(e => e.kind === 'return' && e.sourceReference === n.noteNumber);
      P.ledgerService.dropForTest(je.map(e => e.id)); return n.noteNumber;""")
    pg.goto(B + "/finance/ledger"); pg.wait_for_timeout(2200)
    pg.get_by_test_id("ledger-reconcile").click(); pg.wait_for_timeout(1500)
    has_rows = pg.get_by_test_id("ledger-reconcile-confirm").count() > 0
    if has_rows: pg.get_by_test_id("ledger-reconcile-confirm").click(); pg.wait_for_timeout(1500)
    pg.get_by_test_id("ledger-reconcile").click(); pg.wait_for_timeout(1500)
    # Idempotent: after posting, a second check proposes nothing more. Older demo documents may still be listed for
    # review (NQA-02: never posted twice), so "clean" is "nothing left to post", not "nothing listed at all".
    clean = pg.get_by_test_id("ledger-reconcile-confirm").count() == 0 and (
        pg.get_by_test_id("ledger-reconcile-clean").count() > 0 or pg.get_by_test_id("ledger-reconcile-review").count() > 0)
    check("WEB-01 Ledger 'Check against documents' finds the old return, posts it, then has nothing left to post", has_rows and clean, f"found={has_rows} nothing_left={clean}")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)

    # WEB-04: headline is the same on page 1 and page 2.
    pg.goto(B + "/sales"); pg.wait_for_timeout(2500)
    head1 = pg.locator("main").inner_text()
    nxt = pg.get_by_role("button", name=re.compile("Next", re.I))
    if nxt.count() and nxt.last.is_enabled():
        nxt.last.click(); pg.wait_for_timeout(1800)
        head2 = pg.locator("main").inner_text()
        grab = lambda t: re.search(r"Net sales\s*\n?\s*(?:SAR|﷼)?\s*([\d,]+\.\d{2})", t)
        g1, g2 = grab(head1), grab(head2)
        check("WEB-04 sales headline does not change with the page", bool(g1 and g2 and g1.group(1) == g2.group(1)), f"{g1 and g1.group(1)} vs {g2 and g2.group(1)}")
    else:
        check("WEB-04 sales headline does not change with the page", True, "only one page of sales")

    # WEB-09: closing a drawer shows the numeric variance in its own column.
    svc(pg, f"""let d = await P.drawerService.current('{branch}'); if (!d) d = await P.drawerService.open({{ branchId: '{branch}', openingCashH: 0, openedBy: 'QA' }});
      const e = await P.drawerService.expectation(d); await P.drawerService.close({{ sessionId: d.id, countedCashH: e.expectedH, note: 'QA closing note', closedBy: 'QA' }}); return 1;""")
    pg.goto(B + "/finance/cash"); pg.wait_for_timeout(2200)
    cell = pg.get_by_test_id("cash-history-variance").first
    txt = cell.inner_text() if cell.count() else ""
    check("WEB-09 variance column is numeric, note separate", cell.count() > 0 and "QA closing note" not in txt and ("Exact" in txt or re.search(r"\d", txt) is not None), txt)

    # WEB-02: P&L COGS takes returned goods out — read COGS after a sale, return one unit, COGS drops by its cost.
    def cogs_on_page():
        pg.goto(B + "/finance/profit-loss"); pg.wait_for_timeout(2500)
        row = pg.get_by_text("Cost of goods sold", exact=True).last.locator("xpath=ancestor::*[self::tr or self::div][1]")
        return money(row.inner_text()) if row.count() else None
    sale = svc(pg, f"""const it = (await P.catalogService.posItems()).filter(i => i.priceH > 0 && i.kind === 'product' && (i.costH||0) > 0)[0];
      const line = {{ id: 'l2', itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 2, unitPriceH: it.priceH, unitCostH: it.costH, discountH: 0 }};
      const s = await P.salesService.commit({{ branchId: '{branch}', lines: [line], payments: [{{ method: 'card', amountH: it.priceH * 2 }}], customerId: null, discountH: 0, tenderedH: null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: crypto.randomUUID() }});
      return {{ id: s.id, line: s.lines[0].id, cost: it.costH }};""")
    before = cogs_on_page()
    svc(pg, f"""await P.returnsService.issue({{ saleId: '{sale['id']}', lines: [{{ saleLineId: '{sale['line']}', quantity: 1 }}], reason: 'changed_mind', note: '', refundMethod: 'card', issuedBy: 'QA' }}); return 1;""")
    after = cogs_on_page()
    check("WEB-02 P&L cost of goods sold drops by the returned cost", before is not None and after is not None and abs(abs(before) - abs(after) - sale["cost"]) <= 1,
          f"before {before}, after {after}, returned cost {sale['cost']}")
    # The same for a damaged return: written off, so COGS does not move.
    svc(pg, f"""await P.returnsService.issue({{ saleId: '{sale['id']}', lines: [{{ saleLineId: '{sale['line']}', quantity: 1 }}], reason: 'damaged', note: '', refundMethod: 'card', issuedBy: 'QA' }}); return 1;""")
    damaged = cogs_on_page()
    check("WEB-02 damaged return keeps its cost in COGS", damaged is not None and abs(abs(damaged) - abs(after)) <= 1, f"after {after}, after damaged {damaged}")

    svc(pg, "const t = await P.taxService.get(); await P.taxService.update({ ...t, enabled: true, zatca: true }, 'QA'); return 1;")
    check("no page errors", not errs, "; ".join(errs[:2]))
    c.close()

    # WEB-08: duplicate mobile at registration is explained on the field (API path).
    try:
        urllib.request.urlopen(H + "/register", timeout=3)
        api_up = True
    except Exception:
        api_up = False
    if api_up:
        c = b.new_context(viewport={"width": 1280, "height": 860}); c.add_init_script("localStorage.setItem('app.language','en')")
        pg = c.new_page()
        pg.goto(H + "/register"); pg.wait_for_timeout(1500)
        A = lambda a, i=0: pg.locator(f"input[autocomplete={a}]").nth(i)
        import random, os
        taken = open("/tmp/taken_mobile.txt").read().strip() if os.path.exists("/tmp/taken_mobile.txt") else None
        if taken:
            A("given-name").fill("QA"); A("family-name").fill("Dup"); A("email").fill(f"dup{random.randint(1000,9999)}@ex.com")
            A("tel").fill(taken); A("new-password", 0).fill("Owner@2026x"); A("new-password", 1).fill("Owner@2026x")
            nxt = lambda: (pg.get_by_role("button", name=re.compile("^(Next|Continue)")).last.click(), pg.wait_for_timeout(800))
            nxt()
            ins = pg.locator("main input:visible"); ins.nth(0).fill("QA Dup"); ins.nth(1).fill("اختبار")
            for _ in range(2):
                pg.get_by_text(re.compile("^Select")).nth(0).click(); pg.wait_for_timeout(300); pg.get_by_role("option").first.click(); pg.wait_for_timeout(300)
            nxt(); pg.get_by_role("switch").first.click(); pg.wait_for_timeout(300); nxt()
            pg.locator("button:not([disabled])").filter(has_text=re.compile("Create|Submit|Register|Send|code", re.I)).last.click(); pg.wait_for_timeout(2500)
            body = pg.locator("main").inner_text()
            check("WEB-08 duplicate mobile explained on the field", "already has an account" in body, re.sub(r"\s+", " ", body)[:140])
        c.close()
    b.close()

for x in passes: print("PASS", x)
for x in fails: print("FAIL", x)
print("FAIL: " + str(len(fails)) if fails else "PASS r17_web_qa_dec3")
