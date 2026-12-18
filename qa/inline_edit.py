# Edit in place on a person's and an organization's page: change, save with Enter or by clicking away, cancel with Esc, add a missing field.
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
      const o=(await j('/organizations',{name:'Ie Org '+Date.now()})).id; const c=(await j('/contacts',{first_name:'Ina',last_name:'Edit',organization_id:o,currency:'USD',country:'US',rate:10000})).id; return {c,o}}""")
    api=lambda u: pg.evaluate(f"fetch('/api{u}').then(r=>r.json())")
    pg.goto(B+f"#/contact/{ids['c']}"); pg.wait_for_selector('.ie[data-ie=rate]')
    pg.click('.ie[data-ie=rate]'); pg.fill('.ie[data-ie=rate] input','175'); pg.keyboard.press('Enter'); pg.wait_for_timeout(500)
    assert api(f"/contacts/{ids['c']}")['rate']==17500; assert '$175.00/h' in pg.inner_text('.ie[data-ie=rate]'), pg.inner_text('.ie[data-ie=rate]')
    pg.click('.ie[data-ie=job_title]') if pg.locator('.ie[data-ie=job_title]:visible').count() else pg.click('[data-addf]:has-text("job title")')
    pg.fill('.ie[data-ie=job_title] input','Office manager'); pg.click('#main h1'); pg.wait_for_timeout(500)       # clicking away saves
    assert api(f"/contacts/{ids['c']}")['job_title']=='Office manager'
    pg.click('.ie[data-ie=job_title]'); pg.fill('.ie[data-ie=job_title] input','Nope'); pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    assert api(f"/contacts/{ids['c']}")['job_title']=='Office manager' and pg.inner_text('.ie[data-ie=job_title]')=='Office manager'
    pg.click('[data-addf]:has-text("Add tax ID")'); pg.fill('.ie[data-ie=tax_id] input','US-99'); pg.keyboard.press('Enter'); pg.wait_for_timeout(500)
    assert api(f"/contacts/{ids['c']}")['tax_id']=='US-99'
    pg.click('.ie[data-ie=locale]'); pg.select_option('.ie[data-ie=locale] select','en-GB'); pg.wait_for_timeout(900)
    assert api(f"/contacts/{ids['c']}")['locale']=='en-GB'
    pg.click('.ie[data-ie=rate]'); pg.fill('.ie[data-ie=rate] input','abc'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    assert pg.locator('.ie[data-ie=rate] input').count()==1, 'a bad amount stays open to fix'; pg.keyboard.press('Escape')
    pg.goto(B+f"#/organization/{ids['o']}"); pg.wait_for_selector('.kv[data-ie-url]', state='attached'); pg.wait_for_timeout(400)
    pg.click('[data-addf]:has-text("website")'); pg.fill('.ie[data-ie=website] input','ieorg.example'); pg.keyboard.press('Enter'); pg.wait_for_timeout(900)
    assert api(f"/organizations/{ids['o']}")['website']=='ieorg.example'
    pg.click('[data-addf]:has-text("notes")'); pg.fill('.ie[data-ie=notes] textarea','Line one\nLine two'); pg.click('#main h1'); pg.wait_for_timeout(500)
    assert api(f"/organizations/{ids['o']}")['notes']=='Line one\nLine two'
    pg.screenshot(path='/tmp/ie.png')
    print('ERRS',errs); assert not errs
