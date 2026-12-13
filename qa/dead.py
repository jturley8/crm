# finds buttons that do nothing: on a given dataset, click every visible button/link in #main (skipping risky ones) and see if anything changed
import sys, re
from playwright.sync_api import sync_playwright
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')
ROUTES=['#/credits','#/statement/1','#/duplicates','#/','#/contacts','#/leads','#/tasks','#/emails','#/projects','#/time','#/quotes','#/invoices','#/products','#/recurring','#/expenses','#/reports','#/companies','#/settings','#/invoice/new','#/quote/new']
RISKY=re.compile(r'delete|remove|void|send|email|mark|sign out|log ?out|reset|restore|replace|disconnect|turn off|back up|backup|import|clear|dismiss|hide|export|download|new link|start timer|stop|paid|record|convert|bulk|undo|✕|×|merge',re.I)
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1280,'height':900}); pg=ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append('PAGEERR '+str(e))); pg.on('console',lambda m:m.type=='error' and errs.append('CONSOLE '+m.text))
    pg.on('dialog',lambda d:d.dismiss())
    pg.goto(B); pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn'); pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1000); pg.keyboard.press('Escape')
    dead=[]
    for r in ROUTES:
        pg.goto(B+'/'+r); pg.wait_for_timeout(700)
        n=pg.locator('#main button:visible, #main a.btn:visible').count()
        for i in range(n):
            pg.goto(B+'/'+r); pg.wait_for_timeout(500); pg.keyboard.press('Escape')
            loc=pg.locator('#main button:visible, #main a.btn:visible')
            if i>=loc.count(): break
            el=loc.nth(i); label=(el.inner_text() or el.get_attribute('aria-label') or el.get_attribute('id') or '').strip().replace('\n',' ')[:40]
            if RISKY.search(label) or el.get_attribute('type')=='submit' or el.get_attribute('download') is not None or (el.get_attribute('href') or '').startswith('/api'): continue
            before=(pg.url, pg.locator('#main').inner_html(), pg.locator('#modalRoot').inner_html())
            try: el.click(timeout=3000)
            except Exception as e: dead.append((r,label,'unclickable')); continue
            pg.wait_for_timeout(500)
            after=(pg.url, pg.locator('#main').inner_html(), pg.locator('#modalRoot').inner_html())
            if before==after: dead.append((r,label,'NO EFFECT'))
            pg.keyboard.press('Escape')
    print('DEAD:',dead); print('ERRS:',errs[:10]); b.close()
