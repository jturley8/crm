import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1360,'height':860}).new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.goto(B+'#/contacts'); pg.wait_for_timeout(500)
    pg.keyboard.press('Control+k'); pg.wait_for_selector('#cmdk:not(.hidden)'); assert pg.evaluate("document.activeElement.id")=='cmdkIn'
    pg.keyboard.type('invoic'); pg.wait_for_timeout(200); pg.keyboard.press('Enter'); pg.wait_for_timeout(600)
    assert pg.evaluate("location.hash").startswith('#/invoices'),'go to invoices'; print('ok go to')
    assert pg.locator('#cmdk:not(.hidden)').count()==0
    pg.keyboard.press('Control+k'); pg.keyboard.type('new person'); pg.wait_for_timeout(200); pg.keyboard.press('Enter'); pg.wait_for_selector('form.formpage',timeout=5000); print('ok create opens page form'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    pg.keyboard.press('Control+k'); pg.keyboard.type('acme'); pg.wait_for_timeout(700)
    n=pg.locator('#cmdkList .cmdk-it').count(); recs=pg.locator('#cmdkList .cmdk-grp:has-text("Records")').count(); print('search results',n,'records group',recs); assert recs==1
    pg.keyboard.press('Escape'); assert pg.locator('#cmdk:not(.hidden)').count()==0; print('ok escape closes')
    pg.goto(B+'#/'); pg.wait_for_timeout(300); pg.keyboard.press('g'); pg.keyboard.press('c'); pg.wait_for_timeout(400); assert pg.evaluate("location.hash").startswith('#/contacts'); print('ok g c')
    pg.keyboard.press('g'); pg.keyboard.press('i'); pg.wait_for_timeout(400); assert pg.evaluate("location.hash").startswith('#/invoices'); print('ok g i')
    pg.keyboard.press('Shift+?'); pg.wait_for_timeout(200); assert pg.locator('.cmdk-box.help').is_visible(); pg.keyboard.press('Escape'); pg.wait_for_timeout(200); assert not pg.locator('.cmdk-box.help').is_visible(); print('ok help sheet')
    pg.click('#search'); pg.keyboard.type('gc'); assert pg.evaluate("location.hash").startswith('#/invoices'),'typing in a field must not trigger shortcuts'; print('ok typing safe')
    pg.keyboard.press('Control+k'); pg.keyboard.type('dark'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300); print('theme now',pg.evaluate("document.documentElement.dataset.theme"))
    pg.screenshot(path='/tmp/ui_palette.png')
    print('ERRS',errs); b.close(); assert not errs
