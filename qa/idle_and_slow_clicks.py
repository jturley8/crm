# Pages must sit still when nobody touches them, and buttons must work with a human-speed click (press, a pause, release).
# A script that re-arranged the record header on every change looped ~1,600 times a second, so Edit and More never
# received a click from a person, though instant test clicks still worked.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
PAGES=['#/','#/contacts','#/contact/2','#/organization/1','#/projects','#/project/1','#/invoices','#/invoice/1','#/quotes','#/leads','#/time','#/tasks','#/settings','#/companies']
with sync_playwright() as p:
    br=p.chromium.launch(); errs=[]
    for W in (1280, 906):
        pg=br.new_page(viewport={'width':W,'height':800}); pg.on('pageerror',lambda e: errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)')
        for u in PAGES:
            pg.goto(B+u); pg.wait_for_timeout(900)
            n=pg.evaluate("new Promise(r=>{let n=0;const mo=new MutationObserver(m=>n+=m.length);mo.observe(document.body,{childList:true,subtree:true,attributes:true});setTimeout(()=>{mo.disconnect();r(n)},800)})")
            print(W,u,'idle changes',n); assert n<20, (W,u,'page keeps changing while idle',n)
            ov=pg.evaluate("document.documentElement.scrollWidth-innerWidth")
            if ov>1: print('too wide:', pg.evaluate("""(()=>{const W=innerWidth,o=[];for(const e of document.querySelectorAll('body *')){const r=e.getBoundingClientRect();if(r.right>W+1&&r.width>0&&getComputedStyle(e).position!=='fixed')o.push([e.tagName+'#'+e.id+'.'+String(e.className).slice(0,40),Math.round(r.left),Math.round(r.right),(e.textContent||'').trim().slice(0,40)])}return o.slice(0,8)})()"""))
            assert ov<=1, (W,u,'page wider than the window',ov)
        def slow(sel):
            b=pg.locator(sel).first.bounding_box(); pg.mouse.move(b['x']+b['width']/2,b['y']+b['height']/2); pg.mouse.down(); pg.wait_for_timeout(150); pg.mouse.up(); pg.wait_for_timeout(500)
        for u in ['#/contact/2','#/organization/1']:
            pg.goto(B+u); pg.wait_for_selector('#main .rechead summary'); pg.wait_for_timeout(500)
            slow('#main .rechead summary'); assert pg.evaluate("!!document.querySelector('#main .rechead details[open]')"), (W,u,'More did not open on a slow click')
            pg.keyboard.press('Escape'); pg.mouse.click(5,790); pg.wait_for_timeout(200)
            slow('#edit'); h=pg.locator('#main h1').first.inner_text(); assert h.startswith('Edit'), (W,u,'Edit did not open on a slow click',h)
        pg.close()
    print('ERRS',errs); assert not errs
    print('idle and slow clicks ok'); br.close()
