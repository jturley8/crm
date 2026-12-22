# Receive payment across two invoices with the rest kept as credit, use the credit on a third, write off a fourth — through the screens.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':1000}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    ids=pg.evaluate("""async()=>{const j=(u,b)=>fetch('/api'+u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
      const c=(await j('/contacts',{name:'Mq Payer',country:'US',currency:'USD'})).id, mk=async (a,d)=>(await j('/invoices',{contact_id:c,status:'sent',issue_date:d,due_date:d,items:[{description:'W',qty:1,unit_price:a}]})).id;
      return {c, a:await mk(10000,'2026-01-01'), b:await mk(5000,'2026-02-01'), x:await mk(3000,'2026-03-01'), w:await mk(7000,'2026-04-01')}}""")
    pg.goto(B+f"#/contact/{ids['c']}"); pg.wait_for_selector('.sumstrip.glance')
    if not pg.locator('#recvPay').is_visible(): pg.click('.recmore > summary')
    pg.click('#recvPay'); pg.wait_for_selector('#modalRoot form.recv')
    pg.fill('#modalRoot [name=amount]','250'); pg.wait_for_timeout(200)
    vals=pg.eval_on_selector_all('#modalRoot .al','els=>els.map(e=>e.value)'); print('spread',vals); assert vals[:2]==['100.00','50.00'], vals
    pg.fill('#modalRoot .al >> nth=2',''); pg.fill('#modalRoot .al >> nth=3',''); pg.wait_for_timeout(100)
    assert pg.locator('#keepRow:not(.hidden)').count()==1, 'offers to keep the rest as credit'
    pg.click('#modalRoot .btn.primary'); pg.wait_for_selector('#modalRoot form.recv', state='detached'); pg.wait_for_timeout(500)
    g=pg.inner_text('.sumstrip.glance'); print(g.replace('\n',' | ')); assert '$100.00' in g and 'of credit to use' in g, g
    pg.goto(B+f"#/invoice/{ids['x']}"); pg.wait_for_selector('#useCredit'); pg.click('#useCredit'); pg.wait_for_timeout(700)
    assert 'Paid' in pg.inner_text('#main h1'), pg.inner_text('#main h1')
    pg.goto(B+f"#/invoice/{ids['w']}"); pg.wait_for_selector('#main h1'); pg.click('#main details.menu:has(#writeOff) > summary'); pg.click('#writeOff')
    pg.wait_for_selector('#modalRoot form, form.formpage'); pg.click('#modalRoot .btn.primary'); pg.wait_for_timeout(700)
    assert 'Written Off' in pg.inner_text('#main h1') or 'written off' in pg.inner_text('#main h1').lower(), pg.inner_text('#main h1')
    print('ERRS',errs); assert not errs
