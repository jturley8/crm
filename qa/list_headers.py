# Every list has the same short header: a title row and one row of tabs on a computer; on a phone the tools fold behind one button.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
LISTS=['contacts','contacts?tab=orgs','leads','prospects','tasks','projects','time','invoices','recurring','credits','quotes','expenses','products']
with sync_playwright() as p:
    br=p.chromium.launch(); errs=[]
    def start(w,h):
        pg=br.new_context(viewport={'width':w,'height':h}).new_page(); pg.on('pageerror',lambda e: errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1000); pg.keyboard.press('Escape'); return pg
    def go(pg,h): pg.goto(B+'#/'); pg.wait_for_timeout(250); pg.goto(B+'#/'+h); pg.wait_for_selector('.bar.tbtitle'); pg.wait_for_timeout(600)
    box="s=>{const e=document.querySelector(s);if(!e||!e.offsetParent)return null;const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.height)]}"
    over="document.documentElement.scrollWidth-innerWidth"
    for w in (1360,1920,1000):
        pg=start(w,800)
        for h in LISTS:
            go(pg,h); t=pg.evaluate(box,'#main>.bar.tbtitle'); r=pg.evaluate(box,'#main>.tabrow'); lim=60 if w>1180 else 110
            assert t[1]<=lim,(w,h,'title row is too tall',t); assert r is None or r[1]<=46,(w,h,'tabs row is too tall',r); assert pg.evaluate(over)<=1,(w,h,'sideways scroll')
            hit=pg.evaluate("(()=>{const e=[...document.querySelectorAll('#main>.bar.tbtitle .btn,#main>.bar.tbtitle input,#main>.bar.tbtitle select,#main>.bar.tbtitle .seg,#main>.bar.tbtitle h1')].filter(x=>x.offsetParent&&!x.closest('.pop')&&!x.parentElement.closest('.btn')).map(x=>[x.textContent.trim().slice(0,20)||x.placeholder||x.tagName,x.getBoundingClientRect()]);for(let i=0;i<e.length;i++)for(let j=i+1;j<e.length;j++){const a=e[i][1],b=e[j][1];if(a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1)return [e[i][0],e[j][0]]}})()")
            assert not hit,(w,h,'overlap',hit)
        if w==1360:
            n=pg.evaluate("(()=>{const n=document.querySelector('#nav'),a=document.querySelector('#nav a[href=\"#/settings\"]').getBoundingClientRect();return [n.scrollHeight-n.clientHeight,a.bottom<=innerHeight]})()"); assert n[0]<=1 and n[1],('the menu should fit',n)
            go(pg,'invoices'); pg.click('.pageseg a:has-text("Recurring")'); pg.wait_for_timeout(600); assert pg.url.endswith('#/recurring') and pg.locator('#nav a[href="#/invoices"].on, #nav a[href="#/invoices"].active, #nav a[href="#/invoices"][aria-current]').count()
            go(pg,'leads'); pg.click('.pageseg a:has-text("Prospects")'); pg.wait_for_timeout(600); assert pg.url.endswith('#/prospects')
            pg.goto(B+'#/settings'); pg.wait_for_selector('.setnav'); pg.wait_for_timeout(400); assert pg.locator('#setBar').is_hidden(),'nothing to save yet'
            el=pg.locator('#main [data-k]:visible').first
            if not el.count(): pg.click('.setnav >> text=Business defaults'); pg.wait_for_timeout(300)
            el=pg.locator('#main input[data-k]:visible:not([type=checkbox]):not([type=date])').first; v=el.input_value(); el.fill('7'); assert pg.locator('#setBar').is_visible(),'a change shows Save'
            el.fill(v); pg.click('#save'); pg.wait_for_timeout(700); assert pg.locator('#setBar').is_hidden(),'saved'
        pg.context.close()
    pg=start(390,844)
    for h in LISTS:
        go(pg,h); assert pg.evaluate(over)<=1,(h,'sideways scroll'); e=pg.evaluate("(()=>{const t=document.querySelector('.tabrow'),b=document.querySelector('.bar.tbtitle');return Math.round(Math.max(b.getBoundingClientRect().bottom,t&&t.offsetParent?t.getBoundingClientRect().bottom:0))})()")
        assert e<=270,(h,'header is too tall on a phone',e)
        if pg.locator('.tbopt:visible').count():
            sm=pg.locator('.tabrow>.tbmenu:visible').count(); assert sm==0,h; pg.click('.tbopt'); pg.wait_for_timeout(150); assert pg.evaluate(over)<=1,(h,'open'); pg.click('.tbopt')
    go(pg,'invoices'); assert pg.evaluate("document.querySelector('.vcard').getBoundingClientRect().height")<=190; pg.locator('.vmore summary').first.click(); pg.wait_for_timeout(150); assert pg.locator('.vmore[open] .mi:visible').count()
    print('ERRS:',errs); assert not errs; print('ok list headers')
