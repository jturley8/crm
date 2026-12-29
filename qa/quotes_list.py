# Quotes list: tabs, search, when the client opened it, row actions and bulk; and the single Filter menu on Invoices.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); ctx=br.new_context(viewport={'width':1360,'height':850},accept_downloads=True); ctx.grant_permissions(['clipboard-read','clipboard-write']); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat(); ok=lambda t=700: pg.wait_for_timeout(t)
    c=api('POST','/contacts',{'name':'Ql Dana','company':'Ql <b>Co','country':'US','email':'ql@x.test'})['id']
    def mk(price,valid,st=None):
        q=api('POST','/quotes',{'contact_id':c,'issue_date':D(-20),'valid_until':D(valid),'items':[{'description':'w','qty':1,'unit_price':price}]})['id']
        if st: api('POST',f'/quotes/{q}/status',{'status':st})
        return q
    draft,wait,soon,old,acc,dec=mk(11100,30),mk(22200,30,'sent'),mk(33300,2,'sent'),mk(44400,-3,'sent'),mk(55500,30,'accepted'),mk(66600,30,'declined'); L=api('GET','/quotes'); tok=[q['token'] for q in L if q['id']==soon][0]
    anon=br.new_context().new_page(); anon.goto(f'{B}quote/{tok}'); anon.close()
    row=lambda i: pg.locator(f'#main [data-href="#/quote/{i}"]').first; shown=lambda: sorted(int(h.split('/')[-1]) for h in pg.evaluate("[...document.querySelectorAll('#main [data-href^=\"#/quote/\"]')].filter(r=>r.offsetParent).map(r=>r.dataset.href)"))
    cell=lambda i,h: row(i).locator('td').nth([t.strip() for t in pg.locator('#main thead th').all_text_contents()].index(h)).inner_text().replace('\n',' ')
    go=lambda h='#/quotes?q=ql': (pg.goto(B+'#/'),ok(200),pg.goto(B+h),pg.wait_for_selector('.ptabs'),ok(500))
    go(); assert shown()==sorted([draft,wait,soon,old,acc,dec]), shown(); assert '2 days left' in cell(soon,'Valid until') and cell(soon,'Opened')=='Today' and cell(wait,'Opened')=='Not yet' and cell(draft,'Opened')==''
    if SHOT: pg.screenshot(path=SHOT+'/ql.png')
    for t,w in (('draft',[draft]),('waiting',[wait,soon]),('soon',[soon]),('toinvoice',[acc]),('closed',[old,dec])): pg.click(f'.ptabs [data-tab={t}]'); ok(200); assert shown()==sorted(w),(t,shown()); assert 'tab='+t in pg.url
    pg.reload(); pg.wait_for_selector('.ptabs'); ok(); assert shown()==sorted([old,dec]), 'the tab survives a refresh'
    pg.fill('#q','zzz'); ok(200); assert shown()==[] and pg.is_visible('#qNone'); pg.click('#qClear'); ok(200); pg.fill('#q','222'); ok(200); assert wait in shown() and soon not in shown()
    go(); act=lambda i,x: (row(i).locator('.rowmenu > summary').click(),pg.click(f'.rowmenu[open] :text-is("{x}")'),ok(800))
    act(wait,'Copy client link'); assert '/quote/' in pg.evaluate('navigator.clipboard.readText()')
    act(wait,'Mark accepted'); assert 'Accepted' in row(wait).inner_text(); act(dec,'Reopen'); assert 'Sent' in row(dec).inner_text(); act(soon,'Mark declined'); assert 'Declined' in row(soon).inner_text()
    act(draft,'Send quote'); pg.wait_for_selector('#modalRoot .btn.primary'); pg.click('#modalRoot .btn.primary') if api('GET','/settings')['smtp_enabled'] is False else pg.keyboard.press('Escape'); ok(900)
    act(acc,'Convert to invoice'); pg.wait_for_selector('#modalRoot [name=plan]'); pg.click('#modalRoot .btn.primary'); ok(1200); assert '#/invoice/' in pg.url; go(); assert 'INV' in row(acc).inner_text() or '→' in row(acc).inner_text(); act(acc,'Open invoice'); assert '#/invoice/' in pg.url
    # the quote's own page uses the same steps
    pg.goto(B+f'#/quote/{wait}'); pg.wait_for_selector('#convert'); pg.click('#convert'); pg.wait_for_selector('#modalRoot [name=plan]'); pg.keyboard.press('Escape'); ok(300)
    # several at once: the invoiced one is kept
    go(); row(old).locator('.cpick').check(); row(acc).locator('.cpick').check()
    with pg.expect_download() as d: pg.click('#cbulk [data-b=csv]')
    t=open(d.value.path(),encoding='utf-8-sig').read(); assert '444' in t and '44400' not in t, t
    pg.click('#cbulk [data-b=delete]'); pg.click('#modalRoot .btn.primary, #modalRoot .btn.danger'); ok(1200); assert old not in shown() and acc in shown()
    assert 'Ql Dana' in pg.evaluate("fetch('/api/export/quotes.csv').then(r=>r.text())")
    for m in ('cards','board','grid'): pg.evaluate(f"localStorage.setItem('view:quotes','{m}')"); go('#/quotes?q=ql&tab=toinvoice'); assert shown()==[wait],(m,shown())
    pg.evaluate("localStorage.removeItem('view:quotes')"); pg.set_viewport_size({'width':390,'height':844}); go(); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    # Invoices: one Filter button; the finer conditions are inside it
    pg.set_viewport_size({'width':1360,'height':850}); api('POST','/invoices',{'contact_id':c,'status':'sent','items':[{'description':'w','qty':1,'unit_price':5000}]}); pg.goto(B+'#/invoices'); pg.wait_for_selector('.lfbtn',state='attached'); ok()
    assert [x.strip() for x in pg.locator('.tbrow > .btn, .tbrow summary.btn').all_inner_texts() if x.startswith('Filter')]==['Filter']; pg.click('.filtmenu > summary'); ok(200)
    if SHOT: pg.screenshot(path=SHOT+'/inv_filter.png')
    pg.click('.lfbtn'); pg.wait_for_selector('.lfpanel .fdrule'); assert not pg.evaluate("document.querySelector('.filtmenu').open")
    pg.goto(B+'#/contacts?tab=orgs'); pg.wait_for_selector('.lfbtn'); pg.click('.lfbtn'); pg.wait_for_selector('.lfpanel .fdrule')
    print('ERRS',errs); assert not errs; print('quotes list ok'); br.close()
