# Client page: the strip shows what is owed, unbilled, last contact and next step, and each link does its job.
import json,sys,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
    c=api('POST','/contacts',{'name':'Strip Client','email':'strip@x.test','phone':'+13105550142','country':'US'})['id']
    pr=api('POST','/projects',{'contact_id':c,'name':'Strip project','rate':10000})['id']; api('POST','/time_entries',{'project_id':pr,'hours':2,'rate':10000,'date':D(-1)})
    i=api('POST','/invoices',{'contact_id':c,'status':'sent','tax_rate':0,'issue_date':D(-40),'due_date':D(-10),'items':[{'description':'W','qty':1,'unit_price':50000}]})['id']
    api('POST','/activities',{'contact_id':c,'type':'call','date':D(-3),'text':'Talked about the move'})
    pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('.glance'); pg.wait_for_timeout(500)
    t=pg.inner_text('.glance'); print(t.replace('\n',' | ')); assert all(x in t for x in ['$500.00','days late','Chase','$200.00','Strip project','Talked about the move','Not set']), t
    pg.click('[data-gnext]'); pg.wait_for_timeout(300); assert pg.evaluate("document.activeElement.matches('.composer .rte-ed')"); pg.keyboard.type('Confirm the order'); pg.click('form.composer button.primary'); pg.wait_for_timeout(900)
    assert 'Confirm the order' in pg.inner_text('.glance'); pg.click('[data-gdone]'); pg.wait_for_timeout(900); assert 'Not set' in pg.inner_text('.glance')
    pg.click('.glance a:has-text("Bill it")'); pg.wait_for_timeout(700); assert pg.url.endswith(f'#/project/{pr}'), pg.url
    pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('.glance'); pg.click('.glance a:has-text("Chase")'); pg.wait_for_timeout(900); assert pg.url.endswith(f'#/invoice/{i}'), pg.url
    pg.set_viewport_size({'width':390,'height':800}); pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('.glance'); pg.wait_for_timeout(500)
    assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    api('DELETE',f'/invoices/{i}'); print('ERRS',errs); assert not errs
    print('client page ok'); br.close()
