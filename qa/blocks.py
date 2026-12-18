import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
J="([u,b])=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json())"
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    c=pg.evaluate(J,['/contacts',{'name':'QA Block','company':'QA Blockworks','currency':'USD','country':'US','rate':12000}])['id']
    pr=pg.evaluate(J,['/projects',{'contact_id':c,'name':'Retainer','rate':12000}])['id']
    for h in [3,4.5,2]: pg.evaluate(J,['/time_entries',{'project_id':pr,'hours':h,'description':'Helpdesk'}])
    pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('#addBlock'); pg.click('#addBlock'); pg.wait_for_selector('.modal [name=hours]')
    pg.fill('.modal [name=hours]','10'); pg.click('.modal button.primary'); pg.wait_for_url('**#/invoice/*'); pg.wait_for_timeout(600)
    pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('.pmprog:has-text("Prepaid hours")')
    t=pg.inner_text('.pmprog:has-text("Prepaid hours")'); print(t.replace('\n',' | ')); assert '9.5 of 10 h used' in t and 'Running low' in t
    pg.goto(B+f'#/project/{pr}'); pg.wait_for_timeout(900); assert pg.locator('a:has-text("prepaid")').count()==3
    assert pg.locator('#bill').count()==0, 'nothing left to bill'
    pg.goto(B+'#/'); pg.wait_for_timeout(900); assert pg.locator('.attnlist li:has-text("prepaid hours")').count()==1
    pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('[data-delblock]'); pg.click('[data-delblock]'); pg.click('#modalRoot button.primary, #modalRoot button.danger'); pg.wait_for_timeout(900)
    assert pg.locator('.pmprog:has-text("Prepaid hours")').count()==0
    print('ERRS', errs); assert not errs
