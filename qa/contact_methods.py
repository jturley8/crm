import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
J="([u,b])=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json())"
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    c=pg.evaluate(J,['/contacts',{'name':'Methods Person','email':'one@m.test','phone':'310 555 0101','country':'US'}])['id']
    pg.goto(B+f'#/contact/{c}'); pg.click('#edit'); pg.wait_for_selector('.mgroup[data-kind=phone] .mrow')
    g=pg.locator('.mgroup[data-kind=phone]')
    g.locator('[data-addm]').click(); g.locator('.mrow').nth(1).locator('.mv').fill('310 555 0199'); g.locator('.mrow').nth(1).locator('.ml').select_option('Work')
    g.locator('.mrow').nth(1).locator('.mprim input').check()            # the new one becomes the main number
    assert not g.locator('.mrow').nth(0).locator('.mprim input').is_checked()
    e=pg.locator('.mgroup[data-kind=email]'); e.locator('[data-addm]').click(); e.locator('.mrow').nth(1).locator('.mv').fill('two@m.test'); e.locator('.mrow').nth(1).locator('.ml').select_option('Personal')
    # a new label, typed in the dropdown
    e.locator('.mrow').nth(0).locator('.ml').select_option('__add__'); pg.fill('.addnew input','Billing contact'); pg.click('.addnew button.primary'); pg.wait_for_timeout(500)
    # edit the phone labels list inline
    g.locator('[data-editlbl]').click(); pg.fill('.lbledit textarea','Mobile\nWork\nMain\nOffice\nOther'); pg.click('[data-lsave]'); pg.wait_for_timeout(500)
    assert 'Office' in g.locator('.mrow').nth(0).locator('.ml').inner_text()
    a=pg.locator('.mgroup[data-kind=address]'); a.locator('[data-addm]').click(); r=a.locator('.mrow').first
    r.locator('[data-part=street]').fill('22 Ocean Ave'); r.locator('[data-part=city]').fill('Venice'); r.locator('[data-part=region]').fill('CA'); r.locator('[data-part=postcode]').fill('90291')
    pg.locator('form.formpage .btn.primary').first.click(); pg.wait_for_timeout(1200)
    d=pg.evaluate(f"fetch('/api/contacts/{c}').then(r=>r.json())")
    print(d['phone'], d['phone_label'], d['email'], d['email_label'], [(x['kind'],x['label']) for x in d['points']])
    assert d['phone_label']=='Work' and '0199' in d['phone'].replace(' ','') and d['email_label']=='Billing contact'
    assert [(x['kind'],x['label']) for x in d['points']]==[('phone','Mobile'),('email','Personal'),('address','Office')]
    t=pg.inner_text('.kv'); assert 'Venice, CA 90291' in t and 'Billing contact' in t, t
    print('ERRS', errs); assert not errs
