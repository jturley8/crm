# The guide link in the account menu: opens in a new tab, follows Settings, hidden when cleared, and fits a phone.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden)'); pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1500); pg.keyboard.press('Escape')
    g=pg.locator('#userGuide'); pg.click('#userBtn'); assert g.is_visible() and g.get_attribute('href').startswith('https://') and g.get_attribute('target')=='_blank' and 'noopener' in g.get_attribute('rel')
    if SHOT: pg.locator('#userPop').screenshot(path=SHOT+'/guide.png')
    pg.keyboard.press('Escape'); pg.goto(B+'#/settings/general'); pg.wait_for_selector('#guideUrl'); old=pg.input_value('#guideUrl')
    pg.fill('#guideUrl','https://help.example.com/crm'); pg.click('#guideSave'); pg.wait_for_selector('#userGuide[href="https://help.example.com/crm"]',state='attached')
    pg.fill('#guideUrl',''); pg.click('#guideSave'); pg.wait_for_selector('#userGuide.hidden',state='attached'); pg.reload(); pg.wait_for_selector('#guideUrl'); pg.wait_for_timeout(800); assert 'hidden' in g.get_attribute('class')
    pg.fill('#guideUrl',old); pg.click('#guideSave'); pg.wait_for_selector('#userGuide:not(.hidden)',state='attached')
    pg.keyboard.press('Control+k'); pg.keyboard.type('guide'); pg.wait_for_timeout(500); assert 'Open the guide' in pg.inner_text('.cmdk:not(.hidden)'); pg.keyboard.press('Escape')
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+'#/'); pg.wait_for_timeout(600); pg.click('#userBtn'); b=g.bounding_box(); assert b['x']>=0 and b['x']+b['width']<=390
    print('ERRS',errs); assert not errs; print('guide link ok'); br.close()
