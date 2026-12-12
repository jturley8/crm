"""Read-only check of a live site: sign in, open every main screen, fail on script errors or error pages.
Env: STAGING_URL, STAGING_PASSWORD, optional STAGING_USER (default admin). Never creates or edits anything."""
import os, sys
from playwright.sync_api import sync_playwright
B=os.environ['STAGING_URL'].rstrip('/')+'/'; U0=os.environ.get('STAGING_USER') or 'admin'; P0=os.environ['STAGING_PASSWORD']
U, P = U0.strip(), P0.strip().strip('"').strip("'")   # pasted secrets often carry a newline, a space or the quotes from a shell command
if (U, P) != (U0, P0): print('note: removed spaces, line breaks or quotes around the saved sign-in details')
ROUTES=['','contacts','leads','tasks','emails','projects','time','quotes','invoices','products','recurring','expenses','reports','companies','settings']
bad=[]
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':1360,'height':860})
    pg.on('pageerror',lambda e:bad.append(('pageerror',str(e))))
    pg.on('response',lambda r:bad.append(('http %d'%r.status,r.url)) if r.status>=500 else None)
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',U); pg.fill('#pw',P); pg.click('#loginBtn')
    try: pg.wait_for_selector('#shell:not(.hidden)',timeout=15000)
    except Exception:          # say why sign-in failed, without printing the password
        why = (pg.locator('#loginErr').inner_text() or '').strip() if pg.locator('#loginErr').count() else ''
        if pg.locator('#codeRow:not(.hidden)').count() and pg.locator('#codeRow').is_visible(): why = 'this account uses two-factor sign-in, so the check cannot sign in (use an account without two-factor, or switch it off on staging)'
        print(f'could not sign in as {U!r}: {why or "no message shown"}'); sys.exit(1)
    pg.wait_for_timeout(600); pg.keyboard.press('Escape')
    for r in ROUTES:
        pg.goto(B+'#/'+r); pg.wait_for_timeout(900)
        t=pg.inner_text('#main')
        if not t.strip() or 'Something went wrong' in t: bad.append(('empty or error screen','#/'+r))
    b.close()
print('issues:',bad); sys.exit(1 if bad else 0)
