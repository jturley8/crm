import sys, time
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for W,H in [(1280,860),(440,956)]:
        pg=b.new_context(viewport={'width':W,'height':H},has_touch=W<900).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
        pg.click('#userBtn'); pg.click('#userPop a[href="#/account"]'); pg.wait_for_selector('#prof')
        assert 'Your profile' in pg.inner_text('#main h1')
        first='Jason' if W>900 else 'Jay'
        pg.fill('#prof [name=first_name]',first); pg.fill('#prof [name=last_name]','Turley'); pg.fill('#prof [name=job_title]','IT consultant'); pg.fill('#prof [name=phone]','+1 310 555 0100')
        # typing a new email doesn't move anything; the password is asked for in a pop-up on Save
        top=lambda: pg.evaluate("[...document.querySelectorAll('#prof input')].map(e=>Math.round(e.getBoundingClientRect().top)).join(',')")
        before=top(); pg.fill('#prof [name=email]','a.really.long.address.for.testing@boxtobox-consulting.example.com'); assert top()==before, (before, top())
        assert pg.locator('#prof [name=current]').count()==0
        pg.click('#profSave'); pg.wait_for_selector('#modalRoot input[name=current]'); pg.click('#modalRoot [data-x]')
        pg.wait_for_timeout(300); assert pg.locator('#modalRoot input[name=current]').count()==0
        pg.fill('#prof [name=email]','admin')
        pg.click('#profSave')
        end=time.time()+6
        while time.time()<end and first+' Turley' not in pg.text_content('#userWho'): pg.wait_for_timeout(150)
        print(W, pg.text_content('#userWho').replace('\n',' | ')); assert first+' Turley' in pg.text_content('#userWho')
        if W<900:
            w=pg.evaluate("document.querySelector('#prof [name=first_name]').getBoundingClientRect().width"); print('field width',w); assert w>W*0.85, w
        pg.screenshot(path=f'/tmp/profile{W}.png')
    print('ERRS',errs); assert not errs
