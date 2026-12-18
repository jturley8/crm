import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    pg.goto(B+'#/invoices'); pg.click('a.btn:has-text("Month-end billing")'); pg.wait_for_selector('#meThrough')
    pg.fill('#meThrough','2099-12-31'); pg.dispatch_event('#meThrough','change'); pg.wait_for_timeout(900)
    n=pg.locator('.mePick').count(); print('clients', n); assert n>=1
    pg.uncheck('#meAll'); assert pg.is_disabled('#meGo'); pg.locator('.mePick').first.check()
    assert pg.inner_text('#meGo')=='Create 1 draft invoice', pg.inner_text('#meGo')
    pg.click('#meGo'); pg.wait_for_url('**#/invoice/*', timeout=8000); pg.wait_for_timeout(800)
    print('made', pg.url, pg.locator('table.items tbody tr').count(), 'lines')
    pg.goto(B+'#/month-end?through=2099-12-31'); pg.wait_for_timeout(900)
    assert pg.locator('.mePick').count()==n-1
    print('ERRS', errs); assert not errs
