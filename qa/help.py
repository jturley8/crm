# Help: opens beside the work with this page's guides first, stays while you move around, searches, follows permissions, and has a page to print.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1360,'height':850}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def login(u,w): 
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    login('admin','testpassword123'); ok=lambda t=400: pg.wait_for_timeout(t); body=lambda: pg.inner_text('#help .pkbody')
    pg.goto(B+'#/invoices'); ok(700); pg.click('#helpBtn'); ok(); assert pg.is_visible('#help') and body().startswith('Help with Invoices') and 'Send an invoice' in pg.inner_text('.hhere'), body()[:200]; assert pg.get_attribute('#helpBtn','aria-expanded')=='true'
    assert pg.evaluate("document.querySelector('#main .bar').getBoundingClientRect().right<=document.querySelector('#help').getBoundingClientRect().left"), 'beside the work, not over it'
    if SHOT: pg.screenshot(path=SHOT+'/help_home.png')
    pg.click('#help [data-hall]'); ok(); assert 'Fix or cancel an invoice' in pg.inner_text('.hhere'); pg.click('#help [data-ht=chase]'); ok(); assert 'Send reminder' in body() and '**' not in body(); 
    if SHOT: pg.screenshot(path=SHOT+'/help_topic.png')
    pg.goto(B+'#/contacts'); ok(700); assert 'Send reminder' in body(), 'the guide stays while you move around'; assert pg.inner_text('#help .hgo a')=='Open Invoices'; pg.click('#help .hgo a'); ok(700); assert pg.url.endswith('#/invoices')
    pg.click('#help [data-hback]'); ok(); assert body().startswith('Help with Invoices'); pg.goto(B+'#/contacts'); ok(700); assert body().startswith('Help with Contacts')
    assert pg.locator('.htiles button').count()==6; pg.click('.htiles [data-hp="3"]'); ok(); assert 'Get paid' in body() and 'Send a statement' in body() and 'Record your time' not in body(); pg.click('#help [data-ht=portal]'); ok(); assert 'Before you do this' in body() and '!' not in body(); pg.click('.hcrumb [data-hp]'); ok(); assert pg.locator('#help .hhead').count()==1; pg.click('#help [data-hback]'); ok()
    pg.fill('#help input','reset numbers'); ok(); assert 'start fresh' in body().lower(); pg.fill('#help input','zzzz'); ok(); assert 'No guides match' in body(); pg.fill('#help input','<img src=x>'); ok(); assert not pg.locator('#help .pkbody img').count()
    pg.click('#main h1'); pg.keyboard.press('Escape'); ok(); assert not pg.is_visible('#help') and not pg.evaluate("document.body.classList.contains('withhelp')")
    pg.keyboard.press('Control+k'); pg.keyboard.type('statement'); ok(600); pg.locator('.cmdk-it',has_text='How to: Send a statement').click(); ok(); assert 'Email statement' in body()
    pg.click('#help .hfoot a'); ok(700); assert pg.url.endswith('#/help') and pg.locator('.helpall article').count()>=30 and not pg.is_visible('#help'); pg.click('.hindex [data-hj=backup]'); ok(); assert pg.evaluate("document.querySelector('#help-backup').getBoundingClientRect().top")<400
    if SHOT: pg.evaluate('scrollTo(0,0)'); ok(); pg.screenshot(path=SHOT+'/help_all.png'); pg.locator('.helpall section >> nth=3').screenshot(path=SHOT+'/help_part.png'); pg.evaluate("document.documentElement.dataset.theme='dark'"); pg.screenshot(path=SHOT+'/help_dark.png'); pg.evaluate("document.documentElement.dataset.theme='light'")
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+'#/invoices'); ok(700); pg.click('#userBtn'); pg.click('#userPop [data-help]'); ok(); b=pg.locator('#help').bounding_box(); assert b['x']==0 and abs(b['width']-390)<=1 and pg.is_visible('#help [data-hx]')
    if SHOT: pg.screenshot(path=SHOT+'/help_phone.png')
    pg.click('#help [data-hx]'); ok(); assert not pg.is_visible('#help'); pg.goto(B+'#/help'); ok(700); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    # people see only the guides for what they can use
    pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json()); const g=(await j('/groups',{name:'Help readers',perms:{contacts:'view'}})).id; await j('/users',{name:'Hr',email:'hr@x.test',password:'viewer-pass-12345',group_id:g})}""")
    pg.context.clear_cookies(); pg.set_viewport_size({'width':1360,'height':850}); login('hr@x.test','viewer-pass-12345'); pg.click('#helpBtn'); ok(); t=body(); pg.goto(B+'#/help'); ok(700); t=pg.inner_text('#main'); assert 'Add a client' in t and 'Send an invoice' not in t and 'Give someone access' not in t, t[:400]
    print('ERRS',errs); assert not errs; print('help ok'); br.close()
