# Recurring invoices with several lines, undo and Recently deleted, one list of follow-ups, expense and lead forms, and the report's months.
import sys,os,datetime,re
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1360,'height':850}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1000); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat(); ok=lambda t=700: pg.wait_for_timeout(t); go=lambda h:(pg.goto(B+'#/help'),ok(200),pg.goto(B+h),ok(900))
    shot=lambda n: SHOT and pg.screenshot(path=f'{SHOT}/{n}.png')
    fits=lambda: pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    c=api('POST','/contacts',{'name':'Ru Dana','company':'Ru <b>Co','country':'US','email':'ru@x.test'})['id']
    # a recurring invoice with two lines
    go('#/recurring'); pg.click('#new'); pg.fill('#pcq','Ru Dana'); ok(200); pg.keyboard.press('Enter'); pg.wait_for_selector('#recForm'); ok(300)
    pg.fill('#rows .d','Managed support, {month}'); pg.fill('#rows .p','150'); pg.click('#addrow'); ok(200); pg.locator('#rows .d').nth(1).fill('Backup'); pg.locator('#rows .p').nth(1).fill('25'); ok(200)
    assert '$175.00' in pg.inner_text('#totals'); assert 'check and send' in pg.inner_text('#sendnote'); pg.select_option('#f_send','1'); assert 'ru@x.test' in pg.inner_text('#sendnote'); pg.select_option('#f_send','0'); pg.fill('#f_next',D(0)); shot('rec-new')
    pg.click('#recCancel'); pg.wait_for_selector('#modalRoot .modal'); pg.click('#modalRoot [data-x]'); ok(200); pg.click('#save'); pg.wait_for_url('**#/recurring'); ok(); row=pg.locator('#main tbody tr',has_text='Ru <b>Co'); assert 'and 1 more line' in row.inner_text() and '$175.00' in row.inner_text() and 'Every month' in row.inner_text(); shot('rec-list')
    pg.evaluate("document.querySelectorAll('.tabrow details,.bar details').forEach(d=>d.open=true)"); pg.locator('#run').click(); ok(900)
    inv=[i for i in api('GET','/invoices') if i['contact_id']==c]; assert len(inv)==1 and inv[0]['status']=='draft' and inv[0]['subtotal']==17500; v=api('GET',f"/invoices/{inv[0]['id']}"); assert datetime.date.today().strftime('%B %Y') in v['items'][0]['description'],v['items']
    # repeat an invoice from its own menu; the next date is in the future
    go(f"#/invoice/{inv[0]['id']}"); pg.evaluate("document.querySelectorAll('.rechead details').forEach(d=>d.open=true)"); pg.click('text=Repeat this invoice'); pg.wait_for_selector('#recForm'); ok(400); assert pg.locator('#rows tr').count()==2 and pg.input_value('#f_next')>D(0)
    # delete and undo
    rid=[r for r in api('GET','/recurring') if r['contact_id']==c][0]['id']; go('#/recurring'); row=pg.locator('#main tbody tr',has_text='Ru <b>Co'); row.locator('details summary').click() if row.locator('details').count() else None; row.locator('[data-del]').click() if row.locator('[data-del]:visible').count() else pg.locator(f'[data-del="{rid}"]').evaluate('b=>b.click()')
    pg.wait_for_selector('#modalRoot .modal'); pg.click('#modalRoot .primary'); pg.wait_for_selector('#toast .undo'); assert not [r for r in api('GET','/recurring') if r['id']==rid]; shot('undo'); pg.click('#toast .undo'); ok(900); assert [r for r in api('GET','/recurring') if r['id']==rid]
    # Recently deleted: a person with notes comes back
    d=api('POST','/contacts',{'name':'Gone Gwen','country':'US'})['id']; api('POST','/activities',{'contact_id':d,'text':'Likes tea'}); go(f'#/contact/{d}'); pg.evaluate("document.querySelector('#delc').click()"); pg.wait_for_selector('#modalRoot .modal'); pg.click('#modalRoot .primary'); ok(1200); assert pg.locator('#toast .undo').count()
    go('#/deleted'); shot('deleted'); r=pg.locator('#main tbody tr',has_text='Gone Gwen'); assert 'Person' in r.inner_text() and '1 linked record' in r.inner_text(),r.inner_text(); b=r.locator('[data-back]'); b.click() if b.is_visible() else b.evaluate('x=>x.click()'); ok(1000); assert pg.url.endswith(f'#/contact/{d}') and 'Likes tea' in pg.inner_text('#main')
    # one list, one count
    pj=api('POST','/projects',{'contact_id':c,'name':'Ru job'})['id']; api('POST',f'/projects/{pj}/tasks',{'title':'Ru late task','due_date':D(-2)}); api('POST','/activities',{'contact_id':c,'text':'Ru call','due_date':D(0)})
    go('#/tasks'); n=api('GET','/nav/badges')['tasks']; rows=api('GET','/tasks')['rows']; assert n==len([x for x in rows if x['bucket'] in ('overdue','today')]); tab=lambda t:int(pg.locator(f'.ptabs [data-tab={t}] .muted').inner_text()); assert tab('overdue')+tab('today')==n and tab('all')==len(rows); shot('follow')
    pg.locator('.task.fu',has_text='Ru late task').locator('input').check(); ok(900); assert 'Ru late task' not in pg.inner_text('#main'); pg.click('.seg [data-f=done]'); ok(900); assert 'Ru late task' in pg.inner_text('#main')
    # expense: mileage boxes only for mileage, and a receipt straight away
    go('#/expenses'); pg.click('#new'); pg.wait_for_selector('form.formpage'); assert pg.locator('[name=miles]').is_hidden() and pg.locator('[name=receipts]').is_visible(); pg.fill('[name=vendor]','Ru Shop'); pg.fill('[name=amount]','12.50'); pg.set_input_files('[name=receipts]',{'name':'r.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.4'}); shot('expense'); pg.click('form.formpage button.primary >> nth=0'); ok(1300)
    e=[x for x in api('GET','/expenses') if x['vendor']=='Ru Shop'][0]; assert e['amount']==1250 and e['files']==1
    pg.click('#new'); pg.wait_for_selector('form.formpage'); pg.select_option('[name=what]','mileage'); assert pg.locator('[name=miles]').is_visible() and pg.locator('[name=receipts]').is_hidden(); pg.fill('[name=miles]','10'); pg.fill('[name=mile_rate]','0.70'); pg.keyboard.press('Tab'); ok(200); assert pg.input_value('[name=amount]')=='7.00'; pg.click('form.formpage [data-x]'); pg.wait_for_selector('#modalRoot .modal'); pg.click('#modalRoot .primary'); ok()
    # lead: phone and email once each, and more if wanted
    go('#/leads'); pg.click('#newLead'); pg.wait_for_selector('form.formpage'); assert pg.locator('.mgroup[data-kind=email] .mv').count()==1 and pg.locator('.mgroup[data-kind=phone] .mv').count()==1 and not pg.locator('[name=lead_email]').count(); shot('lead')
    pg.fill('[name=title]','Ru lead'); pg.fill('.mgroup[data-kind=email] .mv','one@ru.test'); pg.click('[data-addm=email]'); pg.locator('.mgroup[data-kind=email] .mv').nth(1).fill('two@ru.test'); pg.click('form.formpage button.primary >> nth=0'); ok(1300); t=pg.inner_text('#main'); assert 'one@ru.test' in t and 'two@ru.test' in t
    # reports
    go('#/reports'); assert pg.input_value('#yr')=='' and pg.locator('[data-bar]').count()==12 and re.search(r'Jan|Feb',pg.inner_text('.bars')); pg.locator('[data-bar]').last.click(); assert str(datetime.date.today().year) in pg.inner_text('#barSay'); shot('reports')
    pg.select_option('#yr',str(datetime.date.today().year-1)); ok(900); assert f'year={datetime.date.today().year-1}' in pg.url
    pg.set_viewport_size({'width':390,'height':844})
    for h in ('recurring','recurring/new?contact=%d'%c,'deleted','tasks','reports','expenses'): go('#/'+h); assert fits(),h; shot('m-'+h.split('?')[0].replace('/','-'))
    print('ERRS:',errs); assert not errs; print('ok repeat and undo')
