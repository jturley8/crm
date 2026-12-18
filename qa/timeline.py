import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':1000}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    cid=pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      const c=(await j('/contacts',{name:'Tl Person',email:'tl@x.example',country:'US'})).id; const i=(await j('/invoices',{contact_id:c,items:[{description:'Work',qty:1,unit_price:90000}]})).id;
      await j('/invoices/'+i+'/status',{status:'sent'}); await j('/invoices/'+i+'/payments',{amount:30000,method:'bank',reference:'tlq-1'});
      await j('/quotes',{contact_id:c,items:[{description:'Next phase',qty:1,unit_price:120000}]}); await j('/activities',{contact_id:c,type:'call',text:'Discussed the next phase'}); return c}""")
    pg.evaluate("localStorage.removeItem('tlFilter')"); pg.goto(B+f'#/contact/{cid}'); pg.wait_for_selector('.tlf'); pg.wait_for_timeout(300)
    vis=lambda k: pg.locator(f'.tl2 > [data-kind={k}]:visible').count()
    print('all money',vis('money'),'notes',vis('notes')); assert vis('money')>=3 and vis('notes')>=1
    pg.click('[data-tlf=money]'); assert vis('notes')==0 and vis('money')>=3
    pg.locator('.tl2 [data-kind=money]').first.scroll_into_view_if_needed(); pg.screenshot(path='/tmp/tl.png', full_page=True)
    pg.click('[data-tlf=notes]'); assert vis('money')==0 and vis('notes')>=1
    pg.reload(); pg.wait_for_selector('.tlf'); assert pg.get_attribute('.tl2','data-f')=='notes', 'filter remembered'
    pg.click('[data-tlf=all]'); pg.locator('.tl2 [data-kind=money] a').first.click(); pg.wait_for_timeout(500); assert '#/invoice/' in pg.url or '#/quote/' in pg.url, pg.url
    print('ERRS',errs); assert not errs
