import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    pg.evaluate("""async()=>{for(const [n,c] of [['Aardvark First','US'],['Zed Pick','GB']]) await fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:n,country:c,status:'client'})})}""")
    for kind in ('invoice','quote'):
        pg.goto(B+f'#/{kind}/new'); pg.wait_for_selector('#pcq'); assert pg.locator('input.d').count()==0, 'no editor until a client is chosen'
        pg.fill('#pcq','pick'); pg.wait_for_timeout(150); vis=[a for a in pg.locator('#pclist a').all() if a.is_visible()]; print([v.inner_text().split(chr(10))[0] for v in vis]); assert any('Zed Pick' in v.inner_text() for v in vis)
        pg.fill('#pcq','zed pick'); pg.wait_for_timeout(150); vis=[a for a in pg.locator('#pclist a').all() if a.is_visible()]; assert len(vis)==1 and 'Zed Pick' in vis[0].inner_text()
        pg.keyboard.press('Enter'); pg.wait_for_selector('input.d'); pg.wait_for_timeout(300)
        sel=pg.locator('#f_contact option:checked').inner_text(); print(kind, sel, pg.input_value('#f_cur')); assert 'Zed Pick' in sel and pg.input_value('#f_cur')=='GBP'
    # once someone has been billed, they come first next time; arrow keys move the highlight
    zid=pg.evaluate("fetch('/api/contacts').then(r=>r.json()).then(a=>a.find(c=>c.name==='Zed Pick').id)")
    pg.evaluate(f"fetch('/api/invoices',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{contact_id:{zid},items:[{{description:'x',qty:1,unit_price:100}}]}})}})"); pg.wait_for_timeout(300)
    pg.goto(B+'#/invoice/new'); pg.wait_for_selector('#pcq'); pg.wait_for_timeout(200)
    first=pg.locator('#pclist a').first.inner_text(); print('first before typing:',first.split(chr(10))[0]); assert 'Zed Pick' in first and pg.locator('.pcg').first.inner_text()=='Recent'
    pg.keyboard.press('ArrowDown'); pg.keyboard.press('ArrowDown'); h=pg.locator('#pclist a.on').get_attribute('href'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300); assert pg.url.endswith(h), (pg.url,h)
    cid=pg.evaluate("fetch('/api/contacts').then(r=>r.json()).then(a=>a.find(c=>c.name==='Aardvark First').id)")
    pg.goto(B+f'#/invoice/new?contact={cid}')
    for _ in range(40):   # from a contact: straight to the editor, for that person
        if 'Aardvark' in (pg.evaluate("(document.querySelector('#f_contact option:checked')||{}).textContent||''")): break
        pg.wait_for_timeout(200)
    else: raise AssertionError('from a contact: straight to the editor')
    print('ERRS',errs); assert not errs
