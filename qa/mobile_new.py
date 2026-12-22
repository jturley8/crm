import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':390,'height':780},is_mobile=True,has_touch=True).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(500); pg.keyboard.press('Escape')
    pg.click('#quick summary'); pg.wait_for_timeout(300)
    # every item must be what a tap at its centre actually hits (nothing covering it)
    res=pg.evaluate("""()=>[...document.querySelectorAll('#quickPop button')].map(b=>{const r=b.getBoundingClientRect(),e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return [b.textContent,r.width>0&&r.bottom<=innerHeight&&r.top>=0,e===b]})""")
    print(res); pg.screenshot(path='/tmp/mobile_new.png')
    assert res and all(v and h for _,v,h in res), res
    # one app bar: logo, page name, + New and the account menu on a single line; section links in one tidy row below
    bar=pg.evaluate("(()=>{const t=document.querySelector('#topbar');const ys=['#brand','#quick summary','#userBtn'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return Math.round(r.top+r.height/2)});return {parent:t.parentNode.id,ys,h:Math.round(t.getBoundingClientRect().height)}})()")
    print('app bar',bar); assert bar['parent']=='shell' and max(bar['ys'])-min(bar['ys'])<=3 and bar['h']<=64, bar
    # phones: a bottom tab bar (Home, Contacts, Time, Invoices, More) on one line; More opens every section
    tabs=pg.evaluate("[...document.querySelectorAll('#tabbar a,#tabbar button')].map(a=>{const r=a.getBoundingClientRect();return [a.textContent.trim(),Math.round(r.top+r.height/2),r.bottom<=innerHeight+1]})")
    print('tabs',tabs); assert [t[0].rstrip('0123456789') for t in tabs][:5]==['Home','Contacts','Time','Invoices','More'] and len({t[1] for t in tabs})==1 and all(t[2] for t in tabs), tabs
    assert not pg.evaluate("document.querySelector('#nav').getBoundingClientRect().height>0"), 'section list hidden until More'
    pg.click('#tbMore'); pg.wait_for_timeout(200); assert pg.locator('#nav a[href=\"#/projects\"]').is_visible(); pg.click('#nav a[href=\"#/projects\"]'); pg.wait_for_timeout(500)
    assert '#/projects' in pg.url and not pg.evaluate("document.body.classList.contains('navsheet')")
    # a pop-up window's buttons are not covered by the sticky headers
    pg.keyboard.press('Escape'); pg.evaluate("setTimeout(()=>modal('Test',[{name:'x',label:'X'}],{},{submit:'OK'}))"); pg.wait_for_selector('#modalRoot button'); pg.wait_for_timeout(200)
    covered=pg.evaluate("[...document.querySelectorAll('#modalRoot button')].filter(b=>{const r=b.getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)return false;const e=document.elementFromPoint(r.left+r.width/2,Math.max(r.top+2,Math.min(r.bottom-2,r.top+r.height/2)));return !(e===b||b.contains(e))}).map(b=>b.textContent)")
    assert not covered, covered
    pg.keyboard.press('Escape')
    # tablets and narrow windows get the same app bar, with the search box in it
    pg.set_viewport_size({'width':820,'height':1100}); pg.wait_for_timeout(300)
    tab=pg.evaluate("[document.body.classList.contains('mbar'), document.querySelector('#search').closest('#topbar')!==null, document.querySelector('#search').getBoundingClientRect().width>100]")
    print('tablet',tab); assert tab==[True,True,True], tab
    # back to a wide screen: one header across the top with the logo, company, search, + New and account; the sidebar lists pages
    pg.set_viewport_size({'width':1280,'height':800}); pg.wait_for_timeout(300)
    wide=pg.evaluate("[document.querySelector('#topbar').parentNode.id, document.querySelector('#brand').parentNode.id, document.querySelector('#quick').parentNode.id, document.body.classList.contains('mbar'), document.body.classList.contains('wideapp'), document.querySelector('#search').parentNode.className, document.querySelector('#coSwitch').parentNode.id, document.querySelector('#timer').parentNode.id]")
    print('wide',wide); assert wide==['shell','topbar','topbar',False,True,'dsearch','topbar','topbar'] and not pg.locator('.mbsearch').count(), wide
    box=pg.evaluate("[document.querySelector('#topbar').getBoundingClientRect().width, innerWidth, document.querySelector('#nav').getBoundingClientRect().top, document.querySelector('#topbar').getBoundingClientRect().bottom]")
    assert pg.evaluate("getComputedStyle(document.body).display")=='block', 'the page itself must not become a flex row (a layout class clashing with another style did this once)'
    print('header box',box); assert abs(box[0]-box[1])<2 and abs(box[2]-box[3])<2, box
    m=b.new_page(viewport={'width':390,'height':800}); m.goto(B); m.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if m.locator('#login:not(.hidden)').count(): m.fill('#email','admin'); m.fill('#pw','testpassword123'); m.click('#loginBtn')
    m.wait_for_selector('#tabbar a'); m.click('#tbMore'); m.wait_for_timeout(400)
    c=lambda q: m.evaluate("q=>getComputedStyle(document.querySelector(q),'::before').backgroundColor",q)
    for h in ['#/','#/contacts','#/time','#/invoices']: assert c(f'#tabbar a[href="{h}"]')==c(f'#nav a[href="{h}"]'), ('bottom bar icon colour differs from the menu',h)
    print('ERRS',errs); assert not errs
