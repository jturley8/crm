# Contacts lists: the quick tabs, money and next-step columns, row actions and bulk next step, for people and organizations; and on a phone.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat(); ok=lambda t=700: pg.wait_for_timeout(t)
    mk=lambda n,co,st: api('POST','/contacts',{'name':n,'company':co,'status':st,'email':n.split()[1].lower()+'@cl.test','country':'US','city':'Cltown'})['id']
    a,b,c=mk('Cl Owen','Cl Studio','client'),mk('Cl Lena','Cl Law','lead'),mk('Cl Petra','Cl Studio','client')
    for i,(cid,q) in enumerate([(a,2),(c,1)]): api('POST','/invoices',{'contact_id':cid,'status':'sent','tax_rate':0,'issue_date':D(-40),'due_date':D(-10 if i==0 else 20),'items':[{'description':'x','qty':q,'unit_price':25000}]})
    api('POST','/activities',{'contact_id':a,'type':'call','text':'Spoke','date':D(-3)}); api('POST','/activities',{'contact_id':a,'type':'task','text':'Send the plan','date':D(-3),'due_date':D(-1)})
    row=lambda i,k='contact': pg.locator(f'#main [data-href="#/{k}/{i}"]').first; cell=lambda i,h,k='contact': row(i,k).locator('td').nth([t.strip() for t in pg.locator('#main thead th').all_text_contents()].index(h)).inner_text().replace('\n',' ')
    tabs=lambda: pg.inner_text('.ptabs').replace('\n',' '); names=lambda: sorted(x for x in pg.locator('#main tbody tr .nmc b').all_inner_texts() if x.startswith('Cl '))
    go=lambda h: (pg.goto(B+'#/'),ok(200),pg.goto(B+h),pg.wait_for_selector('.ptabs'),ok(500))
    go('#/contacts?tab=people&q=Cl'); print(tabs()); assert all(x in tabs() for x in ['All 3','Clients 2','Leads 1','Due now 1','Owes you 2','No next step 2','Quiet 0']), tabs()
    assert cell(a,'Owes you')=='$500.00 overdue' and cell(c,'Owes you')=='$250.00', cell(a,'Owes you'); assert cell(a,'Last contact')=='3 days ago Call'; assert 'late' in cell(a,'Next step') and 'Send the plan' in cell(a,'Next step')
    if SHOT: pg.screenshot(path=SHOT+'/cl_people.png')
    for t,w in (('owes',['Cl Owen','Cl Petra']),('due',['Cl Owen']),('nonext',['Cl Lena','Cl Petra']),('leads',['Cl Lena'])): pg.click(f'.ptabs [data-show={t}]'); ok(); assert names()==w,(t,names()); assert 'show='+t in pg.url
    pg.click('.ptabs [data-show=quiet]'); ok(); assert 'everyone' in pg.inner_text('#main .empty'); pg.click('#cClear'); ok(); assert 'show=' not in pg.url
    # row actions
    go('#/contacts?tab=people&q=Cl'); menu=lambda i,x,k='contact': (row(i,k).locator('.rowmenu > summary').click(),pg.click(f'.rowmenu[open] :text-is("{x}")'),pg.wait_for_selector('#modalRoot [name=text]',state='attached'))
    menu(b,'Set next step'); pg.fill('#modalRoot [name=text]','Book a visit'); pg.fill('#modalRoot [name=due_date]',D(0)); pg.click('#modalRoot .btn.primary'); ok(900); assert cell(b,'Next step')=='Today Book a visit' and 'Due now 2' in tabs(), cell(b,'Next step')
    menu(b,'Set next step'); assert pg.input_value('#modalRoot [name=text]')=='Book a visit'; pg.fill('#modalRoot [name=due_date]',D(5)); pg.click('#modalRoot .btn.primary'); ok(900); assert len([x for x in api('GET','/tasks')['rows'] if x['text']=='Book a visit'])==1, 'changed, not added twice'
    menu(c,'Log a call'); pg.fill('#modalRoot .rte-ed','Talked about wifi'); pg.click('#modalRoot .btn.primary'); ok(900); assert cell(c,'Last contact')=='Today Call'
    row(c).locator('.rowmenu > summary').click(); pg.click('.rowmenu[open] :text-is("New invoice")'); ok(900); assert f'contact={c}' in pg.url
    # several at once
    go('#/contacts?tab=people&q=Cl&show=nonext'); n=pg.locator('.cpick').count(); pg.check('#cpAll'); pg.click('#cbulk [data-b=cnext]'); pg.fill('#modalRoot [name=text]','Holiday note'); pg.click('#modalRoot .btn.primary'); ok(1200); assert len([x for x in api('GET','/tasks')['rows'] if x['text']=='Holiday note'])==n>=1
    # organizations add up their people
    o={x['name']:x['id'] for x in api('GET','/organizations')}['Cl Studio']; go('#/contacts?tab=orgs&q=Cl'); print(tabs()); assert cell(o,'Owes you','organization')=='$750.00 $500.00 overdue', cell(o,'Owes you','organization'); assert cell(o,'Last contact','organization')=='Today Call' and 'Owes you 1' in tabs()
    menu(o,'Log a call','organization'); pg.fill('#modalRoot .rte-ed','Front desk'); pg.click('#modalRoot .btn.primary'); ok(900); assert any(x['text']=='Front desk' for x in api('GET',f'/activities?organization_id={o}'))
    if SHOT: pg.screenshot(path=SHOT+'/cl_orgs.png')
    # cards keep working actions and stay inside their edges; grid shows every column; a phone doesn't scroll sideways
    pg.evaluate("localStorage.setItem('view:contacts:people','cards')"); go('#/contacts?tab=people&q=Cl'); 
    if SHOT: pg.screenshot(path=SHOT+'/cl_cards.png')
    assert pg.evaluate("[...document.querySelectorAll('.vcard')].every(c=>c.scrollWidth<=c.clientWidth+1)"), 'card buttons fit'; row(a).locator('[data-ca=call]').click(); pg.wait_for_selector('#modalRoot [name=text]',state='attached'); assert 'Cl Owen' in pg.inner_text('#modalRoot'); pg.keyboard.press('Escape')
    pg.evaluate("localStorage.setItem('view:contacts:people','grid')"); go('#/contacts?tab=people&q=Cl'); assert all(x in pg.inner_text('#main thead') for x in ['Owes you','City','Tags','Unbilled'])
    pg.evaluate("localStorage.removeItem('view:contacts:people')"); pg.set_viewport_size({'width':390,'height':844}); go('#/contacts?tab=people&q=Cl'); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    if SHOT: pg.screenshot(path=SHOT+'/cl_phone.png')
    print('ERRS',errs); assert not errs; print('contacts list ok'); br.close()
