import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
J="([u,b])=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json())"
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':800}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    for n in ['Zoe Adams','Aaron Zimmer','Maria Lopez','Ben Young','Carla Baker','Dev Patel','Eve Quinn','Finn Ortiz','Gia Nunez','Hal Moore','Ivy King','Jon Hart','Kim Fox','Lee Dunn']:
        f,l=n.split(); pg.evaluate(J,['/contacts',{'first_name':f,'last_name':l,'company':'ZZ Corp' if f=='Zoe' else ''}])
    pg.goto(B+'#/contacts'); pg.wait_for_selector('#main table')
    tb=pg.locator('#main .seg[aria-label=Show] button'); assert tb.first.inner_text()=='People' and 'on' in tb.first.get_attribute('class')
    names=pg.locator('#main table tbody tr .nmc b').all_inner_texts()
    i=names.index('Zoe Adams'); j=names.index('Aaron Zimmer'); assert i<j, names[:5]           # by last name, shown First Last
    assert pg.locator('.azbar').is_visible() and pg.locator('.azbar [data-az="X"]').is_disabled()
    pg.click('.azbar [data-az="Z"]'); pg.wait_for_timeout(800)
    # sort by Email, reload: still sorted
    pg.locator('#main thead th', has_text='Email').click(); pg.wait_for_timeout(200); assert pg.locator('.azbar').is_hidden()
    pg.reload(); pg.wait_for_selector('#main table'); pg.wait_for_timeout(500)
    assert pg.locator('#main thead th', has_text='Email').get_attribute('aria-sort')=='ascending'
    pg.locator('#main thead th', has_text='Email').click(); pg.locator('#main thead th', has_text='Email').click(); pg.wait_for_timeout(200)
    assert pg.locator('#main thead th', has_text='Email').get_attribute('aria-sort')=='none' and pg.locator('.azbar').is_visible()
    pg.reload(); pg.wait_for_selector('#main table'); pg.wait_for_timeout(500); assert pg.locator('#main thead th[aria-sort=ascending]').count()==0
    pg.screenshot(path='/tmp/csort.png')
    print('ERRS', errs); assert not errs
