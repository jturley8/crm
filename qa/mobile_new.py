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
    print('ERRS',errs); assert not errs
