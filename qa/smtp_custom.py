import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':1000}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    pg.goto(B+'#/settings/email'); pg.wait_for_selector('#mProv', state='visible')
    s=pg.locator('#mProv button[data-p="smtp"], #mProv button:has-text("Other SMTP")').first; s.click(); pg.wait_for_selector('#iPreset', state='visible')
    opts=pg.locator('#iPreset option').all_inner_texts(); print(opts); assert any(o.startswith('Custom') for o in opts)
    pg.select_option('#iPreset','sendgrid'); assert pg.input_value('#iHost')=='smtp.sendgrid.net'
    pg.select_option('#iPreset','custom'); assert pg.input_value('#iHost')=='' and 'mail server' in pg.inner_text('#iTip')
    pg.fill('#iHost','mail.mydomain.com'); pg.select_option('#iPreset','resend'); pg.fill('#iHost','mail.mydomain.com'); pg.dispatch_event('#iHost','input')
    assert pg.input_value('#iPreset')=='custom' and 'mail server' in pg.inner_text('#iTip')
    pg.locator('#mSmtp').screenshot(path='/tmp/smtp.png')
    print('ERRS', errs); assert not errs
