# Dashboard: overdue invoices, follow-ups, project tasks and drafts open in place and can be dealt with there; what was open stays open.
import sys,os,datetime,json
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':1000}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
    c=api('POST','/contacts',{'name':'Da <b>Client','email':'da@x.test','country':'US'})['id']; pr=api('POST','/projects',{'contact_id':c,'name':'Da project','status':'active'})['id']; tk=api('POST',f'/projects/{pr}/tasks',{'title':'Da task','due_date':D(-2)})
    mk=lambda st: api('POST','/invoices',{'contact_id':c,'status':st,'tax_rate':0,'issue_date':D(-900),'due_date':D(-880),'items':[{'description':'W','qty':1,'unit_price':30000}]})['id']
    late,draft=mk('sent'),mk('draft'); f1,f2=[api('POST','/activities',{'contact_id':c,'type':'note','text':t,'due_date':D(-300)})['id'] for t in ('Da ring them','Da send plan')]
    ok=lambda t=900: pg.wait_for_timeout(t); pg.goto(B+'#/contacts'); ok(300); pg.goto(B+'#/'); pg.wait_for_selector('[data-tdopen=late]')
    pg.click('[data-tdopen=late]'); ok(); t=pg.inner_text('#td-late'); print(t.replace('\n',' | ')[:200]); assert 'Da <b>Client owes $300.00' in t and 'no reminder yet' in t and t.index('Da <b>Client')<80, 'the latest payer comes first'
    # the reminder opens ready to check; Send posts it, Cancel posts nothing
    sent=[]; pg.route('**/api/invoices/*/email',lambda r:(sent.append(json.loads(r.request.post_data)),r.fulfill(status=200,content_type='application/json',body='{"ok":true}'))); pg.evaluate('S.smtp_enabled=true')
    pg.click(f'[data-tdremind="{late}"]'); pg.wait_for_selector('#modalRoot [name=to]'); assert pg.input_value('#modalRoot [name=to]')=='da@x.test'; pg.click('#modalRoot [data-x]'); ok(300); assert not sent
    pg.click(f'[data-tdremind="{late}"]'); pg.wait_for_selector('#modalRoot [name=to]'); pg.click('#modalRoot button.primary'); ok(1300); assert len(sent)==1 and sent[0]['kind']=='reminder', sent
    assert pg.get_attribute('[data-tdopen=late]','aria-expanded')=='true', 'stays open after an action'
    pg.click('[data-tdopen=fu]'); ok(500); pg.click('[data-tdopen=pt]'); ok(500); pg.click('[data-tdopen=draft]'); ok(700)
    if SHOT: pg.screenshot(path=SHOT+'/da.png',full_page=True)
    pg.click(f'[data-tdmove^="a:{f1}:1"]'); ok(1200); pg.click(f'[data-tddone="a:{f2}"]'); ok(1200)
    a={x['id']:x for x in api('GET',f'/activities?contact_id={c}')}; print(a[f1]['due_date'],a[f2]['done']); assert a[f1]['due_date']>=D(0) and a[f1]['done']==0 and a[f2]['done']==1; assert not pg.locator(f'[data-tddone="a:{f1}"],[data-tddone="a:{f2}"]').count()
    pg.click(f'[data-tddone^="p:"]'); ok(1200); assert api('GET',f'/projects/{pr}')['tasks'][0]['done']==1
    pg.click(f'[data-tdpay="{late}"]'); pg.wait_for_selector('#modalRoot [name=amount]'); pg.click('#modalRoot button.primary'); ok(1500); assert api('GET',f'/invoices/{late}')['status']=='paid' and not pg.locator(f'[data-tdpay="{late}"]').count()
    pg.set_viewport_size({'width':390,'height':844}); ok(400); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    if SHOT: pg.screenshot(path=SHOT+'/da_m.png',full_page=True)
    api('DELETE',f'/invoices/{draft}'); print('ERRS',errs); assert not errs
    print('dashboard actions ok'); br.close()
