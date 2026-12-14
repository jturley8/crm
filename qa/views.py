from playwright.sync_api import sync_playwright
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1280,'height':800}); pg=ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m:m.type=='error' and errs.append(m.text))
    pg.goto(B); pg.wait_for_selector('#shell:not(.hidden), #login:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count():
        pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)')
    pg.wait_for_timeout(600); pg.keyboard.press('Escape')
    def go(h): pg.goto(B+'#/'+h); pg.wait_for_timeout(700)
    def view(v): 
        pg.click('.viewmenu > summary'); pg.click(f'.seg[aria-label="View"] button[data-v="{v}"]'); pg.wait_for_timeout(900)
    for page,modes in [('contacts',['cards','list']),('projects',['cards','board','list']),('invoices',['cards','board','list']),('quotes',['cards','board','list']),('time',['cards','week','list']),('expenses',['cards','categories','list']),('tasks',['calendar','list']),('products',['cards','list'])]:
        go(page)
        for v in modes:
            view(v)
            n={'cards':'.vcard','board':'.board .vcard, .board .pcard','week':'table.wk','categories':'table.cat','calendar':'.cal','list':'table'}[v]
            print(page,v,pg.locator('#main '+n).count(), 'stored',pg.evaluate("localStorage.getItem('view:%s')||localStorage.getItem('projView')"%page))
            pg.screenshot(path=f'v_{page}_{v}.png')
    print('ERRS',errs); b.close()
