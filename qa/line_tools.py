# Lines on invoices and quotes: move, date, headings with subtotals; PO number; the before-due reminder setting.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1360,'height':1000}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=500: pg.wait_for_timeout(t)
    shot=lambda n: SHOT and pg.screenshot(path=f'{SHOT}/{n}.png')
    descs=lambda: pg.evaluate("[...document.querySelectorAll('#rows .d')].map(x=>x.value)")
    c=api('POST','/contacts',{'name':'Lt Lena','company':'Lena Studio','country':'US','currency':'USD'})['id']
    items=[{'description':'Reset MFA','qty':1,'unit_price':15000,'line_date':'2026-12-02'},{'description':'New laptop setup','qty':2,'unit_price':15000,'line_date':'2026-12-09','details':'Two MacBooks'},{'description':'SharePoint move','qty':1,'unit_price':90000}]
    for kind in ('invoice','quote'):
        d=api('POST',f'/{kind}s',{'contact_id':c,'tax_rate':0,'items':items})['id']; pg.goto(B+f'#/{kind}/{d}'); pg.wait_for_selector('#rows .d'); ok()
        assert pg.locator('#rows .dt:visible').count()==2 and pg.locator('[data-reveal=dt]:visible').count()==1
        assert pg.locator('[data-up]').first.is_disabled() and pg.locator('[data-down]').last.is_disabled()
        pg.locator('[data-down]').first.click(); ok(200); assert descs()==['New laptop setup','Reset MFA','SharePoint move'],descs()
        assert pg.evaluate("document.activeElement.dataset.down")=='1','focus follows the line'
        pg.keyboard.press('Enter'); ok(200); assert descs()[2]=='Reset MFA'; pg.locator('[data-up]').nth(2).click(); pg.locator('[data-up]').nth(1).click(); ok(200); assert descs()[0]=='Reset MFA'
        pg.click('#addhead'); ok(200); assert pg.evaluate("document.activeElement.classList.contains('hd')"); pg.keyboard.type('Support')
        i=descs().index('Support'); assert i==3
        for k in (3,2,1): pg.locator('#rows tr').nth(k).locator('[data-up]').click(); ok(120)
        assert descs()[0]=='Support',descs()
        pg.click('#addhead'); ok(200); pg.keyboard.type('Projects'); n=descs().index('Projects'); pg.locator('#rows tr').nth(n).locator('[data-up]').click(); ok(200)
        print(kind,descs()); pg.locator('#rows tr').last.locator('[data-rm]').click(); ok(200)
        assert descs()==['Support','Reset MFA','New laptop setup','Projects','SharePoint move'],descs()
        am=pg.locator('#rows td.a').all_inner_texts(); assert '450.00' in am[0] and '900.00' in am[3],am
        assert '1,350.00' in pg.inner_text('#totals')
        pg.locator('[data-reveal=dt]:visible').click(); pg.locator('#rows .dt').nth(2).fill('2026-12-15')
        if kind=='invoice': pg.fill('#f_po','PO-4471')
        pg.evaluate('scrollTo(0,0)'); shot(f'{kind}-edit'); pg.click('#save'); ok(900); r=api('GET',f'/{kind}s/{d}')
        assert [x['kind'] for x in r['items']]==['section','','','section',''] and r['items'][4]['line_date']=='2026-12-15' and r['total']==135000,r['items']
        pg2=br.new_context(viewport={'width':1100,'height':1000}).new_page(); api('POST',f'/{kind}s/{d}/status',{'status':'sent'}); pg2.goto(B+('pay/' if kind=='invoice' else 'quote/')+r['token']); t=pg2.inner_text('body')
        assert 'Support subtotal' in t and 'Dec 15, 2026' in t and ('PO-4471' in t or kind=='quote'),t
        if SHOT: pg2.screenshot(path=f'{SHOT}/{kind}-client.png',full_page=True)
        pdf=pg.evaluate("async u=>[...new Uint8Array(await (await fetch(u)).arrayBuffer())]",f'/api/{kind}s/{d}/pdf'); assert bytes(pdf[:4])==b'%PDF'
        if SHOT: open(f'{SHOT}/{kind}.pdf','wb').write(bytes(pdf))
        pg2.close()
        if kind=='quote':
            api('POST',f'/quotes/{d}/status',{'status':'accepted'}); pg.goto(B+'#/'); ok(); pg.goto(B+f'#/quote/{d}'); pg.wait_for_selector('#rows .d'); ok(); assert not pg.locator('#rows [data-up], #addhead').count() and pg.locator('#rows .hd').first.is_disabled()
    # a new invoice: the heading goes above the blank line, and a heading alone is not enough to save
    pg.goto(B+f'#/invoice/new?contact={c}'); pg.wait_for_selector('#addhead'); ok(); pg.click('#addhead'); ok(200); pg.keyboard.type('Only'); assert descs()==['Only','']
    pg.fill('#rows .p','0'); pg.click('#save'); ok(); assert 'invoice/new' in pg.url
    pg.set_viewport_size({'width':390,'height':844}); ok(300); assert pg.evaluate('document.documentElement.scrollWidth')<=390; shot('phone')
    pg.set_viewport_size({'width':1360,'height':1000}); pg.goto(B+'#/company/1'); pg.wait_for_selector('#t-email'); pg.click('#t-email'); ok(); pg.select_option('#f_rb','3'); pg.locator('#f_rb').scroll_into_view_if_needed(); shot('reminders'); pg.click('#save'); ok(900)
    assert [x for x in api('GET','/companies') if x['id']==1][0]['remind_before']==3
    assert not errs,errs; br.close()
print('line tools OK')
