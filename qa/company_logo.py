# Regression: changing the logo must not wipe an unsaved company name.
import os, base64
from playwright.sync_api import sync_playwright
B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(600); pg.keyboard.press('Escape')
    pg.goto(B+'#/company/1'); pg.wait_for_timeout(900)
    pg.fill('[data-k="name"]','Unsaved Name Co')
    open('/tmp/logo_qa.png','wb').write(PNG)
    pg.set_input_files('#logoFile','/tmp/logo_qa.png'); pg.wait_for_timeout(1500)
    kept=pg.input_value('[data-k="name"]'); print('name after logo upload:',kept)
    ok = kept=='Unsaved Name Co'
    if pg.locator('#logoDel').count():
        pg.fill('[data-k="name"]','Unsaved Two'); pg.click('#logoDel'); pg.wait_for_timeout(1200)
        k2=pg.input_value('[data-k="name"]'); print('name after logo removal:',k2); ok = ok and k2=='Unsaved Two'
    print('ERRS',errs if errs else '[]'); b.close()
    import sys; sys.exit(0 if ok and not errs else 1)
