"""
SUNMI offline QA (Dec 6), on the phone size (360 px) in hybrid mode:
  OFF-01  an offline credit sale: the customer list / profile / receivables owe what the statement shows, even when the
          stored running balance lost the increment (another device saved the customers module first).
  OFF-02  a stocked product sold offline stays in POS search with one less in stock (it went to 0 and vanished).
  OFF-03  the purchase receiving line gives the product picker the full width on a phone (it was ~40 px).
  OFF-04  with the offline banner showing, the View cart / Charge bar sits above the bottom navigation.
  PRINT-01 the printer's QR size is used on the receipt (thermal model and printed size).
Needs MyPosAPI on :5301 and `VITE_DATA_SOURCE=hybrid API_PROXY_TARGET=http://127.0.0.1:5301 npx vite --port 5174`.
"""
import random, sys
from playwright.sync_api import sync_playwright

B = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5174"
UA = 'Mozilla/5.0 (Linux; Android 11; V2s) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NazadPOSApp/1.0'
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  → {detail}"))
    if not ok: fails.append(name)

def login(pg):
    pg.goto(B + '/login'); pg.wait_for_timeout(1500)
    tab = pg.get_by_role('tab', name='Email')
    if tab.count(): tab.first.click(); pg.wait_for_timeout(300)
    pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(2500)
    otp = pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count() == 1: otp.first.fill('1234')
    else:
        for i, c in enumerate('1234'): otp.nth(i).fill(c)
    pg.wait_for_timeout(4500)

