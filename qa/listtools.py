import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    ctx=b.new_context(viewport={'width':1360,'height':860},accept_downloads=True); pg=ctx.new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.add_init_script("localStorage.setItem('peek','0')"); pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.evaluate("""async()=>{for(const [n,s] of [['Lt Ann','lead'],['Lt Bob','client'],['Lt Cat','lead'],['Lt Dan','client']]) await fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:n,email:n.split(' ')[1].toLowerCase()+'@lt.example',status:s})})}""")
    pg.evaluate("localStorage.setItem('contactsTab','people')")
    pg.goto(B+'#/contacts?tab=people&q=Lt&status=lead'); pg.wait_for_selector('.cpick'); pg.wait_for_timeout(400)
    assert pg.locator('tbody tr').count()==2, pg.locator('tbody tr').count()
    # sort by name descending, then save the view
    th=pg.locator('thead th.sortable').filter(has_text='Name').first; th.click(); th.click(); pg.wait_for_timeout(150)
    pg.click('.viewmenu > summary'); pg.click('.svmenu [data-save]'); pg.fill('#modalRoot input[name=name]','Leads named Lt'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    pg.goto(B+'#/contacts?tab=people'); pg.wait_for_selector('.cpick'); pg.wait_for_timeout(300); assert pg.locator('tbody tr').count()>2
    # the view follows the account: a fresh browser signed in as the same person sees it
    p2=b.new_context(viewport={'width':1360,'height':860}).new_page(); p2.goto(B); p2.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if p2.locator('#login:not(.hidden)').count(): p2.fill('#email','admin'); p2.fill('#pw','testpassword123'); p2.click('#loginBtn')
    p2.wait_for_selector('#shell:not(.hidden)'); p2.evaluate("localStorage.setItem('contactsTab','people')"); p2.goto(B+'#/contacts?tab=people'); p2.wait_for_selector('.svmenu', state='attached'); p2.wait_for_timeout(600)
    p2.click('.viewmenu > summary'); assert p2.locator('.svmenu .svgo').filter(has_text='Leads named Lt').count()==1, 'saved view on another device'; p2.close()
    pg.click('.viewmenu > summary'); pg.click('.svmenu .svgo'); pg.wait_for_timeout(700)
    names=pg.locator('tbody tr td:nth-child(2)').all_inner_texts(); print('after view',pg.url,names)
    assert 'status=lead' in pg.url and len(names)==2 and 'Lt Cat' in names[0], names
    # bulk: tick both, set status client
    pg.check('#cpAll'); assert pg.is_visible('#cbulk'); assert 'selected' in pg.inner_text('#cbulkN')
    with pg.expect_download() as d: pg.click('#cbulk [data-b=csv]')
    path=d.value.path(); txt=open(path,encoding='utf-8-sig').read(); print(txt.splitlines()[0][:40]); assert 'Lt Ann' in txt and 'Lt Cat' in txt
    with pg.expect_download() as d: pg.click('#cbulk [data-b=vcf]')
    v=open(d.value.path()).read(); assert v.count('BEGIN:VCARD')==2
    pg.click('#cbulk [data-b=status]'); pg.select_option('#modalRoot select[name=status]','client'); pg.click('#modalRoot button:has-text("Set status")'); pg.wait_for_timeout(900)
    st=pg.evaluate("fetch('/api/contacts').then(r=>r.json()).then(a=>a.filter(c=>c.name.startsWith('Lt ')).map(c=>c.status).join(','))"); print('statuses',st); assert st=='client,client,client,client', st
    # a tick does not open the person
    pg.goto(B+'#/contacts?tab=people&q=Lt'); pg.wait_for_selector('.cpick'); pg.locator('.cpick').first.click(); pg.wait_for_timeout(300); assert '#/contacts' in pg.url
    # keyboard: j j Enter opens the second row
    pg.click('#main h1'); pg.keyboard.press('j'); pg.keyboard.press('j'); assert pg.locator('tr.kbsel').count()==1
    href=pg.get_attribute('tr.kbsel','data-href'); pg.keyboard.press('x'); assert pg.is_checked('tr.kbsel .cpick')
    pg.keyboard.press('Enter'); pg.wait_for_timeout(500); assert pg.url.endswith(href), (pg.url, href)
    # grid with tick boxes
    pg.evaluate("localStorage.setItem('view:contacts:people','grid')"); pg.goto(B+'#/contacts?tab=people&q=Lt'); pg.wait_for_selector('table.sheetgrid .cpick'); pg.screenshot(path='/tmp/lt_grid.png')
    # edit in place in Grid: phone, then status, then Escape cancels
    row=pg.locator('table.sheetgrid tbody tr').filter(has_text='Lt Ann'); ci=lambda n: [t.strip() for t in pg.locator('table.sheetgrid thead th').all_inner_texts()].index(n)
    cell=row.locator('td').nth(ci('Phone')); cell.dblclick(); pg.fill('table.sheetgrid .ined','(415) 555-2671'); pg.keyboard.press('Enter'); pg.wait_for_timeout(700)
    print('phone cell',cell.inner_text()); assert '+1 415 555 2671' in cell.inner_text(); assert '#/contacts' in pg.url, 'double-click did not open the person'
    sc=row.locator('td').nth(ci('Status')); sc.dblclick(); pg.select_option('table.sheetgrid select.ined','lead'); pg.wait_for_timeout(700); assert 'lead' in sc.inner_text().lower()
    ec=row.locator('td').nth(ci('Email')); old=ec.inner_text(); ec.dblclick(); pg.fill('table.sheetgrid .ined','x@y.z'); pg.keyboard.press('Escape'); pg.wait_for_timeout(300); assert ec.inner_text()==old
    ec.dblclick(); pg.fill('table.sheetgrid .ined','not an email'); pg.keyboard.press('Enter'); pg.wait_for_timeout(600); assert ec.inner_text()==old, 'invalid email refused'
    pg.wait_for_timeout(300); row.locator('td').nth(ci('Country')).click(); pg.wait_for_timeout(500); assert '#/contact/' in pg.url, 'a single click on an ordinary cell still opens the person'
    # bulk on leads (list), projects (list) and expenses
    pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      for(const n of ['Bk One','Bk Two']) await j('/deals',{lead_name:n}); const c=(await j('/contacts',{name:'Bk Client'})).id;
      for(const n of ['Bk P1','Bk P2']) await j('/projects',{contact_id:c,name:n}); for(const v of ['Bk V1','Bk V2']) await j('/expenses',{vendor:v,amount:1234});}""")
    pg.evaluate("localStorage.setItem('leadView','list')"); pg.goto(B+'#/leads'); pg.wait_for_selector('#leadBody .cpick'); pg.fill('#q','Bk'); pg.wait_for_timeout(500)
    pg.check('#cpAll'); pg.click('#cbulk [data-b=stage]'); pg.select_option('#modalRoot select[name=stage]','meeting'); pg.click('#modalRoot button:has-text("Move")'); pg.wait_for_timeout(900)
    st=pg.evaluate("fetch('/api/deals').then(r=>r.json()).then(a=>a.filter(d=>d.title.startsWith('Bk ')).map(d=>d.stage).sort().join(','))"); print('lead stages',st); assert st=='meeting,meeting', st
    pg.evaluate("localStorage.setItem('projView','list')"); pg.goto(B+'#/projects'); pg.wait_for_selector('.cpick'); pg.wait_for_timeout(300)
    for r in pg.locator('tbody tr').filter(has_text='Bk P').all(): r.locator('.cpick').check()
    pg.click('#cbulk [data-b=pstatus]'); pg.select_option('#modalRoot select[name=status]','done'); pg.click('#modalRoot button:has-text("Set status")'); pg.wait_for_timeout(900)
    st=pg.evaluate("fetch('/api/projects').then(r=>r.json()).then(a=>a.filter(p=>p.name.startsWith('Bk P')).map(p=>p.status).join(','))"); print('project statuses',st); assert st=='done,done', st
    pg.evaluate("localStorage.setItem('view:expenses','list')"); pg.goto(B+'#/expenses'); pg.wait_for_selector('.cpick'); pg.wait_for_timeout(300)
    for r in pg.locator('tbody tr').filter(has_text='Bk V').all(): r.locator('.cpick').check()
    pg.click('#cbulk [data-b=category]'); pg.fill('#modalRoot input[name=category]','Travel'); pg.keyboard.press('Enter'); pg.wait_for_timeout(900)
    st=pg.evaluate("fetch('/api/expenses').then(r=>r.json()).then(a=>a.filter(e=>String(e.vendor).startsWith('Bk V')).map(e=>e.category).join(','))"); print('expense categories',st); assert st=='Travel,Travel', st
    pg.locator('tbody tr').filter(has_text='Bk V').first.locator('.cpick').check(); pg.click('#cbulk [data-b=delete]'); pg.click('#modalRoot button:has-text("Confirm")'); pg.wait_for_timeout(900)
    assert pg.evaluate("fetch('/api/expenses').then(r=>r.json()).then(a=>a.filter(e=>String(e.vendor).startsWith('Bk V')).length)")==1
    print('ERRS',errs); assert not errs
