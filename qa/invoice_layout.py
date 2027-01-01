# Invoice and quote editor layout: one row of details, notes and discounts tucked away until used, one Preview button, short totals, local dates.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1440,'height':1000},timezone_id='America/Los_Angeles').new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=600: pg.wait_for_timeout(t); vis=lambda s:[x.is_visible() for x in pg.locator(s).all()]
    c=api('POST','/contacts',{'name':'Il Dana','country':'US','currency':'USD'})['id']; items=[{'description':'Il a','details':'done','qty':1,'unit_price':5000,'disc_pct':10},{'description':'Il b','qty':1,'unit_price':700}]
    pg.evaluate("localStorage.removeItem('livePreview')")
    for kind in ('invoice','quote'):
        d=api('POST',f'/{kind}s',{'contact_id':c,'tax_rate':0,'items':items})['id']; pg.goto(B+f'#/{kind}/{d}'); pg.wait_for_selector('#rows'); ok()
        tops=pg.evaluate("[...document.querySelectorAll('.invhead .invgrid:first-child :is(input,select)')].map(x=>{const r=x.getBoundingClientRect();return [Math.round(r.top),Math.round(r.height)]})"); assert len(tops)>=5 and len({tuple(t) for t in tops})==(2 if kind=='invoice' else 1),tops
        assert vis('#rows textarea.n+.rte')==[True,False] and vis('#rows .ld')==[True,False]; r=pg.locator('#rows tr').nth(1)
        r.locator('[data-reveal=n]').click(); assert vis('#rows textarea.n+.rte')==[True,True] and not r.locator('[data-reveal=n]').is_visible(); pg.keyboard.type('typed'); r.locator('[data-reveal=ld]').click(); pg.keyboard.type('5%'); ok(200)
        assert pg.inner_text('#totals').split()==['Total','$51.65'],pg.inner_text('#totals')
        if SHOT: pg.screenshot(path=f'{SHOT}/il_{kind}.png')
        pg.click('#save'); ok(1200); it=api('GET',f'/{kind}s/{d}')['items'][1]; assert (it['details'],it['disc_pct'])==('typed',5),it
        L=[b.strip() for b in pg.locator('#main > .bar .btn:visible').all_inner_texts() if len(b.strip())>1]; assert L==['Preview','Share','More','Send '+kind],L
        pg.evaluate("document.querySelector('.invmore').open=true"); pg.fill('#f_tax','10'); ok(200); t=pg.inner_text('#totals'); assert 'Subtotal' in t and 'Total' in t; pg.fill('#f_tax','0'); pg.click('#save'); ok(1000)
        if kind=='invoice':
            pg.click('#lpvToggle'); pg.wait_for_selector('#livepv iframe'); ok(300); assert pg.evaluate("document.querySelector('#totals').getBoundingClientRect().right<=document.querySelector('#livepv').getBoundingClientRect().left"),'totals clear of the preview'; assert pg.inner_text('#lpvToggle')=='Hide preview'; pg.click('#lpvToggle'); ok(300); assert pg.locator('#livepv').count()==0
            pg.set_viewport_size({'width':1100,'height':900}); ok(300); assert pg.locator('#preview').is_visible() and not pg.locator('#lpvToggle').is_visible(); pg.set_viewport_size({'width':1440,'height':1000}); inv=d
    api('POST',f'/invoices/{inv}/status',{'status':'sent'}); tok=api('GET',f'/invoices/{inv}')['token']; page=lambda: pg.evaluate("t=>fetch('/pay/'+t).then(r=>r.text()).then(h=>new DOMParser().parseFromString(h,'text/html').querySelector('.tot').textContent.replace(/\\s+/g,' ').trim())",tok)
    assert page()=='Balance due$51.65',page(); api('POST',f'/invoices/{inv}/payments',{'amount':1000,'method':'bank'}); t=page(); assert 'Total$51.65' in t and 'Subtotal' not in t and '$41.65' in t,t
    # times are kept in UTC: late evening in Los Angeles is still that day
    assert pg.evaluate("[localDay('2026-12-31 05:30:00'),localDay('2026-12-31 09:00:00'),localDay('2026-12-31'),localDay('')]")==['2026-12-30','2026-12-31','2026-12-31','']
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+f'#/invoice/new?contact={c}'); pg.wait_for_selector('#rows'); ok(); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; pg.click('[data-reveal=ld]'); assert pg.locator('.ld').is_visible()
    print('ERRS',errs); assert not errs; print('invoice layout ok'); br.close()
