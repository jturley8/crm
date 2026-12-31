# Person and organization pages share one layout (who on the left, work on the right), and cards line up whatever is filled in.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1360,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape'); ok=lambda t=800: pg.wait_for_timeout(t)
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
    a=api('POST','/contacts',{'name':'Cy Adams','company':'Cy <i>Works','job_title':'A very long job title that will not fit on one line of a card','status':'client','email':'a@cy.test','phone':'310 555 0100','country':'US','city':'Venice','tags':'vip'})['id']; b=api('POST','/contacts',{'name':'Cy Bell','company':'Cy <i>Works','status':'client','country':'US'})['id']
    api('POST','/projects',{'contact_id':a,'name':'Cy project','status':'active'}); i=api('POST','/invoices',{'contact_id':a,'status':'sent','tax_rate':0,'issue_date':D(-40),'due_date':D(-10),'items':[{'description':'W','qty':1,'unit_price':50000}]})['id']
    for n in range(9): api('POST','/activities',{'contact_id':a,'type':'note','text':f'Cy note {n}','date':D(-n)})
    t=api('POST','/activities',{'contact_id':a,'type':'task','text':'Cy next','date':D(0),'due_date':D(2)}); o=[x['id'] for x in api('GET','/organizations') if x['name']=='Cy <i>Works'][0]
    box=lambda s: pg.locator(s).first.bounding_box(); wide=lambda: pg.evaluate('document.documentElement.scrollWidth-innerWidth')
    go=lambda h,w: (pg.goto(B+'#/'),ok(200),pg.goto(B+h),pg.wait_for_selector(w),ok())
    for h,first in ((f'#/contact/{a}','.notes'),(f'#/organization/{o}','.cppl')):
        go(h,'.cpage.idp'); assert box('.cinfo')['x']<box(first)['x'] and abs(box('.cinfo')['y']-box(first)['y'])<4, 'details left, work right'
        assert '310 555 0100' in pg.inner_text('.cinfo').replace('+1 ',''); g=pg.inner_text('.glance'); assert '$500.00' in g and 'Cy next' in g and 'Chase' in g, g
        assert 'Cy project' in pg.inner_text('.cproj') and '$500.00' in pg.inner_text('.cinv'); assert pg.evaluate("getComputedStyle(document.querySelector('h1.idh'),'::before').content") not in ('none','normal'); assert not pg.locator('#main i:not([class]):not(.rte-bar i)').count()
        if SHOT: pg.screenshot(path=f"{SHOT}/cy_{h.split('/')[1]}.png")
    # a long history is cut to the latest, and opens on request
    go(f'#/contact/{a}','.tlmore'); vis=lambda: pg.evaluate("[...document.querySelector('.tl2').children].filter(x=>x.offsetParent).length"); assert vis()==8, vis(); pg.click('.tlmore'); ok(200); assert vis()>8 and not pg.locator('.tlmore').count()
    # next step from the organization
    go(f'#/organization/{o}','.glance'); pg.click('[data-gdone]'); ok(900); assert 'Not set' in pg.inner_text('.glance'); pg.click('[data-gnext]'); ok(300); pg.keyboard.type('Org step'); pg.click('form.composer button.primary'); ok(900); assert 'Org step' in pg.inner_text('.glance')
    # cards: same parts at the same height, one full of details and one nearly empty
    for tab,k,ids in (('people','contact',(a,b)),('orgs','organization',(o,))):
        pg.evaluate(f"localStorage.setItem('view:contacts:{tab}','cards')"); go(f'#/contacts?tab={tab}&q=Cy','.vcard.cc'); cs=[f'.cc[data-href="#/{k}/{x}"]' for x in ids]
        for part in ('dl','.vact'):
            ys=[box(f'{c} {part}')['y'] for c in cs]; assert max(ys)-min(ys)<2,(tab,part,ys)
        assert pg.evaluate("[...document.querySelectorAll('.cc')].every(c=>c.scrollWidth<=c.clientWidth+1)"); assert 'Owes you' in pg.inner_text(cs[0]) and '$500.00' in pg.inner_text(cs[0])
        if SHOT: pg.screenshot(path=f'{SHOT}/cy_cards_{tab}.png')
    go('#/contacts?tab=people&q=Cy','.cc'); c=f'.cc[data-href="#/contact/{a}"]'; pg.click(c+' .rowmenu > summary'); ok(300); assert 'contacts' in pg.url; pg.click(c+' .rowmenu [data-ca=next]'); pg.wait_for_selector('#modalRoot [name=text]'); pg.keyboard.press('Escape'); ok(200); pg.click(c+' .cc-h b'); ok(); assert pg.url.endswith(f'#/contact/{a}') or pg.locator('#peek:not([hidden])').count()
    for x in ('people','orgs'): pg.evaluate(f"localStorage.removeItem('view:contacts:{x}')")
    pg.set_viewport_size({'width':390,'height':844})
    for h in (f'#/contact/{a}',f'#/organization/{o}'): go(h,'.cpage.idp'); assert wide()<=1; assert box('.cinfo')['y']<box('.notes')['y'] and (box('.cbill')['y'] if 'contact' in h else 1e9)>box('.notes')['y']
    print('ERRS',errs); assert not errs; print('contact layout ok'); br.close()
