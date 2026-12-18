import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch()
    for vp in [{'width':1360,'height':860},{'width':390,'height':844}]:
        pg=b.new_context(viewport=vp).new_page(); errs=[]
        pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(500); pg.keyboard.press('Escape')
        pg.click('#userBtn'); pg.click('#zoomUp'); pg.click('#zoomUp'); pg.click('#zoomUp')   # text size lives in the account menu
        z=pg.evaluate("document.documentElement.style.zoom"); print(vp['width'],'after 3x up',z,pg.inner_text('#zoomVal'))
        assert z=='1.15'
        pg.reload(); pg.wait_for_selector('#shell:not(.hidden)')
        assert pg.evaluate("document.documentElement.style.zoom")=='1.15','not persisted'
        pg.goto(B+'#/invoices'); pg.wait_for_timeout(700)
        assert pg.locator('#foot').count()==0 or not pg.is_visible('#foot'), 'no fixed footer'
        print(' overflow',pg.evaluate("document.documentElement.scrollWidth>innerWidth*1.01"))
        if vp['width']>1000: pg.screenshot(path='/tmp/ui_zoom.png')
        pg.evaluate("const r=document.querySelector('#zoomRange');r.value=75;r.dispatchEvent(new Event('input'))")
        assert pg.evaluate("document.documentElement.style.zoom")=='0.75'
        pg.evaluate("document.querySelector('#zoomReset').click()"); assert pg.evaluate("document.documentElement.style.zoom")==''
        print(' ERRS',errs); assert not errs
    b.close()
