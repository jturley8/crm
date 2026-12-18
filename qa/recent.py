import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1360,'height':860}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    ids=pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      const c=(await j('/contacts',{name:'Rv Person'})).id; const i=(await j('/invoices',{contact_id:c,items:[{description:'x',qty:1,unit_price:100}]})).id; return [c,i]}""")
    pg.goto(B+f'#/contact/{ids[0]}'); pg.wait_for_timeout(700); pg.goto(B+f'#/invoice/{ids[1]}'); pg.wait_for_timeout(700); pg.goto(B+'#/'); pg.wait_for_timeout(500)
    pg.keyboard.press('Escape'); pg.click('#search'); pg.wait_for_selector('#results:not(.hidden)')
    txt=pg.inner_text('#results'); print(txt.replace('\n',' | ')); assert 'Rv Person' in txt and 'INV-' in txt
    assert txt.index('INV-') < txt.index('Rv Person'), 'newest first'
    pg.locator('#results a').filter(has_text='Rv Person').click(); pg.wait_for_timeout(500); assert pg.url.endswith(f'#/contact/{ids[0]}')
    pg.keyboard.press('Control+k'); pg.wait_for_selector('#cmdk:not(.hidden)'); assert 'Recent' in pg.inner_text('#cmdkList'); pg.keyboard.press('Escape')
    print('ERRS',errs); assert not errs
