"""TXN-SERVER (Dec 3): the same money and tax scenarios against the real server path (hybrid on :5174 → API), for two
brand-new clients created through the sign-up screens: a laundry that is NOT VAT registered and a barber that is.
Needs: API on :5099, mail sink writing to /tmp/mailsink, vite --port 5174 with VITE_DATA_SOURCE=hybrid."""
import email, glob, json, os, random, re, sys, time
from playwright.sync_api import sync_playwright

B = os.environ.get("HYBRID_URL", "http://localhost:5174")
HARNESS = open(os.path.join(os.path.dirname(__file__), "txn_harness.js")).read()

def code_for(addr):
    for _ in range(40):
        for f in reversed(sorted(glob.glob('/tmp/mailsink/*'))):
            m = email.message_from_bytes(open(f, 'rb').read())
            if addr in (m['To'] or ''):
                return re.search(r'(\d{4,8}) is your', m['Subject']).group(1)
        time.sleep(0.5)

def sign_up(pg, kind, vat):
    n = random.randint(10000, 99999); addr = f"qa.{kind.lower()}{n}@ex.com"
    pg.goto(B + "/register"); pg.wait_for_timeout(1500)
    A = lambda a, i=0: pg.locator(f"input[autocomplete={a}]").nth(i)
    A("given-name").fill("QA"); A("family-name").fill(kind); A("email").fill(addr)
    A("tel").fill(f"05{random.randint(10000000, 99999999)}"); A("new-password", 0).fill("Owner@2026x"); A("new-password", 1).fill("Owner@2026x")
    nxt = lambda: (pg.get_by_role("button", name=re.compile("^(Next|Continue)")).last.click(), pg.wait_for_timeout(800))
    nxt()
    ins = pg.locator("main input:visible"); ins.nth(0).fill(f"QA {kind} {n}"); ins.nth(1).fill("اختبار")
    pg.get_by_text(re.compile("^Select")).nth(0).click(); pg.wait_for_timeout(300); pg.get_by_role("option", name=kind).click(); pg.wait_for_timeout(300)
    pg.get_by_text(re.compile("^Select")).nth(0).click(); pg.wait_for_timeout(300); pg.get_by_role("option").first.click(); pg.wait_for_timeout(300)
    nxt()
    if vat:
        pg.locator("main input:visible").nth(0).fill("1010" + str(random.randint(100000, 999999)))
        pg.locator("main input:visible").nth(1).fill("3" + str(random.randint(10**12, 10**13 - 1)) + "3")
        pg.locator("main form button, main button").filter(has_text=re.compile("Select|Pick|date|اختر", re.I)).last.click(); pg.wait_for_timeout(400)
        pg.get_by_role("button", name="Today").click(); pg.wait_for_timeout(300)
    else:
        pg.get_by_role("switch").first.click(); pg.wait_for_timeout(300)
    nxt()
    pg.locator("button:not([disabled])").filter(has_text=re.compile("Create|Submit|Register|Send|code", re.I)).last.click(); pg.wait_for_timeout(2500)
    k = code_for(addr)
    pg.keyboard.type(k); pg.wait_for_timeout(500)
    btn = pg.get_by_role("button", name=re.compile("Verify"))
    if btn.count() and btn.first.is_enabled(): btn.first.click()
    pg.wait_for_timeout(15000)
    return addr

out = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for tag, kind, vat, tax in [("F", "Laundry", False, {"enabled": False, "inclusive": True, "zatca": False, "rate": 15}),
                               ("G", "Barber", True, {"enabled": True, "inclusive": True, "zatca": True, "rate": 15})]:
        ctx = b.new_context(viewport={"width": 1280, "height": 860}); ctx.add_init_script("localStorage.setItem('app.language','en')")
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
        addr = sign_up(pg, kind, vat)
        if "/login" in pg.url or "/register" in pg.url:
            pg.screenshot(path=f"/tmp/txn_signup_{tag}.png"); out.append({"tag": tag, "client": addr, "setupError": f"sign-up did not land ({pg.url})", "results": []}); ctx.close(); continue
        pg.add_script_tag(content=HARNESS)
        start_tax = pg.evaluate("async () => { for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100)); return await window.__pos.taxService.get(); }")
        web05 = {"id": f"{tag}-00", "name": "Tax at first sign-in follows the registration (WEB-05)",
                 "pass": bool(start_tax["enabled"]) == vat and bool(start_tax["zatca"]) == vat,
                 "detail": f"registered={vat}: tax {'on' if start_tax['enabled'] else 'off'}, Phase 2 {'on' if start_tax['zatca'] else 'off'}"}
        res = pg.evaluate("cfg => window.runTxnScenarios(cfg)", {"tag": tag, "tax": tax, "hybrid": True, "seedItems": True, "restoreTax": False})
        res["results"].insert(0, web05)
        plan = pg.evaluate("async () => (await window.__pos.reconcile.planLedgerReconcile()).filter(i => i.kind !== 'missing').map(i => i.kind + ' ' + i.document)")
        res["results"].append({"id": f"{tag}-99", "name": "Ledger reconcile finds nothing to correct (server numbers, returns, cancels)", "pass": len(plan) == 0, "detail": ", ".join(plan)[:200]})
        res["client"] = f"{kind} (server, {addr})"; res["pageErrors"] = errs
        out.append(res); ctx.close()
    b.close()

json.dump(out, open("/tmp/txn_results_server.json", "w"), indent=1, ensure_ascii=False)
total = sum(len(r["results"]) for r in out); failed = [x for r in out for x in r["results"] if not x["pass"]]
for r in out:
    if r.get("setupError"): print(f"[{r['tag']}] SETUP: {r['setupError']}")
    print(f"[{r['tag']}] {r['client']}: {sum(1 for x in r['results'] if x['pass'])}/{len(r['results'])} pass")
for x in failed: print(f"  FAIL {x['id']} {x['name']}: {x['detail']}")
print(f"TOTAL {total - len(failed)}/{total} pass")
sys.exit(1 if failed else 0)
