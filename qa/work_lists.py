# Projects, Expenses and Follow-ups lists: tabs, search, row actions, every layout, view-only people and a phone.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); ctx=br.new_context(viewport={'width':1440,'height':900}); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    T0=pg.evaluate('today()'); D=lambda n:(datetime.date.fromisoformat(T0)+datetime.timedelta(days=n)).isoformat(); ok=lambda t=700: pg.wait_for_timeout(t); shot=lambda n: SHOT and pg.screenshot(path=f'{SHOT}/{n}.png')
    go=lambda h: (pg.goto(B+'#/'),ok(200),pg.goto(B+h),ok(900)); tab=lambda t: (pg.click(f'.ptabs [data-tab={t}]'),ok(700)); primary=lambda: pg.click('#modalRoot .btn.primary, #main form .btn.primary')
    c=api('POST','/contacts',{'name':'Wl Dana','company':'Wl <b>Co','country':'US','currency':'USD','email':'wl@x.test','phone':'2125550147'})['id']
    # ---- projects
    mk=lambda n,**o: api('POST','/projects',{'contact_id':c,'name':'Wl '+n,'status':'active','rate':10000,**o})['id']
    late,soon,far,done,fee=mk('late',due_date=D(-3)),mk('soon',due_date=D(4)),mk('far',due_date=D(60)),mk('done',status='done',due_date=D(-9)),mk('fee',billing='fixed',fixed_fee=90000,status='done')
    over=mk('over',budget_hours=2); api('POST','/time_entries',{'project_id':over,'hours':3,'rate':10000,'date':D(-1),'description':'w'})
    names=lambda: sorted(x[3:] for x in pg.evaluate("[...document.querySelectorAll('#main [data-href^=\"#/project/\"] b')].map(b=>b.textContent)") if x.startswith('Wl '))
    row=lambda i: pg.locator(f'#main tr[data-href="#/project/{i}"]'); act=lambda r,x: (r.locator('.rowmenu > summary').click(),pg.click(f'.rowmenu[open] :text-is("{x}")'),ok(900))
    pg.evaluate("localStorage.setItem('projView','list')"); go('#/projects?q=Wl'); assert names()==['done','far','fee','late','over','soon'],names(); shot('wl_projects')
    t=row(late).inner_text(); assert '3 days late' in t,t; assert 'in 4 days' in row(soon).inner_text(); assert 'late' not in row(done).inner_text().replace('Wl late',''); t=row(over).inner_text(); assert '$300.00' in t and '3 h' in t and 'Yesterday' in t,t; assert '$900.00' in row(fee).inner_text()
    for k,w in (('bill',['fee','over']),('due',['late','soon']),('budget',['over']),('active',['far','late','over','soon'])): tab(k); assert names()==w,(k,names()); assert 'tab='+k in pg.url and 'q=Wl' in pg.url
    pg.reload(); ok(1500); assert names()==['far','late','over','soon'],'the tab survives a refresh'
    go('#/projects?unbilled=1&q=Wl'); assert names()==['fee','over'],'old links still work'; go('#/projects?budget=1&q=Wl'); assert names()==['over']
    go('#/projects?q=Wl'); act(row(late),'Mark done'); assert api('GET',f'/projects/{late}')['status']=='done'; act(row(late),'Reopen'); assert api('GET',f'/projects/{late}')['status']=='active'
    act(row(soon),'Log time'); pg.fill('[name=hours]','2'); primary(); ok(1200); assert api('GET',f'/projects/{soon}')['progress']['unbilled_hours']==2
    go('#/projects?q=Wl'); act(row(over),'Invoice 3 h'); assert '#/invoice/' in pg.url; go('#/projects?q=Wl'); act(row(fee),'Invoice the fee'); pg.wait_for_selector('#modalRoot [name=amount]'); primary(); ok(1200); assert '#/invoice/' in pg.url
    go('#/projects?tab=bill&q=Wl'); assert names()==['soon'],names()
    pg.goto(B+'#/projects?q=zzzz'); ok(); pg.click('#pClear'); ok(); assert 'zzzz' not in pg.url
    for m in ('cards','board'): pg.evaluate(f"localStorage.setItem('projView','{m}')"); go('#/projects?q=Wl&tab=due'); assert pg.locator('#main .vcard, #main .pcard').count()==2,m
    pg.evaluate("localStorage.removeItem('projView')")
    # ---- expenses
    ex=lambda v,a,**o: api('POST','/expenses',{'vendor':'Wl '+v,'amount':a,'currency':'USD','date':D(-1),**o})['id']
    b1,b2,own,mil=ex('hotel',12000,contact_id=c,billable=1),ex('taxi',3000,contact_id=c,billable=1),ex('desk',5000),ex('drive',700,miles=10,mile_rate=70); old=ex('old',900,date=f'{int(T0[:4])-1}-03-01')
    er=lambda i: pg.locator(f'#main tr[data-eid="{i}"]'); ids=lambda: sorted(int(x) for x in pg.evaluate("[...document.querySelectorAll('#main tr[data-eid]')].map(r=>r.dataset.eid)"))
    go('#/expenses?q=wl'); assert ids()==sorted([b1,b2,own,mil,old]),ids(); assert 'to bill' in er(b1).inner_text() and 'Add receipt' in er(own).inner_text() and 'Mileage' in er(mil).inner_text(); assert '$150.00' in pg.inner_text('#main .grid'); shot('wl_expenses')
    for k,w in (('bill',[b1,b2]),('receipt',[b1,b2,own,old]),('billed',[])): tab(k); assert ids()==sorted(w),(k,ids())
    tab('all'); pg.select_option('#ewhen','last'); ok(); assert ids()==[old]; pg.select_option('#ewhen',''); ok()
    pg.on('response',lambda r: '/api/files' in r.url and print('RESP',r.request.method,r.status,r.url,r.text()[:200])); pg.on('requestfailed',lambda r: print('REQFAIL',r.method,r.url,r.failure)); pg.on('console',lambda m: print('CON',m.text)); print('BROWSER',br.version)
    pg.evaluate("document.addEventListener('change',e=>{if(e.target.type==='file')console.log('change ready='+e.target.closest('.filesCard')?.dataset.ready+' n='+e.target.files.length+' size='+e.target.files[0]?.size)},true)")
    er(own).locator('td [data-files]').first.click(); pg.wait_for_selector('#modalRoot .filesCard input[type=file]',state='attached'); pg.set_input_files('#modalRoot .filesCard input[type=file]',{'name':'r.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.4 x'}); ok(4000); print('MODAL',repr(pg.inner_text('#modalRoot'))); print('TOASTS',pg.evaluate("[...document.body.children].filter(x=>x.id!=='shell').map(x=>x.id+'|'+x.className+'|'+x.innerText.slice(0,200))")); raise SystemExit(1); primary(); pg.wait_for_selector(f'#main tr[data-eid="{own}"] :text-is("1 file")')
    act(er(own),'Edit'); pg.fill('[name=notes]','Wl note'); primary(); ok(1200); go('#/expenses?q=wl note'); assert ids()==[own]
    go('#/expenses?q=wl&tab=bill'); act(er(b1),'Invoice the client'); ok(600); assert '#/invoice/' in pg.url; go('#/expenses?q=wl&tab=billed'); assert ids()==sorted([b1,b2]); go('#/expenses?q=wl'); act(er(mil),'Delete'); pg.click('#modalRoot .btn.primary, #modalRoot .btn.danger'); ok(1000); assert mil not in ids()
    for m in ('cards','grid','categories'): pg.evaluate(f"localStorage.setItem('view:expenses','{m}')"); go('#/expenses?q=wl'); assert pg.locator({'cards':'.vcard','grid':'.sheetgrid','categories':'table.cat'}[m]).count(),m; assert (pg.locator('.ptabs').count()==0)==(m=='categories'),m
    pg.evaluate("localStorage.removeItem('view:expenses')")
    # ---- follow-ups
    fu=lambda t,d,**o: api('POST','/activities',{'type':'task','text':'Wl '+t,'date':T0,'due_date':d,**(o or {'contact_id':c})})['id']
    ld=api('POST','/deals',{'title':'Wl lead','lead_name':'Lee'})['id']; f1,f2,f3,f4,f5=fu('late',D(-2)),fu('now',T0),fu('week',D(5)),fu('later',D(40)),fu('some day','',deal_id=ld)
    api('POST',f'/projects/{late}/tasks',{'title':'Wl ptask','due_date':T0}); fr=lambda i: pg.locator(f'[data-fid="{i}"]'); fids=lambda: sorted(int(x) for x in pg.evaluate("[...document.querySelectorAll('[data-fid]')].map(r=>r.dataset.fid)"))
    go('#/tasks?q=wl'); assert fids()==sorted([f1,f2,f3,f4,f5]),fids(); assert '2 days late' in fr(f1).inner_text() and fr(f1).locator('a[href^="tel:"]').count()==1 and fr(f5).locator('.fuact > .btn').count()==0; assert 'Wl ptask' in pg.inner_text('#pmDue'); shot('wl_followups')
    for k,w,pt in (('overdue',[f1],0),('today',[f2],1),('week',[f3],0),('later',[f4],0),('nodate',[f5],0)): tab(k); assert fids()==w,(k,fids()); assert pg.locator('#pmDue .task').count()==pt,k
    tab('all'); fact=lambda i,a: (fr(i).locator('.rowmenu > summary').click(),fr(i).locator(f'[data-fa={a}]').click(),ok(900)); due=lambda i:[x for x in api('GET','/tasks')['rows'] if x['id']==i][0]
    fact(f1,'d1'); assert due(f1)['due_date']==D(1); fact(f3,'d7'); assert due(f3)['due_date']==D(12); fact(f5,'change'); pg.fill('[name=text]','Wl changed'); pg.fill('[name=due_date]',D(2)); primary(); ok(1000); assert (due(f5)['text'],due(f5)['due_date'])==('Wl changed',D(2))
    fr(f2).locator('input').check(); ok(1000); assert f2 not in fids(); pg.click('.seg [data-f=done]'); ok(900); assert f2 in fids(); fr(f2).locator('input').uncheck(); ok(900); assert due(f2)
    go('#/tasks?q=wl'); fact(f4,'del'); pg.click('#modalRoot .btn.primary, #modalRoot .btn.danger'); ok(900); assert f4 not in fids()
    # ---- a phone: nothing wider than the screen
    pg.set_viewport_size({'width':390,'height':844})
    for h in ('projects?q=Wl','expenses?q=wl','tasks?q=wl'): go('#/'+h); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1,h; shot('wl_m_'+h.split('?')[0])
    # ---- people who can only look
    g=api('POST','/groups',{'name':'Wl look','perms':{k:'view' for k in ('contacts','projects','time','invoices','expenses')}})['id']; api('POST','/users',{'name':'Wl','email':'wl-u@x.test','password':'viewer-pass-12345','group_id':g})
    v=br.new_context(viewport={'width':1440,'height':900}).new_page(); v.on('pageerror',lambda e: errs.append(str(e))); v.goto(B); v.wait_for_selector('#login:not(.hidden)'); v.fill('#email','wl-u@x.test'); v.fill('#pw','viewer-pass-12345'); v.click('#loginBtn'); v.wait_for_selector('#shell:not(.hidden)'); v.wait_for_timeout(1000); v.keyboard.press('Escape')
    for h in ('projects?q=Wl','expenses?q=wl','tasks?q=wl'): v.goto(B+'#/'+h); v.wait_for_timeout(1000); assert v.locator('.ptabs').count()==1 and v.locator('#new, #newTask, [data-pa], [data-edit], [data-del], [data-fa]').count()==0,h
    print('ERRS',errs); assert not errs; print('work lists ok'); br.close()
