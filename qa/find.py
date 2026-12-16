# Find: build a search with conditions and a group on desktop and phone, sort, change columns, save it, reopen it, export, delete it.
import sys, zipfile, io
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else 'http://localhost:3951/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for W in (1360, 440):
        ctx=b.new_context(viewport={'width':W,'height':950},accept_downloads=True); pg=ctx.new_page()
        pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
        import time; tag='FindQA'+str(W)+str(int(time.time()*1000)%100000)
        pg.evaluate("""async(t)=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
          const a=(await j('/contacts',{name:t+' Alpha',city:t+'ville',currency:'USD',country:'US'})).id; await j('/contacts',{name:t+' Beta',city:t+'ville',currency:'USD',country:'US'});
          await j('/invoices',{contact_id:a,status:'sent',items:[{description:'QA work',qty:1,unit_price:123400}]})}""", tag)
        pg.goto(B+'#/find?e=people'); pg.wait_for_selector('.fdrule select[data-k=field]')
        r=pg.locator('.fdrule').first; r.locator('select[data-k=field]').select_option('city'); r=pg.locator('.fdrule').first; r.locator('select[data-k=op]').select_option('is')
        r=pg.locator('.fdrule').first; r.locator('input[data-k=value]').fill((tag+'ville').lower()); pg.wait_for_timeout(900)
        assert pg.text_content('#fdCount').startswith('2 people'), pg.text_content('#fdCount')
        pg.click('.fdgroup.top > .fdadd [data-act=addgroup]'); pg.wait_for_timeout(300)
        g=pg.locator('.fdgroup:not(.top)').first
        g.locator('.fdrule').nth(0).locator('select[data-k=field]').select_option('owed'); g=pg.locator('.fdgroup:not(.top)').first
        g.locator('.fdrule').nth(0).locator('select[data-k=op]').select_option('gte'); g.locator('.fdrule').nth(0).locator('input[data-k=value]').fill('1,234')
        g.locator('.fdrule').nth(1).locator('select[data-k=field]').select_option('name'); g=pg.locator('.fdgroup:not(.top)').first
        g.locator('.fdrule').nth(1).locator('input[data-k=value]').fill('nobody-at-all'); pg.wait_for_timeout(900)
        assert pg.text_content('#fdCount').startswith('1 person'), pg.text_content('#fdCount')
        assert tag+' Alpha' in pg.inner_text('#fdOut')
        pg.locator('.fdgroup:not(.top) .fdghead select[data-k=match]').select_option('all'); pg.wait_for_timeout(900)
        assert pg.text_content('#fdCount').startswith('0 people'), pg.text_content('#fdCount')
        pg.locator('.fdgroup:not(.top) .fdghead select[data-k=match]').select_option('any'); pg.wait_for_timeout(900)
        # reload keeps the search
        pg.reload(); pg.wait_for_selector('#fdOut table'); assert pg.text_content('#fdCount').startswith('1 person')
        if W>600:
            pg.click('#fdCols > summary'); pg.check('#fdCols input[value=last_invoice]'); pg.wait_for_timeout(800); pg.click('#fdCols > summary')
            assert 'Last invoice' in pg.inner_text('#fdOut thead')
            pg.click('#fdOut th[data-sort=name]'); pg.wait_for_timeout(600); assert 'ascending' in (pg.get_attribute('#fdOut th[data-sort=name]','aria-sort') or '')
        with pg.expect_download() as d: pg.click('#fdXlsx')
        assert 'xl/worksheets/sheet1.xml' in zipfile.ZipFile(io.BytesIO(open(d.value.path(),'rb').read())).namelist()
        with pg.expect_download() as d: pg.click('#fdCsv')
        assert tag.encode()+b' Alpha' in open(d.value.path(),'rb').read()
        pg.click('#fdSave > summary'); pg.click('#fdSave [data-save=new]'); pg.wait_for_selector('#modalRoot [name=name]')
        pg.fill('#modalRoot [name=name]', tag+' owing'); pg.keyboard.press('Enter'); pg.wait_for_timeout(900)
        assert pg.text_content('#main h1').strip()==tag+' owing', pg.text_content('#main h1')
        pg.goto(B+'#/find?e=invoices'); pg.wait_for_selector('.fdrule')
        pg.click('#fdSaved > summary'); pg.click(f'#fdSaved a:has-text("{tag} owing")'); pg.wait_for_timeout(1200)
        assert pg.text_content('#fdCount').startswith('1 person'), pg.text_content('#fdCount')
        pg.click('#fdSave > summary'); pg.click('#fdSave [data-save=delete]'); pg.click('#modalRoot button:has-text("Delete")'); pg.wait_for_timeout(900)
        assert pg.text_content('#main h1').strip()=='Find'
        sw=pg.evaluate('document.documentElement.scrollWidth'); assert sw<=W+2, ('page wider than the screen', W, sw)
        print(W,'ok'); ctx.close()
    b.close()
print('ERRS', errs)
