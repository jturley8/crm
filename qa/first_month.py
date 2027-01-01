# The small things a first month of real use turned up: + New, sent quotes as documents, boxes that only ask what applies, lead steps as follow-ups.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1360,'height':900}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=600: pg.wait_for_timeout(t)
    go=lambda h: (pg.evaluate("h=>{location.hash=h}",h),ok(900)); today=pg.evaluate('today()')
    c=api('POST','/contacts',{'name':'Fm Fay','company':'Fay Ltd','country':'US','currency':'USD','email':'fay@fay.test'})['id']; api('POST','/projects',{'contact_id':c,'name':'Fm project','rate':10000})
    # every item in + New opens its form; Escape and moving on close the menu
    for n in pg.evaluate("[...document.querySelectorAll('#quickPop button')].map(b=>b.textContent)"):
        go('#/'); pg.click('#quick summary'); pg.click(f'#quickPop button:text-is("{n}")'); ok(1100); assert not pg.locator('#toast.show.bad').count(),n; assert pg.locator('#modalRoot .back, #main form.formpage, .pickc-card').count(),n; pg.keyboard.press('Escape'); ok(300)
    go('#/'); pg.click('#quick summary'); pg.keyboard.press('Escape'); assert not pg.evaluate("document.querySelector('#quick').open"); pg.click('#quick summary'); go('#/contacts'); assert not pg.evaluate("document.querySelector('#quick').open")
    # a sent quote is the finished document; Edit opens the form, Cancel goes back
    q=api('POST','/quotes',{'contact_id':c,'tax_rate':0,'items':[{'description':'Fm work','qty':1,'unit_price':50000}]})['id']; go(f'#/quote/{q}'); assert pg.locator('#rows').count(); api('POST',f'/quotes/{q}/status',{'status':'sent'}); go('#/'); go(f'#/quote/{q}'); ok(700)
    assert not pg.locator('#rows').count() and 'Fm work' in pg.frame_locator('#docFrame').locator('body').inner_text() and not pg.frame_locator('#docFrame').locator('button:visible').count()
    pg.click('#edit'); ok(); pg.fill('#rows .p','600'); pg.click('#save'); ok(900); assert not pg.locator('#rows').count() and '$600.00' in pg.inner_text('.glance'); pg.click('#edit'); ok(); pg.click('#cancelEdit'); ok(900); assert not pg.locator('#rows').count()
    pg.click('#markAcc'); ok(900); assert not pg.locator('#edit').count(); go('#/'); assert 'accepted' in pg.inner_text('.todaylist'); go(f'#/quote/{q}'); pg.click('#convert'); ok()
    vis=lambda n: pg.locator(f'#modalRoot [name={n}]').is_visible(); assert not vis('pct') and not vis('count'); pg.select_option('#modalRoot [name=plan]','deposit'); assert vis('pct') and not vis('count'); pg.select_option('#modalRoot [name=plan]','installments'); assert vis('count') and not vis('pct'); pg.locator('#modalRoot button.primary').click(); ok(1200)
    assert pg.url.count('#/invoice/') and len([x for x in api('GET','/invoices') if x['contact_id']==c])==3
    # a credit for one amount only asks for the amount then
    i=api('POST','/invoices',{'contact_id':c,'tax_rate':0,'status':'sent','items':[{'description':'Fm work','qty':1,'unit_price':50000}]})['id']; go(f'#/invoice/{i}'); ok(); pg.locator('summary[aria-label="More actions"]').click(); pg.click('#credit'); ok(); assert not vis('amount'); pg.select_option('#modalRoot [name=mode]','amount'); assert vis('amount'); pg.keyboard.press('Escape'); ok(300)
    # a lead's next step: in Follow-ups, movable, and done there
    d=api('POST','/deals',{'title':'Fm deal','lead_first_name':'Dee','next_step':'Ring Dee','next_step_date':today})['id']; go('#/tasks'); r=pg.locator(f'[data-fid=L{d}]'); assert 'Ring Dee' in r.inner_text() and 'Fm deal' in r.inner_text()
    r.locator('input[type=checkbox]').click(); ok(900); assert not pg.locator(f'[data-fid=L{d}]').count() and api('GET',f'/deals/{d}')['next_step']==''
    # the standard email wording is shown in grey
    go('#/company/1'); pg.click('#t-email'); ok(300); assert '{number}' in pg.get_attribute('[data-k=email_subject]','placeholder')
    assert not errs,errs; br.close()
print('first month OK')
