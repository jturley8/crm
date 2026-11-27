from playwright.sync_api import sync_playwright
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1280,'height':800}).new_page(); errs=[]
    pg.on('pageerror',lambda e:print('PAGEERR',e.stack if hasattr(e,'stack') else e, e.message)); pg.on('console',lambda m:m.type=='error' and errs.append((m.text,m.location['url'],len(errs))))
    pg.goto(B); pg.wait_for_selector('#shell:not(.hidden), #login:not(.hidden)')
    pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)')
    pg.wait_for_timeout(700); pg.keyboard.press('Escape')
    pg.click('#userBtn'); pg.wait_for_timeout(200); pg.screenshot(path='menu.png',clip={'x':700,'y':0,'width':580,'height':420})
    pg.click('#userPop [data-theme="dark"]'); print('theme',pg.evaluate("document.documentElement.dataset.theme"), pg.locator('#userPop [data-theme=dark].on').count())
    pg.click('#userPop [data-theme="light"]')
    pg.click('#userPop a[href="#/account"]'); pg.wait_for_timeout(900); print('open?',pg.evaluate("document.getElementById('userMenu').open"), pg.url, pg.locator('#acctBody button').count())
    pg.screenshot(path='account.png')
    pg.click('#pwb'); pg.wait_for_timeout(300); print('pw modal',pg.locator('#modalRoot .back').count()); pg.keyboard.press('Escape')
    pg.click('#userBtn'); pg.keyboard.press('Escape'); print('esc closed',not pg.evaluate("document.getElementById('userMenu').open"))
    pg.click('#userBtn'); pg.click('#main h1'); print('outside closed',not pg.evaluate("document.getElementById('userMenu').open"))
    pg.goto(B+'#/settings'); pg.wait_for_timeout(800); print('settings pointer',pg.locator('a[href="#/account"]').count())
    pg.click('#userBtn'); pg.click('#userUsers'); pg.wait_for_timeout(700); print(pg.url)
    m=b.new_context(viewport={'width':390,'height':800}).new_page(); m.goto(B); m.wait_for_selector('#login:not(.hidden)'); m.fill('#email','admin'); m.fill('#pw','testpassword123'); m.click('#loginBtn'); m.wait_for_selector('#shell:not(.hidden)'); m.wait_for_timeout(700); m.keyboard.press('Escape')
    m.click('#userBtn'); m.wait_for_timeout(200); m.screenshot(path='menu_m.png'); print('mobile overflow ok',m.evaluate("document.documentElement.scrollWidth<=innerWidth"))
    m.click('#logout'); m.wait_for_timeout(700); print('logout->login',m.locator('#login:not(.hidden)').count())
    print('ERRS',errs); b.close()
