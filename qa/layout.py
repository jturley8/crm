import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for W,H in [(1280,800),(820,1000),(390,844)]:
        pg=b.new_context(viewport={'width':W,'height':H},has_touch=W<900).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400)
        # the sticky save bar sits above the phone tab bar (or the bottom of the screen), not behind it
        for r in ['#/quote/1','#/settings/business','#/company/1/details']:
            pg.goto(B+r); pg.wait_for_selector('.savebar',state='attached'); pg.wait_for_timeout(500)
            if 'settings' in r: el=pg.locator('#main input[data-k]:visible:not([type=checkbox]):not([type=date])').first; el.fill('7'); pg.wait_for_timeout(200)      # the bar shows once something changes
            gap=pg.evaluate("(document.querySelector('#tabbar')&&getComputedStyle(document.querySelector('#tabbar')).display!=='none'?document.querySelector('#tabbar').getBoundingClientRect().top:innerHeight) - document.querySelector('.savebar').getBoundingClientRect().bottom")
            print(W,r,'savebar gap',round(gap)); assert gap>=-1, (W,r,gap)
        # tables fill their box unless too wide
        pg.goto(B+'#/credits'); pg.wait_for_timeout(600); pg.evaluate("document.querySelector('.seg [data-v=list]')?.click()"); pg.wait_for_timeout(500)
        w=pg.evaluate("(()=>{const t=document.querySelector('#main table');const p=t.parentElement,s=getComputedStyle(p);return [t.getBoundingClientRect().width,p.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight),t.classList.contains('tw')]})()")
        print(W,'credits table',w); assert w[2] or w[0]>=w[1]-2, w
        if W>900:   # sidebar controls keep their full height on short screens
            h=pg.evaluate("document.querySelector('#coSwitch').getBoundingClientRect().height"); assert h>30 or h==0, h
    print('ERRS',errs); assert not errs