WAIT = "for (let i=0;i<80&&!window.__pos;i++) await new Promise(r=>setTimeout(r,100)); const P = window.__pos;"
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 360, 'height': 640}, user_agent=UA, is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx.add_init_script("localStorage.setItem('app.language','en')")
    pg = ctx.new_page(); login(pg)
    pg.goto(B + '/pos'); pg.wait_for_timeout(3000)
    n = random.randint(10000, 99999)

    # ---- OFF-02: a stocked product, sold once offline, is still for sale with 9 left.
    made = pg.evaluate(f"""async () => {{ {WAIT}
      const me = await P.userService.current(); const branchId = me.defaultBranchId || (me.branchIds||[])[0] || null;
      const item = await P.catalogService.create({{ kind:'product', nameEn:'Stock QA {n}', nameAr:'مخزون {n}', categoryId:null, description:'', priceH:500, costH:200,
        showOnPos:true, status:'active', sku:'SQA{n}', barcode:'', vendorId:null, unit:'piece', trackInventory:true, stockQuantity:10, minStockLevel:1 }});
      return {{ id: item.id, branchId }}; }}""")
    pg.wait_for_timeout(1500)
    pg.goto(B + '/pos'); pg.wait_for_timeout(3000)   # the grid has the new product before the connection goes
    ctx.set_offline(True); pg.wait_for_timeout(500)
    after = pg.evaluate(f"""async (m) => {{ {WAIT}
      await P.catalogService.adjustStock(m.id, -1, m.branchId);
      const items = await P.catalogService.posItems();
      const hit = items.find(i => i.nameEn === 'Stock QA {n}');
      return hit ? hit.stockQuantity : null; }}""", made)
    check("OFF-02 product still in offline search after one sale, 9 left", after == 9, after)

    # ---- OFF-04: offline banner + cart bar above the bottom navigation.
    pg.get_by_role('button', name=f'Stock QA {n}').first.click(); pg.wait_for_timeout(700)
    add = pg.locator('[role=dialog] button', has_text='Add')
    if add.count(): add.last.click(); pg.wait_for_timeout(400)
    banner = pg.get_by_test_id('offline-bar').count() > 0
    bar = pg.get_by_test_id('phone-cart-bar').bounding_box(); nav = pg.locator('nav').last.bounding_box()
    check("OFF-04 cart bar above the bottom navigation with the offline banner", banner and bar and nav and bar['y'] + bar['height'] <= nav['y'] + 1, (banner, bar, nav))
    pg.get_by_test_id('phone-charge').click(); pg.wait_for_timeout(900)
    pg.get_by_role('button', name='Exact').click(); pg.wait_for_timeout(300)
    pg.locator('[role=dialog] button').filter(has_text='Complete').last.click(); pg.wait_for_timeout(900)
    po = pg.get_by_role('button', name='Place order')
    box = po.first.bounding_box() if po.count() else None
    check("OFF-04 Place order visible on the confirmation sheet", box is not None and box['y'] + box['height'] <= 640, box)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    ctx.set_offline(False); pg.wait_for_timeout(1000)

    # ---- OFF-01: statement and balance agree after the running copy lost a credit sale.
    res = pg.evaluate(f"""async () => {{ {WAIT}
      const c = await P.customerService.create({{ nameAr:'أمينة {n}', nameEn:'QA Amina {n}', phone:'05{n}111', email:'', vatNumber:'', creditLimitH:50000, openingBalanceH:0 }});
      const me = await P.userService.current(); const branchId = me.defaultBranchId || (me.branchIds||[])[0] || null;
      const st = await P.restaurantSessionService.status(branchId);
      if (!st.open) await P.restaurantSessionService.open({{ branchId, openingBalanceH: 0, idempotencyKey: crypto.randomUUID() }}, {{ id:'qa', name:'QA', permissions: P.ALL_PERMISSIONS }});
      const item = (await P.catalogService.posItems()).find(i => i.kind === 'service');
      const line = {{ itemId: item.id, nameAr: item.nameAr, nameEn: item.nameEn, unitPriceH: 500, quantity: 1, discountH: 0, kind: item.kind }};
      await P.salesService.commit({{ branchId, lines:[line], payments:[{{ method:'credit', amountH:500 }}], customerId:c.id, discountH:0, tenderedH:null, cashierName:'QA', orderType:'takeaway', kitchenRoute:'none', idempotencyKey: crypto.randomUUID() }});
      await new Promise(r => setTimeout(r, 1500));
      return c.id; }}""")
    # The running copy loses the increment — on the server too, as when the SUNMI's customers save lost a 409 race
    # and reloaded the other device's copy.
    pg.evaluate("""async (id) => { const { api } = await import('/src/services/apiClient.ts');
      const [row] = await api.get('/api/store/slices', { query: { names: 'salesExtras' } });
      const data = { ...row.data, customers: row.data.customers.map(c => c.id === id ? { ...c, balanceH: 0, openingBalanceH: undefined } : c) };
      await api.put('/api/store/slices/salesExtras', { baseRevision: row.revision, data }); }""", res)
    pg.reload(); pg.wait_for_timeout(4000)
    got = pg.evaluate(f"""async (id) => {{ {WAIT}
      const one = await P.customerService.get(id); const list = (await P.customerService.list()).find(c => c.id === id);
      const st = await P.customerService.statement(id); const owed = st.length ? st[st.length - 1].balanceH : 0;
      return {{ get: one.balanceH, list: list && list.balanceH, statement: owed }}; }}""", res)
    check("OFF-01 profile, list and statement all owe SAR 5.00", got['get'] == 500 and got['list'] == 500 and got['statement'] == 500, got)

    # ---- OFF-03: the receiving line's product picker is usable on a phone.
    pg.goto(B + '/inventory/restock'); pg.wait_for_timeout(3000)
    line = pg.get_by_test_id('restock-line').first
    picker = line.locator('div').first.bounding_box() if line.count() else None
    check("OFF-03 product picker at least 250 px wide at 360 px", picker is not None and picker['width'] >= 250, picker)

    # ---- PRINT-01: the printer's QR size reaches the receipt.
    q = pg.evaluate("""async () => { const m = await import('/src/lib/escpos.ts');
      return { auto58: m.qrSize(58), set: m.qrSize(58, 300), tooBig: m.qrSize(58, 999), tooSmall: m.qrSize(58, 10) }; }""")
    check("PRINT-01 QR size: default 256 on 58 mm, chosen size kept, clamped to paper", q == {'auto58': 256, 'set': 300, 'tooBig': 368, 'tooSmall': 120}, q)
    b.close()
print("PASS r20_sunmi_offline" if not fails else f"FAIL r20_sunmi_offline: {fails}")
sys.exit(1 if fails else 0)
