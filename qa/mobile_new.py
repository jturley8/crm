import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else 'http://localhost:3951/'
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
    bar=pg.evaluate("(()=>{const t=document.querySelector('#topbar');const ys=['#brand','#areaTag','#quick summary','#userBtn'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return Math.round(r.top+r.height/2)});return {parent:t.parentNode.id,ys,h:Math.round(t.getBoundingClientRect().height)}})()")
    print('app bar',bar); assert bar['parent']=='shell' and max(bar['ys'])-min(bar['ys'])<=3 and bar['h']<=64, bar
    links=pg.evaluate("[...document.querySelectorAll('#nav a')].filter(a=>a.getBoundingClientRect().height>0).map(a=>Math.round(a.getBoundingClientRect().top+a.getBoundingClientRect().height/2))")
    print('link centres',sorted(set(links))); assert max(links)-min(links)<=2, 'section links on one line, centred'
    assert pg.evaluate("[...document.querySelectorAll('#nav .navgrp')].every(g=>getComputedStyle(g).display==='none')")
    # a pop-up window's buttons are not covered by the sticky headers
    pg.keyboard.press('Escape'); pg.evaluate("setTimeout(()=>modal('Test',[{name:'x',label:'X'}],{},{submit:'OK'}))"); pg.wait_for_selector('#modalRoot button'); pg.wait_for_timeout(200)
    covered=pg.evaluate("[...document.querySelectorAll('#modalRoot button')].filter(b=>{const r=b.getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)return false;const e=document.elementFromPoint(r.left+r.width/2,Math.max(r.top+2,Math.min(r.bottom-2,r.top+r.height/2)));return !(e===b||b.contains(e))}).map(b=>b.textContent)")
    assert not covered, covered
    pg.keyboard.press('Escape')
    # tablets and narrow windows get the same app bar, with the search box in it
    pg.set_viewport_size({'width':820,'height':1100}); pg.wait_for_timeout(300)
    tab=pg.evaluate("[document.body.classList.contains('mbar'), document.querySelector('#search').closest('#topbar')!==null, document.querySelector('#search').getBoundingClientRect().width>100]")
    print('tablet',tab); assert tab==[True,True,True], tab
    # back to a wide screen: everything returns to the sidebar
    pg.set_viewport_size({'width':1280,'height':800}); pg.wait_for_timeout(300)
    wide=pg.evaluate("[document.querySelector('#topbar').parentNode.id, document.querySelector('#brand').parentNode.id, document.querySelector('#quick').parentNode.id, document.body.classList.contains('mbar'), document.querySelector('#search').parentNode.id]")
    print('wide',wide); assert wide==['pane','nav','nav',False,'nav'] and not pg.locator('.mbsearch').count(), wide
    print('ERRS',errs); assert not errs
