# A view-only person sees every list, in every layout, with no way to change anything from it.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1360,'height':860}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def login(u,w):
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(900); pg.keyboard.press('Escape')
    login('admin','testpassword123')
    pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json()), t=new Date().toISOString().slice(0,10);
      const c=(await j('/contacts',{name:'Vo Client',email:'vo@x.test',country:'US'})).id, p=(await j('/projects',{contact_id:c,name:'Vo project',status:'active'})).id, items=[{description:'x',qty:1,unit_price:100}];
      await j('/invoices',{contact_id:c,status:'sent',issue_date:t,items}); await j('/quotes',{contact_id:c,issue_date:t,items}); await j('/time_entries',{project_id:p,date:t,hours:1,description:'x'}); await j('/expenses',{date:t,vendor:'Vo',amount:100,currency:'USD'}); await j('/deals',{title:'Vo lead'}); await j('/prospects',{org_name:'Vo prospect'});
      const g=(await j('/groups',{name:'Vo viewers',perms:Object.fromEntries(['contacts','projects','time','quotes','invoices','expenses','recurring','reports'].map(a=>[a,'view']))})).id; await j('/users',{name:'Vo',email:'vo-user@x.test',password:'viewer-pass-12345',group_id:g})}""")
    pg.context.clear_cookies(); pg.reload(); login('vo-user@x.test','viewer-pass-12345'); bad=[]
    for r in ('contacts','leads','prospects','projects','time','quotes','invoices','expenses'):
        pg.goto(B+'#/'+r); pg.wait_for_timeout(700)
        for v in ('list','grid'):
            if not pg.evaluate("v=>{const b=document.querySelector(`#main .seg[aria-label=View] [data-v=${v}]`);b?.click();return !!b}",v): continue
            pg.wait_for_timeout(700); n=pg.evaluate("[...document.querySelectorAll('#main tbody tr')].filter(x=>x.offsetParent).length"); e=pg.evaluate("[...document.querySelectorAll('#main tbody .cpick, #main .bar .btn.primary')].filter(x=>x.offsetParent).length"); print(r,v,n,e)
            if not n or e: bad.append((r,v,n,e))
    assert not bad, bad; assert not errs, errs; print('view only lists ok'); br.close()
