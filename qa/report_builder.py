import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    # seed: two clients, three invoices
    js="""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      const a=(await j('/contacts',{name:'Rb Alpha',country:'US'})).id,c=(await j('/contacts',{name:'Rb Beta',country:'GB'})).id;
      for(const [id,n] of [[a,100],[a,250],[c,400]]) await j('/invoices',{contact_id:id,items:[{description:'x',qty:1,unit_price:n*100}]}); return 1}"""
    pg.evaluate(js)
    pg.goto(B+'#/reports'); pg.wait_for_selector('text=Build an invoice report'); pg.click('text=Build an invoice report')
    pg.wait_for_selector('#rbOut table'); n0=pg.locator('#rbOut tbody tr').count(); print('rows',n0); assert n0>=3
    pg.select_option('#rbGroup','client'); pg.wait_for_selector('.rbrow'); pg.wait_for_timeout(300)
    print('bars',pg.locator('.rbrow').count()); assert pg.locator('.rbrow').count()>=1
    pg.screenshot(path='/tmp/rb1.png')
    # save, reload, load it back
    pg.click('#rbSave'); pg.fill('.modal input, #modalRoot input','Beta by client'); pg.keyboard.press('Enter'); pg.wait_for_selector('#rbDel:not(.hidden)')
    pg.reload(); pg.wait_for_selector('#rbOut table'); assert pg.input_value('#rbGroup')=='client'; print('saved ok', pg.url)
    pg.click('#rbAddSched'); pg.wait_for_selector('text=How often'); assert pg.locator('[name=recipients]').count()==1; pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    pg.click('#rbDel'); pg.click('text=Confirm'); pg.wait_for_timeout(600); assert 'id=' not in pg.url
    # mobile width
    pg.set_viewport_size({'width':390,'height':780}); pg.wait_for_timeout(300); pg.screenshot(path='/tmp/rb2.png')
    assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth+2"), 'page scrolls sideways on a phone'
    print('ERRS',errs); assert not errs
