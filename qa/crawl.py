from playwright.sync_api import sync_playwright
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')
routes=['#/credits','#/credit/1','#/duplicates','#/','#/contacts','#/contact/1','#/contact/2','#/leads','#/prospects','#/prospect/1','#/deal/1','#/tasks','#/projects','#/project/1','#/time','#/quotes','#/quote/1','#/quote/new','#/invoices','#/invoice/1','#/invoice/new','#/expenses','#/recurring','#/reports','#/users','#/companies','#/company/1/details','#/company/1/invoicing','#/company/1/payments','#/company/1/email','#/company/new','#/settings/general','#/settings/business','#/settings/email','#/settings/website','#/settings/data','#/nope']
issues=[]
with sync_playwright() as pw:
    br=pw.chromium.launch()
    for scheme,w,h in (('light',1440,900),('dark',1440,900),('light',820,1000),('light',390,844)):
        ctx=br.new_context(viewport={'width':w,'height':h},color_scheme=scheme);pg=ctx.new_page()
        tag=f'{scheme}{w}'
        pg.on('console',lambda m,t=tag:issues.append((t,'console',m.text[:160],pg.url[-30:])) if m.type=='error' else None)
        pg.on('pageerror',lambda e,t=tag:issues.append((t,'pageerror',str(e)[:160],pg.url[-30:])))
        pg.on('response',lambda r,t=tag:issues.append((t,'http',f'{r.status} {r.url[-50:]}',pg.url[-30:])) if r.status>=400 and '/nope' not in r.url else None)
        pg.goto(B);pg.fill('#email','admin');pg.fill('#pw','testpassword123');pg.click('#loginBtn');pg.wait_for_selector('#shell:not(.hidden)');pg.wait_for_timeout(600)
        if pg.query_selector('#modalRoot .back'): pg.click('#modalRoot >> text=Close')
        for r in routes:
            pg.evaluate(f"location.hash='{r}'");pg.wait_for_timeout(450)
            ov=pg.evaluate("()=>{const e=document.scrollingElement;const bad=[...document.querySelectorAll('#main *')].filter(x=>{const r=x.getBoundingClientRect();return r.width>0&&r.right>innerWidth+2&&!x.closest('table,.board,.setnav,.tbl,pre,.scroll')}).slice(0,2).map(x=>x.tagName+'.'+x.className);return [e.scrollWidth>innerWidth+2,bad]}")
            empty=pg.evaluate("()=>document.querySelector('#main').innerText.trim().length")
            if ov[0]: issues.append((tag,'h-overflow',ov[1],r))
            if empty<5: issues.append((tag,'blank page',r,''))
            txt=pg.inner_text('#main')[:200]
            if r!='#/nope' and ('undefined' in txt or 'NaN' in txt or '[object' in txt): issues.append((tag,'bad text',txt[:100],r))
        ctx.close()
    br.close()
for i in issues: print(i)
print('issues:',len(issues))

import sys; sys.exit(1 if issues else 0)
