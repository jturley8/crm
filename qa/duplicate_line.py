# Duplicate a line on an invoice and a quote: the copy sits below with everything on it, keeps unsaved edits, and never bills an expense twice.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1360,'height':900}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=500: pg.wait_for_timeout(t)
    c=api('POST','/contacts',{'name':'Dl Dana','country':'US','currency':'USD'})['id']
    items=[{'description':'Dl one','details':'note A','qty':2,'unit_price':5000,'disc_pct':10,'notax':True},{'description':'Dl two','qty':1,'unit_price':700}]
    descs=lambda: pg.evaluate("[...document.querySelectorAll('#rows .d')].map(x=>x.value)"); keys=('description','details','qty','unit_price','disc_pct','notax'); pick=lambda i:[i[k] for k in keys]
    for kind in ('invoice','quote'):
        d=api('POST',f'/{kind}s',{'contact_id':c,'tax_rate':5,'items':items})['id']; pg.goto(B+f'#/{kind}/{d}'); pg.wait_for_selector('#rows [data-duprow]'); ok()
        pg.locator('#rows .q').nth(1).fill('3'); pg.locator('[data-duprow]').first.click(); ok()
        assert descs()==['Dl one','Dl one','Dl two'],descs(); assert pg.locator('#rows .q').nth(2).input_value()=='3','unsaved edits stay'
        assert pg.evaluate("document.activeElement===document.querySelectorAll('#rows .d')[1]"),'ready to edit the copy'; pg.keyboard.type(' again')
        if SHOT: pg.screenshot(path=f'{SHOT}/dl_{kind}.png')
        pg.click('#save'); ok(1200); got=api('GET',f'/{kind}s/{d}')['items']; assert [i['description'] for i in got]==['Dl one','Dl one again','Dl two']; assert pick(got[0])[1:]==pick(got[1])[1:],(got[0],got[1])
    api('POST',f'/quotes/{d}/status',{'status':'accepted'}); pg.goto(B+'#/'); ok(); pg.goto(B+f'#/quote/{d}'); pg.wait_for_selector('#docFrame'); ok(); assert pg.locator('[data-duprow],#edit').count()==0,'an accepted quote is fixed'
    # an expense line: the copy is an ordinary line
    e=api('POST','/expenses',{'vendor':'Dl taxi','amount':1500,'currency':'USD','date':'2026-01-02','contact_id':c,'billable':1})['id']; v=api('POST',f'/expenses/{e}/invoice')['id']
    pg.goto(B+f'#/invoice/{v}'); pg.wait_for_selector('#rows [data-duprow]'); ok(); pg.click('[data-duprow]'); ok(); pg.click('#save'); ok(1200)
    got=api('GET',f'/invoices/{v}')['items']; assert [bool(i['expense_id']) for i in got]==[True,False],got
    # a new invoice, on a phone
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+f'#/invoice/new?contact={c}'); pg.wait_for_selector('#rows .d'); ok(); pg.locator('#rows .d').fill('Dl new'); pg.click('[data-duprow]'); ok(); assert descs()==['Dl new']*2 and pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    if SHOT: pg.screenshot(path=SHOT+'/dl_phone.png')
    print('ERRS',errs); assert not errs; print('duplicate line ok'); br.close()
