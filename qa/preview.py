import sys, time
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
def until(pg, js, t=8):
    end=time.time()+t
    while time.time()<end:
        if pg.evaluate(js): return True
        pg.wait_for_timeout(150)
    raise AssertionError('timed out: '+js)
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    cid=pg.evaluate("fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Preview Client',country:'US'})}).then(r=>r.json()).then(j=>j.id)")
    # a new invoice: Preview saves it as a draft and opens the preview
    pg.goto(B+f'#/invoice/new?contact={cid}'); pg.wait_for_selector('input.d'); pg.wait_for_timeout(400)
    pg.locator('input.d').first.fill('Preview line'); pg.locator('input.p').first.fill('99'); pg.click('#preview')
    pg.wait_for_selector('#modalRoot .pv iframe'); until(pg, "/^#\\/invoice\\/\\d+$/.test(location.hash)")
    iid=int(pg.evaluate("location.hash.split('/')[2]")); src=pg.get_attribute('#modalRoot .pv iframe','src'); print(iid, src)
    assert src==f'/api/invoices/{iid}/pdf'
    until(pg, "(()=>{const f=document.querySelector('#modalRoot .pv iframe');try{return f.contentDocument && f.contentDocument.readyState==='complete'}catch(e){return true}})()")
    pg.click('#modalRoot [data-pv=page]'); src=pg.get_attribute('#modalRoot .pv iframe','src'); print(src); assert src.startswith('/pay/')
    fr=pg.frame_locator('#modalRoot .pv iframe'); fr.locator('body').wait_for(); txt=fr.locator('body').inner_text(); print(txt[:120].replace('\n',' | ')); assert 'Preview line' in txt
    pg.screenshot(path='/tmp/preview.png')
    inv=pg.evaluate(f"fetch('/api/invoices/{iid}').then(r=>r.json())"); assert inv['status']=='draft', 'previewing does not send'
    acts=pg.evaluate(f"fetch('/api/invoices/{iid}').then(r=>r.json()).then(j=>JSON.stringify(j.activity||j.events||[]))"); assert 'viewed' not in acts.lower(), acts
    pg.keyboard.press('Escape'); until(pg, "!document.querySelector('#modalRoot .pv')")
    # existing draft: top-bar Preview, then Send from the preview starts the send flow
    pg.click('#preview'); pg.wait_for_selector('#modalRoot .pv #pvSend'); pg.click('#pvSend'); until(pg, "!document.querySelector('#modalRoot .pv') && !!document.querySelector('#modalRoot .back')")
    print('send flow opened:', pg.inner_text('#modalRoot .back')[:60].replace('\n',' '))
    pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    # quotes too
    pg.goto(B+f'#/quote/new?contact={cid}'); pg.wait_for_selector('input.d'); pg.wait_for_timeout(400)
    pg.locator('input.d').first.fill('Quote line'); pg.locator('input.p').first.fill('50'); pg.click('#preview')
    pg.wait_for_selector('#modalRoot .pv iframe'); src=pg.get_attribute('#modalRoot .pv iframe','src'); print(src); assert '/api/quotes/' in src
    pg.click('#modalRoot [data-pv=page]'); fr=pg.frame_locator('#modalRoot .pv iframe'); fr.locator('body').wait_for(); assert 'Quote line' in fr.locator('body').inner_text()
    print('ERRS',errs); assert not errs
