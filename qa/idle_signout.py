# Signing out when idle: asks a minute before, "Stay" keeps you in, no answer signs you out and says why, half-typed work is still there after signing back in, tabs share one clock.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); cx=br.new_context(viewport={'width':1280,'height':900}); errs=[]
    def page(): g=cx.new_page(); g.on('pageerror',lambda e: errs.append(str(e))); return g
    pg=page(); pg.clock.install(); MIN=60
    def signin(g=None):
        g=g or pg; g.wait_for_selector('#login:not(.hidden)'); g.fill('#email','admin'); g.fill('#pw','testpassword123'); g.click('#loginBtn'); g.wait_for_selector('#shell:not(.hidden)')
    go=lambda m,g=None: (g or pg).clock.fast_forward(int(m*MIN*1000)); asking=lambda g=None: (g or pg).locator('.idlebox[open]').count()==1; real=lambda s=.5: __import__('time').sleep(s)
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden)'); assert not pg.is_visible('#loginNote'); signin()
    pg.goto(B+'#/settings'); pg.wait_for_selector('#outCard'); assert pg.input_value('#idleSel')=='120' and pg.input_value('#daysSel')=='14'
    pg.select_option('#idleSel','30'); real(); pg.clock.run_for(300); pg.reload(); pg.wait_for_selector('#outCard');
    if SHOT: real(); pg.keyboard.press('Escape'); pg.locator('#outCard').screenshot(path=SHOT+'/idle_card.png')
    assert pg.input_value('#idleSel')=='30'
    # asked a minute before; moving the mouse is not an answer, the button and Escape are
    go(28); pg.clock.run_for(1500); assert not asking(); go(1.2); pg.clock.run_for(1500); assert asking(); pg.mouse.move(300,300); pg.mouse.move(320,340); pg.clock.run_for(1500); assert asking()
    if SHOT: pg.screenshot(path=SHOT+'/idle_ask.png')
    assert pg.evaluate("document.activeElement.hasAttribute('data-stay')"); pg.click('[data-stay]'); assert not asking()
    go(29.3); pg.clock.run_for(1500); assert asking(); pg.keyboard.press('Escape'); assert not asking() and pg.is_visible('#shell')
    # ordinary use starts the count again
    go(20); pg.mouse.move(100,100); go(20); pg.clock.run_for(1500); assert not asking() and pg.is_visible('#shell')
    # another tab in use keeps this one signed in; when nobody answers, both go
    t2=page(); t2.goto(B+'#/contacts'); t2.wait_for_selector('#shell:not(.hidden)')          # the pretend clock is one for all tabs
    go(20); t2.mouse.move(50,50); t2.mouse.move(60,60); real(); go(15); pg.clock.run_for(1500); assert not asking() and pg.is_visible('#shell'); t2.close()
    # half-typed work survives signing back in on the same page
    pg.goto(B+'#/tasks'); pg.click('#newTask'); pg.wait_for_selector('#main [name=text]'); pg.fill('#main [name=text]','Half a thought'); go(29.2); pg.clock.run_for(1500); assert asking(); go(1); pg.clock.run_for(1500)
    pg.wait_for_selector('#login:not(.hidden)'); assert not asking() and not pg.is_visible('#shell'); n=pg.inner_text('#loginNote'); print(n); assert '30 minutes' in n
    if SHOT: pg.screenshot(path=SHOT+'/idle_out.png')
    real(); assert pg.evaluate("fetch('/api/contacts').then(r=>r.status)")==401; signin(); real(); assert pg.input_value('#main [name=text]')=='Half a thought' and not pg.is_visible('#loginNote')
    # with nothing typed the page is cleared, and signing back in opens it again. A computer that slept through it goes straight out, even if the mouse moves first
    pg.goto(B+'#/contacts'); pg.wait_for_selector('#main h1'); real(); pg.clock.pause_at(pg.evaluate('Date.now()')/1000+3600); pg.mouse.move(200,200); pg.wait_for_selector('#login:not(.hidden)'); assert pg.inner_html('#main')==''; pg.clock.resume(); signin(); pg.wait_for_selector('#main h1'); assert '#/contacts' in pg.url
    # never
    pg.goto(B+'#/settings'); pg.wait_for_selector('#outCard'); pg.select_option('#idleSel','0'); real(); go(600); pg.clock.run_for(1500); assert not asking() and pg.is_visible('#shell'); pg.select_option('#idleSel','120'); real()
    # signing out by hand: no message
    pg.set_viewport_size({'width':390,'height':800}); go(119.2); pg.clock.run_for(1500); assert asking(); b=pg.locator('.idlebox').bounding_box(); assert b['x']>=0 and b['x']+b['width']<=390
    if SHOT: pg.screenshot(path=SHOT+'/idle_m.png')
    pg.click('[data-out]'); pg.wait_for_selector('#login:not(.hidden)'); assert not pg.is_visible('#loginNote') and not asking()
    print('ERRS',errs); assert not errs; print('idle sign-out ok'); br.close()
