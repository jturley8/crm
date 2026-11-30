from playwright.sync_api import sync_playwright
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1280,'height':800}); pg=ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m:m.type=='error' and errs.append(m.text))
    pg.goto(B); pg.wait_for_selector('#shell:not(.hidden), #login:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count():
        pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)')
    pg.wait_for_timeout(600); pg.keyboard.press('Escape')
    def go(h): pg.goto(B+'#/'+h); pg.wait_for_timeout(800)
    # week grid edit
    pg.evaluate("localStorage.setItem('view:time','week')"); go('time')
    inp=pg.locator('input.wkin[data-p]:not([readonly])').nth(7)   # an editable cell (some days hold several entries and are locked)
    pid=inp.get_attribute('data-p'); d=inp.get_attribute('data-d'); print('cell',pid,d)
    inp.fill('2.5'); inp.press('Tab'); pg.wait_for_timeout(700)
    print('total',pg.locator('[data-gt]').inner_text())
    pg.reload(); pg.wait_for_timeout(1200); print('after reload',pg.locator(f'input.wkin[data-p="{pid}"][data-d="{d}"]').input_value(), pg.locator('[data-gt]').inner_text())
    pg.locator(f'input.wkin[data-p="{pid}"][data-d="{d}"]').fill(''); pg.keyboard.press('Tab'); pg.wait_for_timeout(700)
    pg.reload(); pg.wait_for_timeout(1200); print('cleared',repr(pg.locator(f'input.wkin[data-p="{pid}"][data-d="{d}"]').input_value()), pg.locator('[data-gt]').inner_text())
    pg.click('[data-wk="7"]'); print('next wk', pg.locator('.wknav b').inner_text())
    # sort invoices list
    pg.evaluate("localStorage.setItem('view:invoices','list')"); go('invoices')
    th=pg.locator('th:has-text("Total")'); th.click(); 
    vals=lambda: [t.inner_text() for t in pg.locator('#main tbody tr td:nth-child(7)').all()]
    print('asc',vals(), th.get_attribute('aria-sort')); th.click(); print('desc',vals()); th.click(); print('none',vals())
    pg.locator('th:has-text("Due")').click(); print('due asc',[t.inner_text() for t in pg.locator('#main tbody tr td:nth-child(5)').all()])
    # column chooser
    pg.click('.colpick:not(.denspick):not(.svmenu) summary'); pg.uncheck('.colpick:not(.denspick):not(.svmenu) input[data-c="2"]'); print('hidden col display',pg.locator('#main thead th').nth(3).evaluate("e=>e.style.display"))
    go('invoices'); print('persist',pg.locator('#main thead th').nth(3).evaluate("e=>e.style.display"), pg.locator('#main thead th').nth(3).inner_text())
    pg.screenshot(path='v_cols.png')
    # calendar
    pg.evaluate("localStorage.setItem('view:tasks','calendar')"); go('tasks'); print('cal chips',pg.locator('.cal .cchip').count(), pg.locator('.cal .d').count())
    pg.click('[data-cal="1"]'); print(pg.locator('.wknav b').inner_text())
    # categories click-through
    pg.evaluate("localStorage.setItem('view:expenses','categories')"); go('expenses'); n=pg.locator('tr[data-cat]').count(); print('cats',n)
    if n: pg.locator('tr[data-cat]').first.click(); pg.wait_for_timeout(800); print(pg.url, pg.locator('#main table tbody tr').count(), pg.locator('.seg[aria-label="View"] .on').inner_text())
    # keyboard on cards
    pg.evaluate("localStorage.setItem('view:contacts:people','cards')"); go('contacts?tab=people'); c=pg.locator('.vcard[data-href]').first; c.focus(); pg.keyboard.press('Enter'); pg.wait_for_timeout(500); print('enter->',pg.url)
    # mobile defaults
    m=b.new_context(viewport={'width':390,'height':800}); mp=m.new_page(); mp.goto(B); mp.wait_for_selector('#shell:not(.hidden), #login:not(.hidden)')
    if mp.locator('#login:not(.hidden)').count():
        mp.fill('#email','admin'); mp.fill('#pw','testpassword123'); mp.click('#loginBtn'); mp.wait_for_selector('#shell:not(.hidden)')
    mp.wait_for_timeout(600); mp.keyboard.press('Escape')
    for h in ['contacts?tab=people','projects','invoices','quotes','products','time','expenses']:
        mp.goto(B+'#/'+h); mp.wait_for_timeout(800); print('mobile',h,mp.locator('#main .vcard').count(), mp.locator('.seg[aria-label="View"] .on').inner_text() if mp.locator('.seg[aria-label="View"] .on').count() else '-', mp.evaluate("document.documentElement.scrollWidth<=innerWidth"))
    mp.goto(B+'#/invoices'); mp.wait_for_timeout(700); mp.screenshot(path='v_mobile_inv.png')
    print('ERRS',errs); b.close()
