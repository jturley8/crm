# Moving between pages must not leave page-wide listeners behind (menus once added one each, every time), and menus must still close on a click elsewhere.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
PAGES=['#/contacts','#/contact/2','#/organization/1','#/projects','#/project/1','#/invoices','#/invoice/1','#/quotes','#/time','#/expenses','#/leads','#/tasks','#/products','#/']
COUNT="""(()=>{window.__n=0;for(const T of [Document.prototype,Window.prototype,EventTarget.prototype]){if(!Object.hasOwn(T,'addEventListener'))continue;const add=T.addEventListener;
T.addEventListener=function(type,fn,o){if((this===document||this===window||this===undefined)&&!(o&&o.once)&&!(o&&o.signal&&o.signal.aborted)){window.__n++;if(o&&o.signal)o.signal.addEventListener('abort',()=>window.__n--,{once:true})}return add.call(this||window,type,fn,o)}}
const rm=EventTarget.prototype.removeEventListener;EventTarget.prototype.removeEventListener=function(t,f,o){if(this===document||this===window)window.__n--;return rm.call(this,t,f,o)}})()"""
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':800}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e))); pg.add_init_script(COUNT)
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    def tour():
        for u in PAGES: pg.goto(B+u); pg.wait_for_timeout(500)
        return pg.evaluate('window.__n')
    first=tour(); later=[tour(),tour()]
    print('page-wide listeners after each tour',first,later); assert first>10, 'the counter works'; assert max(later)<=first, 'listeners pile up as you move around'
    seen=0
    for u in ['#/contacts','#/contact/2','#/invoices','#/products','#/users']:
        pg.goto(B+u); pg.wait_for_timeout(700)
        for i in range(min(pg.locator('#main details[data-shut] > summary').count(),6)):
            s=pg.locator('#main details[data-shut] > summary').nth(i)
            if not s.is_visible(): continue
            isopen=lambda: s.evaluate('e=>e.parentElement.open')
            s.click(); assert isopen(), (u,i,'menu did not open')
            pg.locator('#main h1').first.click(position={'x':2,'y':2}); assert not isopen(), (u,i,'menu stayed open after a click elsewhere'); seen+=1
    print('menus checked',seen); assert seen>=5
    print('ERRS',errs); assert not errs
    print('menu listeners ok'); br.close()
