import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    def login(vp):
        pg=b.new_context(viewport=vp).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape'); return pg
    pg=login({'width':1360,'height':860})
    def opens_as_page(label, opener, path):
        pg.goto(B+path); pg.wait_for_timeout(600); opener()
        pg.wait_for_selector('form.formpage', timeout=5000)
        assert pg.locator('#modalRoot .back').count()==0, label+' opened as a pop-up'
        assert pg.locator('form.formpage .fp-grid').count()==1
        pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
        assert pg.locator('form.formpage').count()==0, label+' did not close on Cancel'
        print('ok page:',label)
    def quick(name): 
        def f(): pg.click('#quick summary'); pg.click(f'#quickPop button:has-text("{name}")')
        return f
    opens_as_page('person', lambda: pg.click('#new'), '#/contacts?tab=people')
    opens_as_page('organization', lambda: pg.click('#newOrg'), '#/contacts?tab=orgs')
    opens_as_page('lead', quick('Lead'), '#/')
    opens_as_page('project', quick('Project'), '#/')
    opens_as_page('expense', quick('Expense'), '#/')
    opens_as_page('invoice wizard', quick('Invoice'), '#/')
    opens_as_page('product', lambda: pg.click('#new'), '#/products')
    # save an organization end to end
    pg.goto(B+'#/contacts?tab=orgs'); pg.wait_for_timeout(500); pg.click('#newOrg'); pg.wait_for_selector('form.formpage')
    pg.fill('input[name=name]','Formpage Org Ltd'); pg.click('form.formpage button.primary >> nth=0'); pg.wait_for_timeout(1500)
    assert pg.locator('form.formpage').count()==0 and pg.locator('text=Formpage Org Ltd').count()>0, 'org not saved'
    print('ok save: organization')
    # settings forms
    pg.goto(B+'#/users'); pg.wait_for_timeout(700)
    pg.click('#addUser'); pg.wait_for_selector('form.formpage'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    assert pg.locator('form.formpage').count()==0; print('ok page: user')
    # phone width: no overflow, actions reachable
    m=login({'width':390,'height':844}); m.goto(B+'#/contacts?tab=people'); m.wait_for_timeout(600); m.click('#new'); m.wait_for_selector('form.formpage')
    assert not m.evaluate("document.documentElement.scrollWidth>innerWidth*1.01"), 'mobile overflow'
    assert m.is_visible('form.formpage button.primary >> nth=0'); print('ok mobile form')
    print('ERRS',errs); b.close(); assert not errs
