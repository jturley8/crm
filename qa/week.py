# Week: items land on their day, late ones above; each opens in place and can be dealt with, undone, and hidden by type; fits a phone; view-only people get no action buttons.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1360,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def login(u,w):
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)')
    login('admin','testpassword123')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    w0=api('GET','/week'); T=datetime.date.fromisoformat(w0['today']); D=lambda n:(T+datetime.timedelta(days=n)).isoformat(); wk=lambda d: d.isocalendar()[:2]
    c=api('POST','/contacts',{'name':'Wk <i>Client','email':'wk@x.test','country':'US'})['id']; pr=api('POST','/projects',{'contact_id':c,'name':'Wk project','status':'active'})['id']
    task=lambda t,d: api('POST','/activities',{'contact_id':c,'type':'task','text':t,'due_date':d})['id']
    f1,f2=task('Wk today job',D(0)),task('Wk late job',D(-12)); tk=api('POST',f'/projects/{pr}/tasks',{'title':'Wk task','due_date':D(0)})
    inv=api('POST','/invoices',{'contact_id':c,'status':'sent','tax_rate':0,'issue_date':D(-60),'due_date':D(-30),'items':[{'description':'W','qty':1,'unit_price':30000}]})['id']
    api('POST','/activities',{'contact_id':c,'type':'meeting','text':'Wk meeting','date':D(0)})
    ok=lambda t=900: pg.wait_for_timeout(t); pg.click('#nav a[href="#/week"]:not(.pin)'); pg.wait_for_selector('.wkboard .wkd')
    assert pg.locator('.wkd').count()==6 and pg.locator('.wkd.now').count()==1
    now=pg.inner_text('.wkd.now'); late=pg.inner_text('.wkl'); print(now.replace('\n',' | ')); print(late.replace('\n',' | ')[:300])
    assert 'Wk today job' in now and 'Wk task' in now and 'Wk meeting' in now and 'Wk <i>Client' in now; assert 'Wk late job' in late and '12 days late' in late and '$300.00 due' in late and 'Wk late job' not in now
    def openit(k): 
        if pg.get_attribute(f'[data-key="{k}"] .wkb','aria-expanded')!='true': pg.click(f'[data-key="{k}"] .wkb'); ok(150)
        assert pg.locator('.wka:not([hidden])').count()==1, 'one open at a time'
    due=lambda i: [x for x in api('GET',f'/activities?contact_id={c}') if x['id']==i][0]
    openit(f'a:{f1}')
    if SHOT: pg.screenshot(path=SHOT+'/wk.png',full_page=True)
    # next week, undo, done, undo
    pg.click(f'[data-key="a:{f1}"] [data-wk^="to:"]:has-text("Next week")'); ok(); assert due(f1)['due_date']==D(7) and not pg.locator(f'[data-key="a:{f1}"]').count(); assert pg.evaluate("document.activeElement.id")=='wkUndo'
    pg.click('#wkUndo'); ok(); assert due(f1)['due_date']==D(0) and pg.locator(f'.now [data-key="a:{f1}"]').count()
    openit(f'a:{f1}'); pg.click(f'[data-key="a:{f1}"] [data-wk=done]'); ok(); assert due(f1)['done']==1 and pg.locator(f'.now [data-key="a:{f1}"].done').count()
    openit(f'a:{f1}'); pg.click(f'[data-key="a:{f1}"] [data-wk=undone]'); ok(); assert due(f1)['done']==0
    openit(f'a:{f2}'); pg.click(f'[data-key="a:{f2}"] [data-wk^="to:"]:has-text("Today")'); ok(); assert due(f2)['due_date']==D(0) and pg.locator(f'.now [data-key="a:{f2}"]').count()
    openit(f'p:{tk["id"]}'); pg.click(f'[data-key="p:{tk["id"]}"] [data-wk=done]'); ok(); assert api('GET',f'/projects/{pr}')['tasks'][0]['done']==1
    openit(f'i:{inv}'); pg.click(f'[data-key="i:{inv}"] [data-wk=pay]'); pg.wait_for_selector('#modalRoot [name=amount]'); pg.click('#modalRoot button.primary'); ok(1500); assert not pg.locator(f'[data-key="i:{inv}"]').count() and api('GET',f'/invoices/{inv}')['status']=='paid'
    # hide a type: it goes, and stays hidden after a reload
    pg.click('[data-kind=meet]'); ok(); assert not pg.locator('.wkc.k-meet').count(); pg.reload(); pg.wait_for_selector('.wkd'); assert not pg.locator('.wkc.k-meet').count() and pg.get_attribute('[data-kind=meet]','aria-pressed')=='false'; pg.click('[data-kind=meet]'); ok(); assert pg.locator('.wkc.k-meet').count()
    # a new follow-up from here; other weeks; back
    pg.click('#wkNew'); pg.wait_for_selector('#main [name=text]'); pg.select_option('#main [name=on]',f'c{c}'); pg.fill('#main [name=text]','Wk added'); pg.fill('#main [name=due_date]',D(0)); pg.locator('#main button.primary').first.click(); ok(1200); assert 'Wk added' in pg.inner_text('.wkd.now')
    h=pg.inner_text('.wkbar h1'); pg.click('[aria-label="Next week"]'); ok(); assert pg.inner_text('.wkbar h1')!=h and not pg.locator('.now, .wkl').count(); pg.click('.wkgo >> text=This week'); ok(); assert pg.inner_text('.wkbar h1')==h
    for t in ('dark','light'):
        pg.evaluate("t=>{document.documentElement.dataset.theme=t}",t); ok(200)
        if SHOT and t=='dark': pg.screenshot(path=SHOT+'/wk_dark.png',full_page=True)
    pg.set_viewport_size({'width':390,'height':844}); ok(400); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    a,b=[pg.locator('.wkd').nth(i).bounding_box() for i in (0,1)]; assert abs(a['x']-b['x'])<1 and b['y']>a['y'], 'days stack on a phone'
    if SHOT: pg.screenshot(path=SHOT+'/wk_m.png',full_page=True)
    pg.set_viewport_size({'width':1280,'height':900})
    # view only: items open, but only with a link
    g=api('POST','/groups',{'name':'Wk viewers','perms':{'contacts':'view','projects':'view','invoices':'view'}}); api('POST','/users',{'name':'Vw','email':'wkv@x.test','password':'viewer-pass-12345','group_id':g['id']})
    pg.context.clear_cookies(); login('wkv@x.test','viewer-pass-12345'); pg.goto(B+'#/week'); pg.wait_for_selector('.wkd'); ok(500); assert pg.locator('.wkc').count() and not pg.locator('[data-wk], #wkNew').count()
    print('ERRS',errs); assert not errs; print('week ok'); br.close()
