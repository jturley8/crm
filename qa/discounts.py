import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    cid=pg.evaluate("fetch('/api/contacts').then(r=>r.json()).then(j=>j[0].id)")
    iid=pg.evaluate("cid=>fetch('/api/invoices',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({contact_id:cid,tax_rate:10,tax_label:'Tax',items:[{description:'A',qty:2,unit_price:10000},{description:'B',qty:1,unit_price:5000}]})}).then(r=>r.json()).then(j=>j.id)", cid)
    pg.goto(B+f'#/invoice/{iid}'); pg.wait_for_selector('#rows [data-reveal=ld]')
    r=pg.locator('#rows tr')
    r.nth(0).locator('[data-reveal=ld]').click(); r.nth(0).locator('.ld').fill('25%'); r.nth(1).locator('.tx').uncheck(); pg.fill('#f_disc','10')
    t=pg.inner_text('#totals'); print(t.replace('\n',' | '))
    assert '$150.00' in r.nth(0).locator('.a').inner_text()
    assert 'Subtotal | $200.00' in t.replace('\n',' | ') and '−$10.00' in t and '$204.25' in t, t   # 200 − 10 = 190; tax on 150 − 7.50 = 142.50 → 14.25
    pg.click('#save'); pg.wait_for_timeout(1200)
    inv=pg.evaluate(f"fetch('/api/invoices/{iid}').then(r=>r.json())")
    print(inv['total'], inv['discount'], [ (i['disc_pct'], i['notax']) for i in inv['items']])
    assert inv['total']==20425 and inv['discount']==1000 and inv['items'][0]['disc_pct']==25 and inv['items'][1]['notax']==1
    print('ERRS', errs); assert not errs
