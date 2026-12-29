# Start fresh: linked choices tick themselves, nothing happens without the phrase, clearing shows what went and offers the backup, and the app carries on; not offered to people who aren't administrators.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def login(u,w):
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1500); pg.keyboard.press('Escape')
    login('admin','testpassword123')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    c=api('POST','/contacts',{'name':'Sf Client','country':'US'})['id']; pr=api('POST','/projects',{'contact_id':c,'name':'Sf project','status':'active'})['id']; api('POST','/time_entries',{'project_id':pr,'date':'2026-12-01','hours':2,'description':'x'})
    api('POST','/invoices',{'contact_id':c,'status':'sent','items':[{'description':'x','qty':1,'unit_price':100}]})
    ok=lambda t=600: pg.wait_for_timeout(t); box=lambda k: pg.locator(f'#freshForm [name=g][value={k}]')
    pg.goto(B+'#/settings/data'); pg.wait_for_selector('#freshGo'); ok(); pg.click('#freshGo'); pg.wait_for_selector('#freshForm'); assert pg.is_disabled('#freshDo') and not pg.is_visible('#freshNums')
    f=pg.locator('#freshForm fieldset').first.bounding_box(); t=pg.locator('#freshForm .chk b').first.bounding_box(); assert t['x']<f['x']+80 and t['x']+t['width']<=f['x']+f['width'], 'labels sit beside their boxes'
    box('projects').check(); assert box('time').is_checked() and box('time').is_disabled(); box('projects').uncheck(); assert box('time').is_enabled(); box('time').uncheck()
    box('money').check(); assert pg.is_visible('#freshNums'); inv=pg.locator('[data-num=invoice]').first; assert [pg.input_value('[data-num=%s] >> nth=0'%k) for k in ('invoice','quote','credit')]==['1','1','1'], 'everything starts again at 1'; inv.fill('1'); assert pg.locator('[data-num=invoice] + small').first.inner_text().rstrip().endswith('1')
    pg.fill('#freshSure','start'); assert pg.is_disabled('#freshDo'); pg.fill('#freshSure','start fresh'); assert pg.is_enabled('#freshDo'); print(pg.inner_text('#freshSum'),'|',pg.inner_text('#freshDo'))
    if SHOT: pg.locator('#freshCard').screenshot(path=SHOT+'/fresh.png'); pg.set_viewport_size({'width':390,'height':844}); ok(200); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; pg.locator('#freshCard').screenshot(path=SHOT+'/fresh_m.png'); pg.set_viewport_size({'width':1280,'height':900})
    pg.click('#freshNo'); pg.wait_for_selector('#freshGo'); assert len(api('GET','/invoices'))>=1, 'cancel changes nothing'
    pg.click('#freshGo'); pg.wait_for_selector('#freshForm'); box('people').check(); assert pg.locator('#freshForm [name=g]:checked').count()==5; pg.fill('#freshSure','START FRESH'); pg.evaluate("localStorage.setItem('crm.timer',JSON.stringify({project_id:%d,start:Date.now(),label:'x'}))"%pr)
    pg.click('#freshDo'); pg.wait_for_selector('#freshCard a[href^="/api/backups/crm-"]'); ok(800); print(pg.inner_text('#freshCard').replace('\n',' | ')); name=pg.inner_text('#freshCard p b >> nth=1')
    assert pg.evaluate("fetch(document.querySelector('#freshCard a').href).then(r=>r.status)")==200 and pg.locator('#blist tr').count()>=1 and pg.evaluate("localStorage.getItem('crm.timer')") is None
    for u in ('/contacts','/invoices','/projects','/deals','/prospects'): assert api('GET',u)==[], u
    for r in ('','contacts','leads','prospects','projects','time','invoices','quotes','week','tasks','reports','recurring','expenses'): pg.goto(B+'#/'+r); ok(500); assert pg.inner_text('#main h1'), r
    gid=api('POST','/groups',{'name':'Sf office','perms':{'data':'edit','settings':'edit'}})['id']; api('POST','/users',{'name':'Sf','email':'sf@x.test','password':'viewer-pass-12345','group_id':gid}); pg.context.clear_cookies(); pg.reload(); login('sf@x.test','viewer-pass-12345'); pg.goto(B+'#/settings/data'); ok(1200); assert pg.locator('#s-data').count() and not pg.locator('#freshCard').count()
    print('ERRS',errs); assert not errs; print('start fresh ok'); br.close()
