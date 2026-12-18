import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.evaluate("""async()=>{for(let i=0;i<130;i++) await fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Pg Person '+String(i).padStart(3,'0')})})}""")
    pg.goto(B+'#/contacts?tab=people'); pg.wait_for_selector('tr[data-href^="#/contact/"]'); pg.wait_for_timeout(500)
    vis=lambda: pg.evaluate("[...document.querySelectorAll('#main tbody tr')].filter(r=>!r.hidden).length")
    tot=pg.evaluate("document.querySelectorAll('#main tbody tr').length"); print('total',tot,'visible',vis()); assert tot>=130 and vis()==100
    pg.click('.pgmore [data-m=more]'); assert vis()==200 or vis()==tot, vis()
    pg.reload(); pg.wait_for_selector('.pgmore'); pg.wait_for_timeout(400); assert vis()==100
    pg.click('.pgmore [data-m=all]'); assert vis()==tot
    print('ERRS',errs); assert not errs
