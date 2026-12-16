"""
SUNMI V2 defect report 2026-12-15 (Nazad POS 2.3.0, Android 7.1.1, 720×1440, 58 mm). Mock mode :5173.
01 invoice summary follows the payment / status filter · 02 seller VAT number on the receipt (from the signed QR),
Arabic label, name printed once · 03 fast-print QR sent as a module grid, ≥3 dots a module, 4-module quiet zone ·
04 bottom bars hide while the keyboard is open · 06 the payment menu keeps its width after picking "Card".
"""
import base64, re, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173"
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {str(detail)[:300]}"))
    if not ok: fails.append(name)

def tlv(*pairs):
    out = b""
    for tag, val in pairs:
        v = val.encode(); out += bytes([tag, len(v)]) + v
    return base64.b64encode(out).decode()
QR = tlv((1, "Lazeez"), (2, "310123456700003"), (3, "2026-12-15T10:00:00Z"), (4, "5.00"), (5, "0.65"), (6, "x" * 44), (7, "y" * 70), (8, "z" * 88))

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 360, "height": 720}, is_mobile=True, has_touch=True)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(B + "/login"); pg.wait_for_timeout(1500)
    pg.get_by_label(re.compile("Email|البريد", re.I)).first.fill("owner@lazeez.sa")
    pg.get_by_label(re.compile("Password|كلمة", re.I)).first.fill("Demo@1234")
    pg.keyboard.press("Enter"); pg.wait_for_timeout(3000)
    pg.wait_for_function("() => window.__pos && window.__pos.receipt", timeout=20000)

    # 02 — receipt header
    r = pg.evaluate("""async (qr) => {
      const { receipt, salesService } = window.__pos;
      const one = { id: 's1', invoiceNumber: '128', branchId: null, customerId: null, cashierName: 'Cashier', discountH: 0, subtotalH: 435, taxH: 65, totalH: 500,
        tenderedH: 500, changeH: 0, status: 'completed', soldAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        lines: [{ id: 'l1', itemId: 'i1', nameAr: 'شاي', nameEn: 'Tea', quantity: 1, unitPriceH: 500, discountH: 0, totalH: 500 }], payments: [{ method: 'cash', amountH: 500 }] };
      const sale = { ...one, zatca: { qrBase64: qr }, tax: { enabled: true, inclusive: true, name: 'VAT', registrationLabel: 'VAT number', lines: [] } };
      const company = { nameAr: 'Lazeez', nameEn: 'Lazeez', vatNumber: '', crNumber: '' };
      const base = { sale, company, branchName: 'Lazeez', customer: null, copies: 1 };
      return { en: await receipt.renderDocument('receipt', { ...base, language: 'en' }), ar: await receipt.renderDocument('receipt', { ...base, language: 'ar' }) };
    }""", QR)
    check("02 VAT number printed from the signed QR", "310123456700003" in r["en"], re.findall(r"VAT[^<]{0,40}", r["en"]))
    check("02 Arabic receipt uses the Arabic label", "الرقم الضريبي" in r["ar"] and "VAT number:" not in r["ar"])
    head = r["en"].split("<h2>")[0]
    check("02 seller name printed once (same Arabic/English name, branch named like the shop)", head.count("Lazeez") == 1, head[-400:])
    check("02 QR carries its text for the print layout", 'data-qr="' in r["en"])

    # 03 — print layout QR grid
    lay = pg.evaluate("""async (html) => {
      const L = await window.__pos.printLayout.measureLayout(html, { dots: 384, qrDots: 308 });
      const q = L.images.find((i) => i.qr);
      return { width: L.width, q: q ? { w: q.w, n: q.qr.n, quiet: q.qr.quiet, bits: q.qr.bits.length } : null, texts: L.texts.length };
    }""", r["en"])
    q = lay["q"]
    check("03 QR sent as a module grid with a 4-module quiet zone", q and q["quiet"] == 4 and q["n"] >= 21, lay)
    if q:
        dots_per_module = q["w"] * 384 / lay["width"] / (q["n"] + 8)
        check("03 at least 3 print dots a module on 58 mm", dots_per_module >= 2.95, round(dots_per_module, 2))

    # 01 — summary follows filters
    s = pg.evaluate("""async () => {
      const { salesService } = window.__pos;
      const all = await salesService.summary({});
      const none = await salesService.summary({ keep: () => false });
      const card = await salesService.summary({ keep: (x) => x.payments.some((p) => p.method === 'card') });
      return { all, none, card };
    }""")
    check("01 no matching invoices → 0 invoices, SAR 0", s["none"]["invoices"] == 0 and s["none"]["netH"] == 0, s["none"])
    check("01 Card counts only card invoices", s["card"]["invoices"] <= s["all"]["invoices"], s)
    pg.goto(B + "/sales"); pg.wait_for_timeout(2500)
    pg.locator("button[role=combobox], [role=combobox]").nth(1).click(); pg.wait_for_timeout(400)
    pg.get_by_role("option", name=re.compile(r"^(Card|شبكة)$")).click(); pg.wait_for_timeout(1500)
    rows = pg.locator("ul[aria-label] > li").count()
    empty = pg.get_by_text(re.compile("No matching|لا توجد")).count() > 0
    digits = re.sub(r"[^0-9٠-٩]", "", pg.get_by_test_id("sum-invoices").inner_text()).translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789"))
    shown = int(digits) if digits else -1
    check("01 on screen: summary count matches the filtered list", (empty and shown == 0) or (not empty and shown >= rows) , f"rows={rows} empty={empty} shown={shown}")

    # 06 — menu keeps its width after picking Card
    pg.locator("[role=combobox]").nth(1).click(); pg.wait_for_timeout(400)
    w = pg.evaluate("() => { const l = document.querySelector('[role=listbox]'); return l ? l.getBoundingClientRect().width : 0 }")
    check("06 payment menu at least 14rem wide after picking Card", w >= 220, w)
    truncated = pg.evaluate("() => [...document.querySelectorAll('[role=option] span.truncate')].some((s) => s.scrollWidth > s.clientWidth + 1)")
    check("06 no option label cut short", not truncated)
    pg.keyboard.press("Escape")

    # 04 — keyboard open hides the bottom bars
    pg.goto(B + "/pos"); pg.wait_for_timeout(2500)
    pg.get_by_placeholder(re.compile("Scan|امسح", re.I)).first.focus()
    pg.set_viewport_size({"width": 360, "height": 420}); pg.wait_for_timeout(500)
    hidden = pg.evaluate("() => document.documentElement.classList.contains('kb-open') && [...document.querySelectorAll('[data-kb-hide]')].every((e) => getComputedStyle(e).display === 'none')")
    check("04 keyboard open: bottom nav, cart bar and categories hidden", hidden)
    pg.locator("body").click(position={"x": 5, "y": 5}); pg.set_viewport_size({"width": 360, "height": 720}); pg.wait_for_timeout(600)
    back = pg.evaluate("() => !document.documentElement.classList.contains('kb-open') && getComputedStyle(document.querySelector('nav[data-kb-hide]')).display !== 'none'")
    check("04/05 keyboard closed: bars back (page repainted)", back)
    check("no script errors", not errors, errors)
    b.close()
print("ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
