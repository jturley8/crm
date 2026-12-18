# Passkeys in a real browser with Chromium's virtual authenticator: add one on Your profile, sign out, sign in with it, remove it.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    ctx=b.new_context(viewport={'width':1360,'height':950}); pg=ctx.new_page()
    pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: errs.append(m.text) if m.type=='error' and 'status of 401' not in m.text else None)
    cdp=ctx.new_cdp_session(pg); cdp.send('WebAuthn.enable')
    cdp.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.goto(B+'#/account'); pg.wait_for_selector('#pkAdd'); pg.click('#pkAdd')
    pg.wait_for_selector('#modalRoot [name=password]'); pg.fill('#modalRoot [name=password]','testpassword123'); pg.fill('#modalRoot [name=name]','QA key'); pg.keyboard.press('Enter')
    pg.wait_for_selector('.pktab'); assert 'QA key' in pg.inner_text('#pkBox'), pg.inner_text('#pkBox')
    pg.evaluate("fetch('/api/logout',{method:'POST'})"); pg.wait_for_timeout(300); pg.goto(B); pg.wait_for_selector('#login:not(.hidden)')
    assert pg.is_visible('#pkLogin'); pg.click('#pkLogin'); pg.wait_for_selector('#shell:not(.hidden)', timeout=10000)
    pg.goto(B+'#/account'); pg.wait_for_selector('[data-pkdel]'); assert 'Last used' in pg.inner_text('#pkBox')
    pg.click('[data-pkdel]'); pg.click('#modalRoot button:has-text("Remove")'); pg.wait_for_timeout(800)
    assert not pg.locator('.pktab').count()
    print('passkey ok'); b.close()
print('ERRS', errs)
