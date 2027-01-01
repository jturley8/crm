# A sent invoice opens as the finished document; the form is behind Edit, Cancel changes nothing, Save keeps the old version. Drafts still open as the form.
import sys,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
    c=api('POST','/contacts',{'name':'Doc Client','country':'US'})['id']
    mk=lambda st: api('POST','/invoices',{'contact_id':c,'status':st,'tax_rate':0,'issue_date':D(-40),'due_date':D(-10),'items':[{'description':'Security review','qty':1,'unit_price':90000}]})['id']
    i,d=mk('sent'),mk('draft'); ok=lambda: pg.wait_for_timeout(900)
    pg.goto(B+f'#/invoice/{i}'); pg.wait_for_selector('#docFrame'); ok()
    f=pg.frame_locator('#docFrame'); assert 'Security review' in f.locator('body').inner_text() and not pg.locator('#rows').count()
    fit=pg.evaluate("(()=>{const f=document.querySelector('#docFrame');return [f.clientHeight,f.contentDocument.documentElement.scrollHeight]})()"); print('fit',fit); assert abs(fit[0]-fit[1])<3, 'the whole invoice shows without its own scrollbar'
    assert '$900.00' in pg.inner_text('.glance') and 'days late' in pg.inner_text('.glance')
    pg.click('#edit'); pg.wait_for_selector('#rows .d'); assert pg.locator('.editnote').count(); pg.fill('#rows .p','1000'); ok(); pg.click('#cancelEdit'); pg.click('#modalRoot button:has-text("Discard")'); pg.wait_for_selector('#docFrame'); ok()
    assert api('GET',f'/invoices/{i}')['total']==90000, 'Cancel must not save'
    pg.click('#edit'); pg.wait_for_selector('#rows .d'); pg.fill('#rows .p','950'); pg.click('#save'); pg.wait_for_selector('#modalRoot .modal'); pg.locator('#modalRoot button:not(.primary)').last.click(); pg.wait_for_selector('#docFrame'); ok()
    v=api('GET',f'/invoices/{i}'); assert v['total']==95000 and len(v['revisions'])==1, v['total']; assert '$950.00' in pg.inner_text('.glance') and '$950.00' in pg.frame_locator('#docFrame').locator('body').inner_text()
    pg.click('#privEdit'); pg.fill('#modalRoot .rte-ed','Waiting on sign-off'); pg.click('#modalRoot button.primary'); ok(); assert 'Waiting on sign-off' in pg.inner_text('.cside'); assert len(api('GET',f'/invoices/{i}')['revisions'])==1, 'a private note is not a change to the invoice'
    pg.click('#pay'); pg.wait_for_selector('#modalRoot [name=amount]'); pg.click('#modalRoot button.primary'); ok(); assert 'Nothing' in pg.inner_text('.glance'), pg.inner_text('.glance')
    pg.goto(B+f'#/invoice/{d}'); pg.wait_for_selector('#rows .d'); assert pg.locator('#sendNow').count() and not pg.locator('#docFrame').count()
    pg.set_viewport_size({'width':390,'height':800}); pg.goto(B+f'#/invoice/{i}'); pg.wait_for_selector('#docFrame'); ok(); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    api('DELETE',f'/invoices/{d}'); print('ERRS',errs); assert not errs
    print('invoice document ok'); br.close()
