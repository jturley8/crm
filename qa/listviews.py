import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':860}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.add_init_script("localStorage.setItem('peek','0')"); pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      for(let i=0;i<12;i++){const c=(await j('/contacts',{name:'Lv Client '+i+' with a fairly long name',company:'Company number '+i+' Limited',email:'lv'+i+'@example.com',country:i%2?'GB':'US'})).id; await j('/invoices',{contact_id:c,items:[{description:'Work',qty:1,unit_price:(i+1)*12345}]});}}""")
    rowh=lambda: pg.evaluate("(()=>{const r=document.querySelector('#main tbody tr');return r?r.getBoundingClientRect().height:0})()")
    pg.goto(B+'#/invoices'); pg.wait_for_selector('#main tbody tr'); pg.wait_for_timeout(300)
    hs={}
    for d in ('compact','standard','cozy'):
        pg.click('.viewmenu > summary'); pg.check(f'.denspick input[value={d}]'); pg.wait_for_timeout(150); hs[d]=rowh(); pg.keyboard.press('Escape'); pg.click('#main h1')
    print('row heights',hs); assert hs['compact']<hs['standard']<hs['cozy'], hs
    pg.screenshot(path='/tmp/lv_cozy.png')
    pg.click('.viewmenu > summary'); pg.check('.denspick input[value=compact]'); pg.click('#main h1')
    pg.click('.viewmenu > summary'); pg.click('.seg[aria-label=View] button[data-v=grid]'); pg.wait_for_selector('.gridwrap table.sheetgrid'); pg.wait_for_timeout(300)
    pg.screenshot(path='/tmp/lv_grid.png')
    th=pg.locator('table.sheetgrid thead th').nth(1); w0=th.bounding_box()['width']; h=pg.locator('table.sheetgrid thead th').nth(1).locator('.gres'); bb=h.bounding_box()
    pg.mouse.move(bb['x']+3,bb['y']+10); pg.mouse.down(); pg.mouse.move(bb['x']+123,bb['y']+10,steps=6); pg.mouse.up(); pg.wait_for_timeout(200)
    w1=th.bounding_box()['width']; print('widths',w0,w1); assert w1>w0+80
    pg.reload(); pg.wait_for_selector('table.sheetgrid'); pg.wait_for_timeout(300); w2=pg.locator('table.sheetgrid thead th').nth(1).bounding_box()['width']; assert abs(w2-w1)<3, (w1,w2)
    assert 'dens-compact' in pg.get_attribute('#main','class'), 'density remembered'
    # sorting still works in grid; first column stays put when scrolled sideways
    pg.locator('table.sheetgrid thead th').nth(1).click(); pg.wait_for_timeout(150)
    cell=lambda: pg.locator('table.sheetgrid tbody tr').first.locator('td').nth(1).bounding_box()['x']
    pg.evaluate("document.querySelector('.gridwrap').style.maxWidth='600px'"); pg.wait_for_timeout(100)
    x0=cell(); pg.evaluate("document.querySelector('.gridwrap').scrollLeft=400"); pg.wait_for_timeout(100)
    x1=cell(); print('number col x',x0,x1); assert abs(x0-x1)<2, 'invoice number stays pinned'
    pg.locator('table.sheetgrid tbody tr').first.click(); pg.wait_for_timeout(500); assert '#/invoice/' in pg.url, pg.url
    for page in ('contacts','quotes','time','expenses','products'):
        pg.goto(B+'#/'+page); pg.wait_for_timeout(600)
        if pg.locator('.seg[aria-label=View] button[data-v=grid]').count(): pg.click('.viewmenu > summary'); pg.click('.seg[aria-label=View] button[data-v=grid]'); pg.wait_for_timeout(400)
    pg.goto(B+'#/contacts'); pg.wait_for_selector('table.sheetgrid'); pg.screenshot(path='/tmp/lv_contacts.png')
    print('ERRS',errs); assert not errs
