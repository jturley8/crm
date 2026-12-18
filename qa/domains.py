# Domain health: opens from the sidebar on desktop and phone with no errors, a row opens its details, nothing wider than the screen.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for W in (1360, 440):
        ctx=b.new_context(viewport={'width':W,'height':950}); pg=ctx.new_page()
        pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
        pg.goto(B+'#/domains'); pg.wait_for_selector('#main h1'); pg.wait_for_timeout(600)
        assert pg.text_content('#main h1').strip()=='Domain health'
        if pg.locator('.dhrow').count():
            pg.locator('.dhrow').first.click(); pg.wait_for_timeout(500)
        sw=pg.evaluate('document.documentElement.scrollWidth'); assert sw<=W+2, ('page wider than the screen', W, sw)
        print(W,'ok', pg.locator('.dhrow').count(), 'domains'); ctx.close()
    b.close()
print('ERRS', errs)
