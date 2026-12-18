import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':860}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.evaluate("""async()=>{for(const n of ['Alpha Architects','Beta Law'])await fetch('/api/prospects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({org_name:n,city:'Santa Monica',email:n.split(' ')[0].toLowerCase()+'@example.com'})})}""")
    pg.goto(B+'#/prospects'); pg.wait_for_selector('#main tbody tr'); pg.wait_for_timeout(300)
    for v in ('grid','cards','list'):
        pg.click('.viewmenu > summary'); pg.click(f'.seg[aria-label=View] button[data-v={v}]'); pg.wait_for_timeout(400)
        n=pg.locator('#main .vcard').count() if v=='cards' else pg.locator('#main tbody tr').count()
        print(v,n); assert n>=2
    pg.click('.viewmenu > summary'); pg.click('.seg[aria-label=View] button[data-v=cards]'); pg.wait_for_selector('#main .vcard')
    pg.fill('#q','alpha'); pg.wait_for_timeout(200)
    vis=pg.locator('#main .vcard:not(.hidden)').count(); print('search',vis); assert vis==1
    pg.click('.viewmenu > summary'); pg.click('.seg[aria-label=View] button[data-v=list]')
    pg.wait_for_selector('.denspick', state='attached'); assert pg.locator('.denspick').count()==1
    pg.goto(B+'#/prospects'); pg.wait_for_selector('#pTable .cpick'); pg.check('#cpAll'); pg.wait_for_selector('#cbulk:not(.hidden)')
    print('bulk', pg.inner_text('#cbulkN')); assert pg.inner_text('#cbulkN').endswith('selected')
    pg.click('#cbulk [data-b=prstatus]'); pg.select_option('.modal select[name=status]','contacted'); pg.click('.modal button.primary'); pg.wait_for_timeout(800)
    assert pg.locator('#pTable tbody tr', has_text='Contacted').count()>=2
    pg.goto(B+'#/prospects'); pg.wait_for_selector('#pTable tbody tr'); pg.click('#pTable tbody tr td:nth-child(2)'); pg.wait_for_selector('#pNote')
    assert '#/prospect/' in pg.url
    pg.fill('#pNote input[name=text]','Rang the office'); pg.click('#pNote button'); pg.wait_for_selector('.pnote')
    assert 'Rang the office' in pg.inner_text('#main'); print('detail ok')
    for pgname in ('credits','recurring','leads'):
        pg.goto(B+'#/'+pgname); pg.wait_for_timeout(600)
        pg.evaluate("document.querySelector('.seg [data-v=list]')?.click()"); pg.wait_for_timeout(400)
        print(pgname,'density',pg.locator('.denspick').count()); assert pg.locator('.denspick').count()==1,pgname
    print('errors',errs); assert not errs; b.close()
