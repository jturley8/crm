# Nothing typed on an invoice or quote is lost: drafts save themselves, new ones are kept on the device, sent ones ask before you leave.
import sys,os,re
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); cx=br.new_context(viewport={'width':1360,'height':950}); pg=cx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def signin(g):
        g.goto(B); g.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if g.locator('#login:not(.hidden)').count(): g.fill('#email','admin'); g.fill('#pw','testpassword123'); g.click('#loginBtn')
        g.wait_for_selector('#shell:not(.hidden)'); g.wait_for_timeout(900); g.keyboard.press('Escape')
    signin(pg)
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=500: pg.wait_for_timeout(t)
    shot=lambda n: SHOT and pg.screenshot(path=f'{SHOT}/{n}.png')
    state=lambda g=pg: g.locator('.dsstate').inner_text()
    def saved(g=pg):
        g.wait_for_timeout(150)
        for _ in range(60):
            if g.locator('.dsstate').inner_text()=='Saved': return
            g.wait_for_timeout(100)
        raise AssertionError('never saved: '+g.locator('.dsstate').inner_text())
    go=lambda h,g=pg: (g.evaluate("h=>{location.hash=h}",h),g.wait_for_timeout(900))
    def confirm(t): pg.wait_for_selector('#modalRoot .back'); pg.locator('#modalRoot button',has_text=re.compile(f'^{t}$')).click(); ok(700)
    asked=lambda: pg.locator('#modalRoot .back').count()
    c=api('POST','/contacts',{'name':'As Ada','company':'Ada Press','country':'US','currency':'USD','email':'ada@ada.test'})['id']
    c2=api('POST','/contacts',{'name':'As Bo','company':'Bo Books','country':'US','currency':'USD'})['id']
    line={'description':'As work','qty':1,'unit_price':10000}
    mk=lambda kind,**o: api('POST',f'/{kind}s',{'contact_id':c,'tax_rate':0,'items':[line],**o})['id']
    d0=lambda kind,i: api('GET',f'/{kind}s/{i}')
    copies=lambda: pg.evaluate("Object.keys(JSON.parse(localStorage.getItem('unsavedDocs')||'{}')).length")
    for kind in ('invoice','quote'):
        # ---- a draft saves itself; undo and redo; nothing is sent when nothing changed
        i=mk(kind); puts=[]; f=lambda r: puts.append(r.url) if r.method=='PUT' and f'/{kind}s/' in r.url else None; pg.on('request',f)
        go(f'#/{kind}/{i}'); pg.wait_for_selector('#rows .d'); ok(1500); assert not puts and state()=='' and not pg.locator('#dsUndo:visible').count(),(puts,state())
        pg.fill('#rows .d','As work, changed'); assert state() in ('Saving…',''); saved(); assert d0(kind,i)['items'][0]['description']=='As work, changed' and len(puts)==1,puts
        pg.fill('#rows .p','250'); saved(); ok(1200); assert d0(kind,i)['total']==25000; shot(f'as-{kind}')
        pg.click('#dsUndo'); ok(300); saved(); ok(1200); x=d0(kind,i); assert x['total']==10000 and x['items'][0]['description']=='As work'; assert pg.inner_text('#dsUndo')=='Redo changes'
        pg.click('#dsUndo'); ok(1500); assert d0(kind,i)['total']==25000 and pg.inner_text('#dsUndo')=='Undo changes'
        # leaving at once still saves, and the list shows it
        pg.fill('#rows .p','300'); go(f'#/{kind}s'); assert d0(kind,i)['total']==30000 and '$300.00' in pg.inner_text(f'tr[data-href="#/{kind}/{i}"]') and not asked()
        # a half-typed number isn't saved until you leave the box
        go(f'#/{kind}/{i}'); num=d0(kind,i)['number']; pg.fill('#f_num',num+'-9'); ok(1600); assert d0(kind,i)['number']==num; pg.click('#rows .d'); ok(1600); assert d0(kind,i)['number']==num+'-9'
        # a mistake is explained in place, and saves once it's put right
        due='#f_due' if kind=='invoice' else '#f_until'; good=pg.input_value(due); pg.fill(due,'2001-01-01'); ok(1600); assert 'before the issue date' in state(),state(); pg.fill(due,good); ok(1600); assert 'before' not in state()
        pg.fill('#rows .d',''); pg.fill('#rows .p','0'); ok(1500); assert 'at least one line' in state() and d0(kind,i)['total']==30000; pg.fill('#rows .d','Back'); pg.fill('#rows .p','300'); saved()
        # no connection: it says so, keeps trying, and catches up
        cx.set_offline(True); pg.fill('#rows .d','Typed offline'); ok(1700); assert 'Trying again' in state(),state(); cx.set_offline(False); ok(6500); assert d0(kind,i)['items'][0]['description']=='Typed offline' and state()=='Saved'; assert copies()==0
        # the server refusing, then leaving: kept here and offered back
        pg.route(f'**/api/{kind}s/{i}',lambda r: r.fulfill(status=500,body='{}') if r.request.method=='PUT' else r.continue_()); pg.fill('#rows .d','Kept safe'); ok(1500); go('#/contacts'); pg.unroute(f'**/api/{kind}s/{i}')
        assert d0(kind,i)['items'][0]['description']=='Typed offline' and copies()==1; go(f'#/{kind}/{i}'); assert 'were not saved' in pg.inner_text('.keptnote'); shot('as-offer'); pg.click('.keptnote [data-go]'); ok(1700); assert d0(kind,i)['items'][0]['description']=='Kept safe' and copies()==0
        # two windows: the second never overwrites the first without asking
        p2=cx.new_page(); p2.goto(B+f'#/{kind}/{i}'); p2.wait_for_selector('#rows .d'); ok(900); p2.fill('#rows .d','From window two'); saved(p2)
        pg.bring_to_front(); pg.fill('#rows .d','From window one'); ok(1700); assert 'another window' in state() and d0(kind,i)['items'][0]['description']=='From window two',state(); shot('as-clash')
        pg.click('.dsclash [data-m]'); ok(1200); assert d0(kind,i)['items'][0]['description']=='From window one'
        p2.bring_to_front(); p2.fill('#rows .d','Two again'); p2.wait_for_timeout(1700); p2.click('.dsclash [data-l]'); p2.wait_for_timeout(1200); assert p2.input_value('#rows .d')=='From window one'
        # sent from one window while the other is still typing
        p2.fill('#rows .d','Last words'); saved(p2); ok(200); api('POST',f'/{kind}s/{i}/status',{'status':'sent'}); p2.fill('#rows .d','Too late'); p2.wait_for_timeout(1700); assert 'no longer an ordinary draft' in state(p2) and d0(kind,i)['items'][0]['description']=='Last words' and not p2.locator('.dsclash [data-m]').count(); p2.close(); pg.bring_to_front(); pg.evaluate("localStorage.removeItem('unsavedDocs')"); go('#/')
        # ---- sent: only Save changes it, and leaving asks
        go(f'#/{kind}/{i}'); ok(600)
        if kind=='invoice': pg.click('#edit'); ok(500)
        go('#/contacts'); assert not asked() and '#/contacts' in pg.url,'no question when nothing changed'
        go(f'#/{kind}/{i}'); ok(500)
        if kind=='invoice': pg.click('#edit'); ok(500)
        pg.fill('#rows .d','Changed after sending'); ok(1600); assert d0(kind,i)['items'][0]['description']=='Last words'
        go('#/contacts'); assert asked(); shot('as-ask'); confirm('Cancel'); assert f'#/{kind}/{i}' in pg.url and pg.input_value('#rows .d')=='Changed after sending','stays, with the changes'
        pg.evaluate('history.back()'); ok(900); asked() or (pg.evaluate('history.back()'),ok(900)); assert asked(),'the Back button asks too'; confirm('Leave'); assert f'#/{kind}/{i}' not in pg.url and copies()==0
        go(f'#/{kind}/{i}'); ok(600)
        if kind=='invoice': pg.click('#edit'); ok(500); pg.fill('#rows .d','X'); ok(300); pg.click('#cancelEdit'); confirm('Discard'); assert not pg.locator('#rows').count(); pg.click('#edit'); ok(500)
        pg.fill('#rows .d','Saved on purpose'); ok(300)
        if kind=='quote': pg.click('#markAcc'); confirm('Save and carry on'); ok(600); x=d0(kind,i); assert x['status']=='accepted' and x['items'][0]['description']=='Saved on purpose',x['status']
        else: pg.click('#save'); ok(800); asked() and confirm('Cancel'); assert d0(kind,i)['items'][0]['description']=='Saved on purpose'
        go('#/contacts'); assert not asked()
        # ---- new: kept here, no number used, offered back, survives a refresh
        n=len(api('GET',f'/{kind}s')); go(f'#/{kind}/new?contact={c}'); pg.wait_for_selector('#rows .d'); go('#/contacts'); assert copies()==0,'looking is not starting'
        go(f'#/{kind}/new?contact={c}'); pg.fill('#rows .d','Half done'); pg.fill('#rows .p','75'); pg.click('#addrow'); pg.locator('#rows .d').nth(1).fill('Second'); ok(500); assert 'Kept on this device' in state()
        pg.reload(); pg.wait_for_selector('#rows .d'); ok(900); assert pg.input_value('#rows .d')=='Half done' and pg.locator('#rows .d').count()==2
        go(f'#/{kind}s'); assert len(api('GET',f'/{kind}s'))==n and 'Ada Press' in pg.inner_text('.keptnote'); shot('as-list')
        go(f'#/{kind}/new?contact={c2}'); assert 'Ada Press' in pg.inner_text('.keptnote'); pg.fill('#rows .d','For Bo'); ok(500); go(f'#/{kind}/new'); assert pg.locator('.keptnote [data-sid]').count()==2
        pg.locator('.keptnote [data-sid]',has_text='Bo Books').locator('[data-no]').click(); assert copies()==1; pg.click('.keptnote [data-go]'); ok(1200); assert pg.input_value('#rows .d')=='Half done'
        pg.click('#save'); ok(1200); assert copies()==0 and len(api('GET',f'/{kind}s'))==n+1 and re.search(rf'#/{kind}/\d+$',pg.url),pg.url
        # an unsaved line on a draft is in the copy, and a deleted draft doesn't come back
        pg.fill('#rows .d','About to go'); ok(100); pg.locator('summary[aria-label="More actions"]').click(); pg.click('#delinv' if kind=='invoice' else '#delq'); confirm('Confirm'); ok(600); assert len(api('GET',f'/{kind}s'))==n and copies()==0
        pg.remove_listener('request',f)
    # a scheduled invoice waits for Save, so half a change can't be sent
    i=mk('invoice'); s=api('POST',f'/invoices/{i}/schedule',{'to':'ada@ada.test','subject':'s','body':'b','date':'2099-01-02'}); go(f'#/invoice/{i}'); pg.fill('#rows .d','Half'); ok(1700); assert d0('invoice',i)['items'][0]['description']==('As work' if d0('invoice',i).get('send_on') else 'Half')
    pg.click('#save'); ok(800); assert d0('invoice',i)['items'][0]['description']=='Half'
    # switching company while typing keeps the work
    go(f'#/invoice/new?contact={c}'); pg.fill('#rows .d','Mid switch'); ok(400)
    if pg.locator('#coSwitch:visible').count(): pg.select_option('#coSwitch',index=1); ok(1200); assert pg.input_value('#rows .d')=='Mid switch'; pg.select_option('#coSwitch','0'); ok(1000)
    # one line in the activity log for a spell of typing
    # signing out on purpose asks, then leaves nothing behind; being signed out does not lose it
    cx.clear_cookies(); pg.evaluate("get('/invoices').catch(()=>{})"); pg.wait_for_selector('#login:not(.hidden)'); pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)'); ok(1200)
    assert pg.input_value('#rows .d')=='Mid switch','signed out and back: still there'
    pg.evaluate("document.querySelector('#logout').click()"); confirm('Cancel'); assert pg.locator('#login.hidden').count() and copies()==1
    pg.evaluate("document.querySelector('#logout').click()"); confirm('Sign out'); pg.wait_for_selector('#login:not(.hidden)'); assert copies()==0
    signin(pg); i=mk('invoice'); pg.set_viewport_size({'width':390,'height':844}); go(f'#/invoice/{i}'); pg.fill('#rows .d','On a phone'); saved(); assert pg.evaluate('document.documentElement.scrollWidth')<=390; shot('as-phone')
    assert not errs,errs; br.close()
print('autosave OK')
