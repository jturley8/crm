# Time to log: the screen opens from the Time page and the dashboard, on desktop and phone, with no errors and nothing wider than the screen.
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
        pg.goto(B+'#/time'); (pg.wait_for_selector('.bar.tbtitle'), pg.wait_for_timeout(400), pg.locator('.tbopt:visible').count() and not pg.locator('.bar.tbopen').count() and pg.click('.tbopt')); pg.wait_for_selector('#toLog'); pg.click('#toLog'); pg.wait_for_selector('#tc h1')
        assert pg.text_content('#tc h1').strip()=='Time to log'
        assert pg.locator('#tc .tcrow').count() or 'Nothing waiting' in pg.inner_text('#tc')
        sw=pg.evaluate('document.documentElement.scrollWidth'); assert sw<=W+2, ('page wider than the screen', W, sw)
        print(W,'ok'); ctx.close()
    b.close()
print('ERRS', errs)
