"""TXN (Dec 3): ~110 money and tax scenarios across 5 clients with different tax set-ups (mock demo tenants on :5173;
optionally two fresh server clients through hybrid on :5174). Every scenario pass/fail with evidence; a JSON and a
summary are written to /tmp/txn_results.json. Exit code 1 on any failure."""
import json, os, sys
from playwright.sync_api import sync_playwright

B = os.environ.get("POS_URL", "http://localhost:5173")
HARNESS = open(os.path.join(os.path.dirname(__file__), "txn_harness.js")).read()
CLIENTS_ALL = [
    # tag, demo sign-in, tax set-up
    ("A", "owner@alnoor.sa", {"enabled": True, "inclusive": True, "zatca": True, "rate": 15}),
    ("B", "admin@najdmarket.sa", {"enabled": True, "inclusive": False, "zatca": True, "rate": 15}),
    ("C", "owner@lazeez.sa", {"enabled": True, "inclusive": False, "zatca": False, "rate": None}),
    ("D", "manager@alnoor.sa", {"enabled": False, "inclusive": True, "zatca": False, "rate": 15}),
    ("E", "cashier@najdmarket.sa", {"enabled": True, "inclusive": True, "zatca": False, "rate": 15}),
]
import os as _o
CLIENTS = [c for c in CLIENTS_ALL if c[0] in _o.environ.get("ONLY", "ABCDE")]

out = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for tag, email, tax in CLIENTS:
        ctx = b.new_context(viewport={"width": 1280, "height": 860})
        ctx.add_init_script("localStorage.setItem('app.language','en')")
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
        pg.goto(B + "/login"); pg.wait_for_timeout(1200)
        pg.locator("input[autocomplete=username]").fill(email); pg.locator("input[autocomplete=current-password]").fill("Demo@1234")
        pg.locator("form button[type=submit]").last.click(); pg.wait_for_timeout(2800)
        if "/login" in pg.url:
            pg.screenshot(path=f"/tmp/txn_login_{tag}.png"); out.append({"tag": tag, "client": email, "setupError": "could not sign in", "results": []}); ctx.close(); continue
        pg.add_script_tag(content=HARNESS)
        res = pg.evaluate("cfg => window.runTxnScenarios(cfg)", {"tag": tag, "tax": tax})
        res["client"] = email; res["pageErrors"] = errs
        out.append(res)
        ctx.close()
    b.close()

json.dump(out, open("/tmp/txn_results.json", "w"), indent=1, ensure_ascii=False)
total = sum(len(r["results"]) for r in out); failed = [x for r in out for x in r["results"] if not x["pass"]]
for r in out:
    if r.get("setupError"): print(f"[{r['tag']}] SETUP: {r['setupError']}")
    p_ = sum(1 for x in r["results"] if x["pass"])
    print(f"[{r['tag']}] {r['client']}: tax {'on' if r.get('enabled') else 'off'} {r.get('rate')}% {'incl' if r.get('inclusive') else 'excl'} zatca {r.get('zatca')} — {p_}/{len(r['results'])} pass")
for x in failed: print(f"  FAIL {x['id']} {x['name']}: {x['detail']}")
print(f"TOTAL {total - len(failed)}/{total} pass")
sys.exit(1 if failed else 0)
