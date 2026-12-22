# Side preview: a click on a list row opens the record beside the list; the full page is one more step, and narrow windows or the switch in View skip the preview.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); ctx=br.new_context(viewport={'width':1280,'height':850}); ctx.grant_permissions(['clipboard-read','clipboard-write']); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
    c=api('POST','/contacts',{'name':'Pv Dana <b>','company':'Pv & Co','email':'pv@x.test','phone':'+13105550142','country':'US','status':'client'})['id']; c2=api('POST','/contacts',{'name':'Pv Zed','country':'US'})['id']
    pr=api('POST','/projects',{'contact_id':c,'name':'Pv project','rate':10000,'status':'active'})['id']; api('POST',f'/projects/{pr}/tasks',{'title':'Pv task'}); api('POST','/time_entries',{'project_id':pr,'hours':2,'rate':10000,'date':D(-1)})
    mk=lambda st,q: api('POST','/invoices',{'contact_id':c,'status':st,'tax_rate':0,'issue_date':D(-40),'due_date':D(-10),'items':[{'description':'Pv work <i>','qty':q,'unit_price':25000}]})['id']
    late,draft=mk('sent',2),mk('draft',1); ok=lambda t=700: pg.wait_for_timeout(t); body=lambda: pg.inner_text('#peek .pkbody'); row=lambda h: pg.locator(f'#main [data-href="{h}"]').first
    # contacts
    pg.goto(B+'#/contacts?tab=people&q=Pv'); pg.wait_for_selector(f'tr[data-href="#/contact/{c}"]'); ok(400); row(f'#/contact/{c}').locator('td').nth(1).click(); ok()
    assert '#/contacts' in pg.url and pg.locator('#peek').is_visible(); t=body(); print(t.replace('\n',' | ')); assert all(x in t for x in ['Pv Dana <b>','$500.00','$200.00','days late','Not set']), t
    assert pg.locator('tr.peeked').count()==1 and pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; r=pg.evaluate("[document.querySelector('#main table').getBoundingClientRect().right,document.querySelector('#peek').getBoundingClientRect().left]"); assert r[0]<=r[1], ('the list runs under the preview',r)
    if SHOT: pg.screenshot(path=SHOT+'/pk_contact.png')
    pg.fill('.pknote input','Pv note from the preview'); pg.keyboard.press('Enter'); ok(); assert 'Pv note from the preview' in body()
    pg.click('#peek [data-pk="1"]'); ok(); assert 'Pv Zed' in body(); assert pg.locator(f'tr.peeked[data-href="#/contact/{c2}"]').count()==1
    pg.click('#main h1'); pg.keyboard.press('Escape'); ok(300); assert not pg.locator('#peek').is_visible() and not pg.locator('.peekoff').count() and not pg.locator('.peeked').count()
    row(f'#/contact/{c}').locator('td').nth(1).dblclick(); ok(); assert pg.url.endswith(f'#/contact/{c}') and not pg.locator('#peek').is_visible(), pg.url
    # invoices: buttons fit the invoice, a payment updates both sides
    pg.goto(B+'#/invoices?q=Pv'); pg.wait_for_selector(f'tr[data-href="#/invoice/{late}"]'); ok(400); row(f'#/invoice/{late}').locator('td').nth(2).click(); ok(); t=body(); print(t.replace('\n',' | ')); assert 'Send reminder' in t and 'Record payment' in t and 'Pv work <i>' in t and '$500.00' in t
    if SHOT: pg.screenshot(path=SHOT+'/pk_invoice.png')
    row(f'#/invoice/{draft}').locator('td').nth(2).click(); ok(); t=body(); assert 'Send invoice' in t and 'Record payment' not in t
    row(f'#/invoice/{late}').locator('td').nth(2).click(); ok(); pg.click('#peek [data-pkpay]'); pg.wait_for_selector('#modalRoot [name=amount]'); pg.click('#modalRoot button.primary'); ok(1300)
    assert api('GET',f'/invoices/{late}')['status']=='paid'; assert 'Paid' in row(f'#/invoice/{late}').inner_text() and 'Send reminder' not in body(), body()
    pg.click('#peek [data-pkfull]'); ok(); assert pg.url.endswith(f'#/invoice/{late}') and not pg.locator('#peek').is_visible()
    # projects: tick a task
    pg.evaluate("localStorage.setItem('projView','list')"); pg.goto(B+'#/projects?q=Pv'); pg.wait_for_selector(f'tr[data-href="#/project/{pr}"]'); ok(400); row(f'#/project/{pr}').locator('td').nth(2).click(); ok(); assert 'Pv task' in body() and '$200.00' in body(), body()
    if SHOT: pg.screenshot(path=SHOT+'/pk_project.png')
    pg.check('#peek [data-pktask]'); ok(1200); assert 'All done' in body(), body()
    # a tab for Cmd/Ctrl-click, the switch in View, and narrow windows
    with ctx.expect_page() as n: row(f'#/project/{pr}').locator('td').nth(2).click(modifiers=['Control'])
    assert n.value.url.endswith(f'#/project/{pr}'); n.value.close()
    pg.click('.viewmenu > summary'); pg.uncheck('#peekOn'); ok(300); assert not pg.locator('#peek').is_visible(); pg.click('#main h1'); row(f'#/project/{pr}').locator('td').nth(2).click(); ok(); assert pg.url.endswith(f'#/project/{pr}')
    pg.evaluate("localStorage.setItem('peek','1')"); pg.set_viewport_size({'width':390,'height':800}); pg.goto(B+'#/contacts?tab=people&q=Pv'); ok(900); pg.locator(f'[data-href="#/contact/{c}"]').first.click(position={'x':20,'y':12}); ok(); assert pg.url.endswith(f'#/contact/{c}') and not pg.locator('#peek').is_visible()
    print('ERRS',errs); assert not errs
    print('side preview ok'); br.close()
