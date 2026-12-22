# Sales by client and Payments received: open, change period, export to Excel and CSV; invoice search shows why each invoice matched.
import sys, zipfile, io
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    ctx=b.new_context(viewport={'width':1360,'height':950},accept_downloads=True); pg=ctx.new_page()
    pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      const c=(await j('/contacts',{name:'Rep Client '+Date.now(),currency:'USD',country:'US'})).id; const i=(await j('/invoices',{contact_id:c,status:'sent',items:[{description:'Quarterly firewall audit',qty:1,unit_price:42000}]})).id;
      await j('/payments/receive',{contact_id:c,amount:42000,reference:'QA-REF-991',allocations:[{invoice_id:i,amount:42000}]})}""")
    pg.goto(B+'#/reports'); pg.wait_for_selector('#main a[href="#/reports/clients"]'); pg.click('#main a[href="#/reports/clients"]'); pg.wait_for_selector('.rptab')
    assert 'Rep Client' in pg.inner_text('#main')
    pg.select_option('#rpPreset','last_year'); pg.wait_for_timeout(900); assert 'last_year' == pg.eval_on_selector('#rpPreset','e=>e.value'), 'period kept'
    pg.select_option('#rpPreset','this_year'); pg.wait_for_timeout(900)
    for label,ext in [('Export to Excel','xlsx'),('CSV','csv')]:
        with pg.expect_download() as d: pg.click(f'#main a:has-text("{label}")')
        data=open(d.value.path(),'rb').read(); print(label, d.value.suggested_filename, len(data))
        assert d.value.suggested_filename.endswith('.'+ext)
        if ext=='xlsx': assert 'xl/worksheets/sheet1.xml' in zipfile.ZipFile(io.BytesIO(data)).namelist()
        else: assert b'Rep Client' in data
    pg.goto(B+'#/reports/payments'); pg.wait_for_selector('.rptab >> text=QA-REF-991')      # not just any table: the last report's is still there until this one loads
    with pg.expect_download() as d: pg.click('#main a:has-text("Export to Excel")')
    assert len(zipfile.ZipFile(d.value.path()).namelist())>=8
    pg.goto(B+'#/invoices'); pg.wait_for_selector('#invFilt input[name=q]'); pg.fill('#invFilt input[name=q]','firewall'); pg.keyboard.press('Enter'); pg.wait_for_timeout(900)
    assert 'Line: Quarterly firewall audit' in pg.inner_text('#main'), pg.inner_text('#main')[:500]
    pg.fill('#invFilt input[name=q]','QA-REF-991'); pg.keyboard.press('Enter'); pg.wait_for_timeout(900)
    assert 'Payment reference: QA-REF-991' in pg.inner_text('#main')
    print('ERRS',errs); assert not errs
