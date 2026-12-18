# Stored script injection: text that tries to run code is saved into every kind of record (names, notes, lines, tags, custom
# fields, leads, prospects, products…), then every screen, record page, the client's invoice / quote / portal pages and the
# command palette are opened. Nothing may run: the text must show as text.
import sys, re, json
from playwright.sync_api import sync_playwright
B=(sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951')).rstrip('/')
X='"><img src=x onerror=__xss=1><svg onload=__xss=1>\'`${1}<b>'   # short enough for every field (some take 100 characters)
hits=[]
with sync_playwright() as pw:
    br=pw.chromium.launch(); ctx=br.new_context(viewport={'width':1440,'height':900}); pg=ctx.new_page()
    pg.on('dialog', lambda d: (hits.append(('dialog', d.message, pg.url)), d.dismiss()))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    made=pg.evaluate("""async(X)=>{const j=async(m,u,b)=>{const r=await fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json().catch(()=>({}))};
      await j('PUT','/custom-fields',{fields:[{label:'Ref '+X.slice(0,20),type:'text'}]});
      const o=(await j('POST','/organizations',{name:'Org '+X,website:'https://x.test/'+X,notes:X})).id;
      const cr=await j('POST','/contacts',{name:'Pers '+X,first_name:'Pers',last_name:X,company:'Org '+X,organization_id:o,email:'xss'+Date.now()+'@x.test',job_title:X,notes:X,tags:'t1,'+X.slice(0,30),city:X,custom:{ref:X}}); if(!cr.id) throw new Error('contact: '+JSON.stringify(cr)); const c=cr.id;
      const p=(await j('POST','/projects',{contact_id:c,name:'Proj '+X,notes:X,status:'active'})).id;
      await j('POST','/time_entries',{project_id:p,hours:1,description:X});
      await j('POST','/activities',{contact_id:c,type:'task',text:X,due_date:'2026-01-01'});
      const i=(await j('POST','/invoices',{contact_id:c,status:'sent',notes:X,internal_notes:X,po_number:X.slice(0,40),items:[{description:X,details:X,qty:1,unit_price:1000}]})).id;
      const q=(await j('POST','/quotes',{contact_id:c,notes:X,items:[{description:X,qty:1,unit_price:1000}]})).id;
      await j('POST','/expenses',{vendor:X,notes:X,amount:100,category:X.slice(0,30)});
      await j('POST','/deals',{title:'Deal '+X,lead_name:X,lead_company:X});
      await j('POST','/prospects',{org_name:'Pro '+X,first_name:X,notes:X});
      await j('POST','/catalog',{description:'Item '+X,details:X,unit_price:500});
      await j('POST','/find/saved',{name:'Saved '+X.slice(0,40),def:{entity:'people',search:{match:'all',rules:[{field:'name',op:'contains',value:X}]}}});
      const inv=await j('GET','/invoices/'+i), qu=await j('GET','/quotes/'+q), por=await j('POST','/contacts/'+c+'/portal',{});
      return {c,o,p,i,q,inv:inv.token,quote:qu.token,portal:por.url||por.link||por.token||''}}""", X)
    print('made', json.dumps(made)[:200])
    pages=['#/','#/contacts','#/contacts?tab=organizations',f"#/contact/{made['c']}",f"#/organization/{made['o']}",'#/projects',f"#/project/{made['p']}",'#/time','#/time/capture','#/invoices',f"#/invoice/{made['i']}",'#/quotes',f"#/quote/{made['q']}",
           '#/expenses','#/leads','#/tasks','#/prospects','#/products','#/reports','#/reports/clients','#/reports/payments','#/reports/builder','#/domains','#/settings','#/settings/business',f"#/statement/{made['c']}",
           '#/contacts?tab=people&f='+json.dumps({'e':'people','match':'all','rules':[{'field':'name','op':'contains','value':'Pers'}]}),'#/emails','#/credits']
    for h in pages:
        pg.evaluate(f"location.hash={h!r}"); pg.wait_for_timeout(700)
        if pg.evaluate('window.__xss||0'): hits.append(('ran', h)); pg.evaluate('window.__xss=0')
        if pg.locator('#main img[src="x"], #main svg[onload]').count(): hits.append(('tag made', h))
    # the command palette and the quick search show names too
    pg.keyboard.press('Control+k'); pg.wait_for_timeout(300); pg.keyboard.type('Pers'); pg.wait_for_timeout(700); pg.keyboard.press('Escape')
    pg.fill('#search','Pers'); pg.wait_for_timeout(900)
    if pg.evaluate('window.__xss||0'): hits.append(('ran','palette/search'))
    # what the client sees
    tok=lambda v: (re.search(r'[\w-]{16,}', v or '') or [None])[0] if v else None
    for path in [f"/pay/{made['inv']}", f"/quote/{made['quote']}", '/portal/'+(tok(made['portal']) or 'none')]:
        if 'None' in path or path.endswith('/none'): continue
        pg.goto(B+path); pg.wait_for_timeout(800)
        if pg.evaluate('window.__xss||0'): hits.append(('ran', path))
        if pg.locator('img[src="x"], svg[onload]').count(): hits.append(('tag made', path))
    br.close()
for h in hits: print(h)
print('XSS hits:', len(hits))
sys.exit(1 if hits else 0)
