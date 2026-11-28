from playwright.sync_api import sync_playwright
import re
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')
routes=['#/','#/contacts','#/contact/1','#/leads','#/deal/1','#/tasks','#/projects','#/project/1','#/time','#/quotes','#/quote/1','#/invoices','#/invoice/1','#/expenses','#/recurring','#/reports','#/users','#/companies','#/company/1','#/settings/general','#/settings/business','#/settings/email','#/settings/website','#/settings/data']
SKIP=re.compile(r'delete|remove|void|send|reset|sign out|disconnect|restore|discard|stop|archive|mark|pay|import|paid|convert|win|lost|cancel|close|logout|copy|renew|turn off',re.I)
issues=[];clicked=0
with sync_playwright() as pw:
    br=pw.chromium.launch();ctx=br.new_context(viewport={'width':1300,'height':900});pg=ctx.new_page()
    pg.on('console',lambda m:issues.append(('console',m.text[:140],pg.url[-28:])) if m.type=='error' else None)
    pg.on('pageerror',lambda e:issues.append(('pageerror',str(e)[:140],pg.url[-28:])))
    pg.on('response',lambda r:issues.append(('http',f'{r.status} {r.url[-60:]}',pg.url[-28:])) if r.status>=400 else None)
    pg.on('dialog',lambda d:d.dismiss())
    pg.goto(B);pg.fill('#email','admin');pg.fill('#pw','testpassword123');pg.click('#loginBtn');pg.wait_for_selector('#shell:not(.hidden)');pg.wait_for_timeout(600)
    if pg.query_selector('#modalRoot .back'): pg.click('#modalRoot >> text=Close')
    for r in routes:
        pg.evaluate(f"location.hash='{r}'");pg.wait_for_timeout(500)
        n=pg.eval_on_selector_all('#main button.btn, #main a.btn, #main .seg button, #main [data-tab], #main summary','els=>els.length')
        for i in range(min(n,25)):
            pg.evaluate(f"location.hash='{r}'");pg.wait_for_timeout(250)
            els=pg.query_selector_all('#main button.btn, #main a.btn, #main .seg button, #main [data-tab], #main summary')
            if i>=len(els): break
            el=els[i]
            try:
                t=(el.inner_text() or '').strip()
                if SKIP.search(t) or 'danger' in (el.get_attribute('class') or '') or not el.is_visible() or not el.is_enabled(): continue
                href=el.get_attribute('href') or ''
                if href.startswith('http') or href.startswith('/') or href.startswith('mailto') or el.get_attribute('download') is not None: continue
                el.click(timeout=2000);clicked+=1;pg.wait_for_timeout(350)
                if pg.query_selector('#modalRoot .back'):
                    pg.keyboard.press('Escape');pg.wait_for_timeout(150)
                    if pg.query_selector('#modalRoot .back'):
                        c=pg.query_selector('#modalRoot .back button:has-text("Cancel"), #modalRoot .back button:has-text("Close")')
                        if c: c.click()
            except Exception as e:
                issues.append(('click-fail',f'{r} [{t[:30]}] {str(e)[:80]}',''))
    br.close()
seen=set()
for i in issues:
    if i not in seen: seen.add(i);print(i)
print('clicked',clicked,'issues',len(seen))
