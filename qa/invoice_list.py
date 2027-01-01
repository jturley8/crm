# Invoices list: a count on each tab, days late, and the row menu (record a payment, remind, duplicate); the credit note box on a sent invoice.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1360,'height':900}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=500: pg.wait_for_timeout(t)
    day=lambda n: pg.evaluate("n=>{const d=new Date(Date.now()+n*864e5);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}",n)
    c=api('POST','/contacts',{'name':'Il Ivy','company':'Ivy Press','country':'US','currency':'USD','email':'ivy@ivy.test'})['id']
    mk=lambda due,st='sent': api('POST','/invoices',{'contact_id':c,'tax_rate':0,'issue_date':day(-40),'due_date':day(due),'status':st,'items':[{'description':'Il work','qty':1,'unit_price':50000}]})['id']
    late,soon,far,draft=mk(-12),mk(3),mk(30),mk(30,'draft')
    api('POST',f'/invoices/{late}/credit-notes',{'items':[{'description':'Goodwill','qty':1,'unit_price':10000}],'reason':'Late start'})
    pg.goto(B+'#/invoices'); pg.wait_for_selector('#stSeg'); ok(700)
    row=lambda i: pg.locator(f'tr[data-href="#/invoice/{i}"]')
    assert '12 days late' in row(late).inner_text() and 'in 3 days' in row(soon).inner_text() and not row(far).locator('.pl').count() and not row(draft).locator('.pl').count()
    allrows=api('GET','/invoices'); n=lambda s: len([x for x in allrows if x['display_status']==s]); tab=lambda s: int(pg.locator(f'#stSeg [data-st="{s}"] .muted').inner_text())
    assert [tab(s) for s in ('draft','sent','overdue','paid')]==[n(s) for s in ('draft','sent','overdue','paid')] and tab('')==len(allrows)
    last=pg.locator('tr[data-href]:has-text("Sent")').last if not pg.locator('tr[data-href]').last.locator('.rowmenu').count() else pg.locator('tr[data-href]').last
    last.locator('.rowmenu summary').click(); ok(200); hit=last.locator('.mi').last.evaluate("e=>{e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.left+8,r.top+r.height/2))}"); assert hit,'the whole menu can be reached on the last row'
    SHOT and pg.screenshot(path=f'{SHOT}/list.png'); last.locator('.rowmenu summary').click(); ok(200)
    reach=lambda w: (pg.locator('tr[data-href]').last.locator('.rowmenu summary').click(),ok(250),pg.locator('tr[data-href]').last.locator('.mi').last.evaluate("e=>{e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.left+8,r.top+r.height/2))}") or sys.exit('menu cut off: '+w),pg.locator('tr[data-href]').last.locator('.rowmenu summary').click())
    pg.set_viewport_size({'width':900,'height':900}); ok(400); reach('narrow'); pg.set_viewport_size({'width':1360,'height':900}); ok(400)
    grid=lambda v: (pg.click('.viewmenu > summary'),pg.click(f'.seg[aria-label=View] button[data-v={v}]'),ok(600)); grid('grid'); reach('spreadsheet'); SHOT and pg.screenshot(path=f'{SHOT}/grid.png'); pg.evaluate('scrollTo(0,0)'); pg.keyboard.press('Escape'); grid('list')
    pg.click('#stSeg [data-st="overdue"]'); ok(800); assert pg.locator('tr[data-href]').count()==n('overdue') and tab('draft')==n('draft'),'counts stay on a tab'
    menu=lambda i,w: (row(i).locator('.rowmenu').evaluate('d=>d.open=true'),row(i).get_by_text(w,exact=True).click(),ok())
    menu(late,'Record payment'); pg.wait_for_selector('#modalRoot .recv'); assert '/invoices' in pg.url; pg.keyboard.press('Escape'); ok(300)
    if pg.locator('#modalRoot .back').count(): pg.locator('#modalRoot button',has_text='Cancel').click()
    menu(late,'Duplicate'); ok(600); assert '#/invoice/' in pg.url and len(api('GET','/invoices'))==len(allrows)+1
    pg.goto(B+f'#/invoice/{late}'); pg.wait_for_selector('.cside'); ok(900); f=pg.locator('.cside .frow').first
    g=f.evaluate("e=>{const a=e.querySelector('a').getBoundingClientRect(),m=e.querySelector('.muted').getBoundingClientRect();return m.left>=a.right+4||m.top>=a.bottom-2}"); assert g,'number and date do not run together'
    f.scroll_into_view_if_needed(); SHOT and pg.screenshot(path=f'{SHOT}/credit.png')
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+'#/invoices'); pg.wait_for_selector('#stSeg'); ok(700); assert pg.evaluate('document.documentElement.scrollWidth')<=390; SHOT and pg.screenshot(path=f'{SHOT}/phone2.png')
    assert not errs,errs; br.close()
print('invoice list OK')
