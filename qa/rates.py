import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    # make the item through the form, with three rates
    pg.goto(B+'#/products'); pg.wait_for_selector('#new'); pg.click('#new'); pg.wait_for_selector('form.formpage, #modalRoot form')
    f=pg.locator('form.formpage, #modalRoot form').first
    f.locator('[name=description]').fill('Rate Visit'); f.locator('[name=price]').fill('150')
    for lab,cur,pr in [('Standard','USD','150'),('After hours','USD','225'),('Standard','GBP','120')]:
        f.locator('[data-addrate]').click(); r=f.locator('.rt').last; r.locator('.rtl').fill(lab); r.locator('select').select_option(cur); r.locator('.rtp').fill(pr)
    f.locator('button.primary').first.click(); pg.wait_for_timeout(700)
    txt=pg.inner_text('#main'); print([l for l in txt.splitlines() if 'rates' in l][:1]); assert '3 rates' in txt
    cid=pg.evaluate("fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Rate Client',country:'US'})}).then(r=>r.json()).then(j=>j.id)")
    pg.goto(B+f'#/invoice/new?contact={cid}'); pg.wait_for_selector('input.d'); pg.wait_for_timeout(500)
    opts=pg.evaluate("[...document.querySelectorAll('#itemList option')].map(o=>o.value+' | '+o.label).filter(t=>t.startsWith('Rate Visit'))"); print(opts)
    assert len(opts)==3 and any('After hours' in o for o in opts) and not any('120' in o for o in opts), 'USD invoice offers the two USD rates, not the GBP one'
    d=pg.locator('input.d').first; d.fill('Rate Visit — After hours'); d.dispatch_event('change'); pg.wait_for_timeout(300)
    row=pg.locator('tbody tr').first
    print(d.input_value(), row.locator('input.p').input_value(), repr(row.locator('textarea.n').input_value()))
    assert d.input_value()=='Rate Visit' and float(row.locator('input.p').input_value())==225 and row.locator('textarea.n').input_value()=='After hours'
    # switch to GBP: only one GBP rate, so the plain name fills it
    pg.click('details.invmore summary'); pg.select_option('#f_cur','GBP'); pg.wait_for_timeout(200)
    opts=pg.evaluate("[...document.querySelectorAll('#itemList option')].map(o=>o.value+' | '+o.label).filter(t=>t.startsWith('Rate Visit'))"); print(opts); assert len(opts)==1 and '120' in opts[0]
    pg.click('#addrow'); pg.wait_for_timeout(200); d2=pg.locator('input.d').last; d2.fill('Rate Visit'); d2.dispatch_event('change'); pg.wait_for_timeout(300)
    r2=pg.locator('tbody tr').filter(has=pg.locator('input.d')).last; print(r2.locator('input.p').input_value()); assert float(r2.locator('input.p').input_value())==120
    pg.screenshot(path='/tmp/rates_inv.png')
    print('ERRS',errs); assert not errs
