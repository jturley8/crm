import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pg=b.new_context(viewport={'width':1280,'height':900}, accept_downloads=True).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
    pg.goto(B+'#/invoices'); pg.click('details.menu > summary:has-text("More")'); pg.click('#acctExp'); pg.wait_for_selector('.modal [name=format]')
    pg.fill('.modal [name=from]','2000-01-01'); pg.fill('.modal [name=to]','2099-12-31'); pg.fill('.modal [name=tax_no]','No VAT')
    with pg.expect_download() as d: pg.click('.modal button.primary')
    path=d.value.path(); txt=open(path,encoding='utf-8-sig').read(); print(d.value.suggested_filename, len(txt.splitlines()), 'lines')
    assert txt.startswith('*ContactName,') and len(txt.splitlines())>1
    pg.wait_for_timeout(500); print('ERRS', errs); assert not errs
