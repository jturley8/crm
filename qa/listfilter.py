# Filter on each list: build conditions on Contacts and Invoices (desktop and phone), apply, the list narrows, the chip shows
# and clears, a saved view keeps the filter, and the old Find address lands on the list.
import sys, time
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    tools=lambda: (pg.wait_for_selector('.bar.tbtitle'), pg.wait_for_timeout(400), pg.locator('.tbopt:visible').count() and not pg.locator('.bar.tbopen').count() and pg.click('.tbopt'))      # on a phone the tools are behind one button
    for W in (1360, 440):
        ctx=b.new_context(viewport={'width':W,'height':950}); pg=ctx.new_page()
        pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
        tag='LF'+str(W)+str(int(time.time()*1000)%100000)
        pg.evaluate("""async(t)=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
          const a=(await j('/contacts',{name:t+' Alpha',city:t+'ville',currency:'USD',country:'US'})).id; await j('/contacts',{name:t+' Beta',city:t+'ville',currency:'USD',country:'US'});
          await j('/invoices',{contact_id:a,status:'sent',items:[{description:t+' work',qty:1,unit_price:123400}]})}""", tag)
        pg.goto(B+'#/contacts?tab=people'); tools(); pg.wait_for_selector('.lfbtn'); pg.click('.lfbtn'); pg.wait_for_selector('.lfpanel .fdrule')
        def rule(i): return pg.locator('.lfpanel .fdrule').nth(i)
        rule(0).locator('select[data-k=field]').select_option('city'); rule(0).locator('select[data-k=op]').select_option('is'); rule(0).locator('input[data-k=value]').fill((tag+'ville').lower()); pg.wait_for_timeout(700)
        assert pg.text_content('.lfcount').startswith('2 people'), pg.text_content('.lfcount')
        pg.click('.lfpanel .fdgroup.top > .fdadd [data-act=add]'); pg.wait_for_timeout(200)
        rule(1).locator('select[data-k=field]').select_option('owed'); rule(1).locator('select[data-k=op]').select_option('gte'); rule(1).locator('input[data-k=value]').fill('1,234'); pg.wait_for_timeout(700)
        assert pg.text_content('.lfcount').startswith('1 person'), pg.text_content('.lfcount')
        pg.click('[data-lf=apply]'); pg.wait_for_selector('.lfchip'); pg.wait_for_timeout(500)
        txt=pg.inner_text('#main'); assert tag+' Alpha' in txt and tag+' Beta' not in txt, 'list narrowed'
        assert 'Filter' in pg.text_content('.lfbtn') and '2' in pg.text_content('.lfbtn .lfn')
        pg.reload(); pg.wait_for_selector('.lfchip'); assert tag+' Beta' not in pg.inner_text('#main'), 'filter kept in the address'
        pg.click('.lfchip button'); pg.wait_for_timeout(900); assert not pg.locator('.lfchip').count(); assert 'f=' not in pg.url, pg.url
        # invoices: a pick-list condition
        pg.goto(B+'#/invoices'); pg.wait_for_selector('.lfbtn',state='attached'); tools(); pg.click('.filtmenu > summary'); pg.click('.lfbtn'); pg.wait_for_selector('.lfpanel .fdrule')
        rule(0).locator('select[data-k=field]').select_option('lines'); rule(0).locator('input[data-k=value]').fill(tag+' work'); pg.wait_for_timeout(700)
        assert pg.text_content('.lfcount').startswith('1 invoice'), pg.text_content('.lfcount')
        pg.keyboard.press('Enter'); pg.wait_for_selector('.lfchip'); pg.wait_for_timeout(500)
        assert pg.locator('#main tbody tr').count()==1 or W<=600
        pg.goto(B+'#/find?e=projects'); pg.wait_for_timeout(800); assert '#/projects' in pg.url, pg.url
        sw=pg.evaluate('document.documentElement.scrollWidth'); assert sw<=W+2, ('page wider than the screen', W, sw)
        print(W,'ok'); ctx.close()
    b.close()
print('ERRS', errs)
