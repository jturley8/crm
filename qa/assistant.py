# The assistant panel against a stand-in Claude API (qa/mock_claude.py, started by qa/run.sh)
import sys, time
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
def until(pg, js, t=10):
    end=time.time()+t
    while time.time()<end:
        if pg.evaluate(js): return True
        pg.wait_for_timeout(150)
    raise AssertionError('timed out: '+js)
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for W,H in [(1280,860),(440,956)]:
        ctx=b.new_context(viewport={'width':W,'height':H},has_touch=W<900); ctx.grant_permissions(['clipboard-read','clipboard-write'])
        pg=ctx.new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(500); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
        pg.wait_for_selector('#aiBtn:not(.hidden)'); pg.click('#aiBtn'); pg.wait_for_selector('#aiPanel.open')
        pg.click('[data-aisug="Who owes me money right now?"]')
        until(pg, "!!document.querySelector('#aiLog .aimsg.ai:not(.pending) a[href^=\"#/invoice/\"]')")
        print(W, 'answer:', pg.inner_text('#aiLog .aimsg.ai').replace('\n',' | '))
        pg.fill('#aiIn','Draft a first email to Seed Architects'); pg.press('#aiIn','Enter')
        until(pg, "!!document.querySelector('#aiLog .aidraft')")
        assert 'IT support for Seed Architects' in pg.inner_text('.aidraft')
        pg.screenshot(path=f'/tmp/ai{W}.png')
        pg.click('[data-aisend="0"]'); pg.wait_for_selector('#modalRoot input[name=subject]')
        assert pg.input_value('#modalRoot input[name=subject]')=='IT support for Seed Architects', 'composer starts from the draft'
        pg.click('#modalRoot [data-x]')
        pg.click('#aiNew'); assert pg.locator('[data-aisug]').count()>0
        pg.keyboard.press('Escape'); until(pg, "!document.querySelector('#aiPanel.open')")
        if W>900:
            pg.goto(B+'#/settings/general'); pg.wait_for_selector('#aiCard h3'); pg.wait_for_timeout(300)
            txt=pg.inner_text('#aiCard'); print('settings:', txt[:90].replace('\n',' ')); assert 'Switched on' in txt and 'questions' in txt
            pg.select_option('#aiModel','claude-haiku-5-5'); pg.wait_for_timeout(400)
            assert pg.evaluate("fetch('/api/assistant/status').then(r=>r.json()).then(j=>j.model)")=='claude-haiku-5-5'
            pg.select_option('#aiModel','claude-sonnet-5-5'); pg.wait_for_timeout(300)
        ctx.close()
    print('ERRS',errs); assert not errs
