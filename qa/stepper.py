import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':860}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.add_init_script("localStorage.setItem('peek','0')"); pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    for n in ('Alpha','Bravo','Charlie'):
        r=pg.evaluate("async n=>{const r=await fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:n+' Step',email:n.toLowerCase()+'@step.example'})});return r.status}",n); assert r==200,r
    pg.goto(B+'#/contacts?tab=people'); pg.wait_for_selector('tr[data-href^="#/contact/"]'); pg.wait_for_timeout(400)
    rows=pg.locator('tr[data-href^="#/contact/"]'); n=rows.count(); print('rows',n)
    rows.nth(1).locator('.nmc b').click(); pg.wait_for_selector('.stepper'); t=pg.inner_text('.stepper'); print('stepper:',t.replace('\n',' '))
    assert f'2 of {n}' in t
    url1=pg.url; pg.click('.stepper button[data-s="1"]'); pg.wait_for_selector('.stepper'); pg.wait_for_timeout(500)
    assert pg.url!=url1 and f'3 of {n}' in pg.inner_text('.stepper'), pg.inner_text('.stepper')
    pg.keyboard.press('['); pg.wait_for_timeout(700); assert f'2 of {n}' in pg.inner_text('.stepper')
    # opened some other way: falls back to the plain list
    pg.evaluate("sessionStorage.clear()"); pg.reload(); pg.wait_for_selector('.stepper', timeout=8000); print('fallback:',pg.inner_text('.stepper').replace('\n',' '))
    pg.screenshot(path='/tmp/stepper.png')
    print('ERRS',errs); assert not errs
