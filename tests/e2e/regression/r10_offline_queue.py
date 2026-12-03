"""OFFLINE-QUEUE: the phone app (Nazad POS user agent) sells with no connection, is restarted while the server is
unreachable, then the server comes back: both orders must reach the server once each, in order.
Needs MyPosAPI on :5301 (local PostgreSQL, client database CLIENT_POS1, user khalid@najd.sa) and
`VITE_DATA_SOURCE=hybrid API_PROXY_TARGET=http://127.0.0.1:5301 npx vite --port 5174`."""

from playwright.sync_api import sync_playwright
import json, subprocess
UA='Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NazadPOSApp/1.0'
B='http://localhost:5174'
def db(sql): return subprocess.run(['sudo','-u','postgres','psql','-At','-d','CLIENT_POS1','-c',sql],capture_output=True,text=True).stdout.strip()
def login(pg):
    pg.goto(B+'/login'); pg.wait_for_timeout(1500)
    tab=pg.get_by_role('tab', name='Email')
    if tab.count(): tab.first.click(); pg.wait_for_timeout(300)
    pg.locator("input[autocomplete=username]").fill("khalid@najd.sa"); pg.locator("input[autocomplete=current-password]").fill("Nazad@1234")
    pg.get_by_role("button", name="Sign in").last.click(); pg.wait_for_timeout(2500)
    otp=pg.locator("input[autocomplete=one-time-code], input[inputmode=numeric]")
    if otp.count()==1: otp.first.fill('1234')
    else:
        for i,c in enumerate('1234'): otp.nth(i).fill(c)
    pg.wait_for_timeout(4500)
def sell(pg, tag, nav=True):
    if nav: pg.goto(B+'/pos'); pg.wait_for_timeout(3500)
    pg.get_by_role('button', name='Wash & Iron Shirt').first.click(); pg.wait_for_timeout(700)
    add=pg.locator('[role=dialog] button', has_text='Add')
    if add.count(): add.last.click(); pg.wait_for_timeout(400)
    pg.screenshot(path=f'/tmp/app_{tag}_1cart.png')
    cart=pg.get_by_role('button', name='Charge')
    if cart.count()==0:  # phone: open the cart first
        pg.locator('button', has_text='View cart').first.click(); pg.wait_for_timeout(600)
    pg.get_by_role('button', name='Charge').first.click(); pg.wait_for_timeout(900)
    pg.get_by_role('button', name='Exact').click(); pg.wait_for_timeout(300)
    pg.locator('[role=dialog] button').filter(has_text='Complete').last.click(); pg.wait_for_timeout(700)
    po=pg.get_by_role('button', name='Place order')
    if po.count(): po.click()
    pg.wait_for_timeout(3500); pg.screenshot(path=f'/tmp/app_{tag}_2done.png')
    return pg.locator('body').inner_text()


def count(): return int(db("select count(*) from sales.sale"))
with sync_playwright() as p:
    b=p.chromium.launch()
    app=b.new_context(viewport={'width':390,'height':844}, user_agent=UA, is_mobile=True, has_touch=True); app.add_init_script("localStorage.setItem('app.language','en')")
    app.add_init_script("localStorage.setItem('app.language','en')")
    a=app.new_page(); errs=[]; a.on('pageerror', lambda e: errs.append(str(e)[:200])); a.on('console', lambda m: errs.append('C '+m.text[:200]) if m.type in ('error','warning') else None)
    login(a)
    # make sure the product exists (an owner adds it on POS main)
    if db("select count(*) from core.catalog_item where name_en='Wash & Iron Shirt'") == '0':
        a.evaluate("""async () => window.__pos.catalogService.create({ kind:'service', nameAr:'غسيل وكي قميص', nameEn:'Wash & Iron Shirt', categoryId:null, description:'', priceH:1200, costH:0, showOnPos:true, status:'active', durationMinutes:null })""")
        a.wait_for_timeout(2000)
    a.goto(B+'/pos'); a.wait_for_timeout(3500)
    c0=count()
    # 1) network gone: two sales
    app.set_offline(True); a.wait_for_timeout(600)
    for k in range(2):
        sell(a, f'off{k}', nav=False)
        print(f'offline sale {k+1}: done screen pending =', a.get_by_test_id('done-pending').count()>0, '| bar:', a.get_by_test_id('offline-bar').inner_text()[:90] if a.get_by_test_id('offline-bar').count() else None)
        a.keyboard.press('Escape'); a.wait_for_timeout(500)
        nx=a.get_by_role('button', name='New order')
        if nx.count(): nx.first.click(); a.wait_for_timeout(400)
    print('outbox keys:', a.evaluate("() => { const k = Object.keys(localStorage).find(k => k.startsWith('poscomplete.mockdb')); const d = JSON.parse(localStorage.getItem(k)); return (d.slices.outbox?.items||[]).map(i => i.key.slice(0,8) + ' ' + i.status + ' ' + i.sale.totalH) }"))
    print('server count while offline:', count(), '(was', c0, ')')
    # 2) restart with the server unreachable (the app's gateway serves the page; /api fails)
    a.route(lambda u: '/api/' in u and '/src/' not in u and 'node_modules' not in u, lambda r: r.abort())
    app.set_offline(False)
    a.reload(); a.wait_for_timeout(4000)
    print('outbox after restart:', a.evaluate("() => { const k = Object.keys(localStorage).find(k => k.startsWith('poscomplete.mockdb')); const d = JSON.parse(localStorage.getItem(k)); return (d.slices.outbox?.items||[]).map(i => i.key.slice(0,8) + ' ' + i.status) }"))
    print('after restart with no server: url', a.url, '| still signed in:', '/login' not in a.url, '| bar:', a.get_by_test_id('offline-bar').inner_text()[:80] if a.get_by_test_id('offline-bar').count() else None)
    # 3) server back
    a.unroute_all(); a.evaluate("window.dispatchEvent(new Event('online'))"); a.wait_for_timeout(8000)
    print('outbox after back:', a.evaluate("() => { const k = Object.keys(localStorage).find(k => k.startsWith('poscomplete.mockdb')); const d = JSON.parse(localStorage.getItem(k)); return (d.slices.outbox?.items||[]).map(i => i.key.slice(0,8) + ' ' + i.status + ' ' + (i.error||'')) }"))
    ok = count() == c0 + 2 and a.get_by_test_id('offline-bar').count() == 0
    print('after the server is back: server count', count(), '(expected', c0+2, ')')
    print('PASS r10_offline_queue' if ok else 'FAIL r10_offline_queue')
    print(db("select invoice_no, order_no, total_h, sold_at_utc from sales.sale order by sold_at_utc desc limit 2"))
    b.close()
