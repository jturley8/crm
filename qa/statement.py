import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    cid=pg.evaluate("fetch('/api/invoices').then(r=>r.json()).then(j=>j.find(i=>i.status!=='draft').contact_id)")
    pg.goto(B+f'#/contact/{cid}'); pg.click('.recmore > summary'); pg.click('.recmore a:has-text("Statement")'); pg.wait_for_selector('#stFrom')
    pg.click('.seg[aria-label=Period] button:has-text("This year")'); pg.wait_for_timeout(800)
    assert 'from=' in pg.url and pg.locator('.seg[aria-label=Period] button.on').inner_text()=='This year'
    r=pg.request.get(B.rstrip('/')+pg.locator('a:has-text("Download PDF")').get_attribute('href'))
    assert r.status==200 and r.body()[:4]==b'%PDF', r.status
    pg.check('#stMonthly'); pg.fill('#stTo2','ap@example.com'); pg.click('#stSave'); pg.wait_for_timeout(600)
    pg.reload(); pg.wait_for_selector('#stMonthly'); assert pg.is_checked('#stMonthly') and pg.input_value('#stTo2')=='ap@example.com'
    print('ERRS', errs); assert not errs
