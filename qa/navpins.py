# Pinned pages: choose pages to pin, they appear at the top of the sidebar, follow the current page, survive a reload, and can be unpinned.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':800}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    pg.evaluate("localStorage.removeItem('navPins')"); pg.reload(); pg.wait_for_selector('#shell:not(.hidden)')
    assert pg.locator('#pinBox .pinadd').is_visible() and pg.locator('#pinBox a.pin').count()==0
    pg.click('#pinBox .pinadd'); pg.wait_for_selector('#modalRoot .modal, #modalRoot [role=dialog]')
    for lab in ['Invoices','Contacts']: pg.locator('#modalRoot label').filter(has_text=lab).first.click()
    pg.locator('#modalRoot button:has-text("Save")').click(); pg.wait_for_timeout(300)
    pins=pg.evaluate("[...document.querySelectorAll('#pinBox a.pin')].map(a=>a.getAttribute('href'))"); print('pins',pins)
    assert pins==['#/contacts','#/invoices'], 'pins keep the sidebar order'
    pg.click('#pinBox a.pin[href="#/invoices"]'); pg.wait_for_timeout(500)
    assert pg.evaluate("location.hash").startswith('#/invoices')
    on=pg.evaluate("[document.querySelector('#pinBox a.pin[href=\"#/invoices\"]').classList.contains('on'), document.querySelector('#pinBox a.pin[href=\"#/contacts\"]').classList.contains('on')]"); print('on',on); assert on==[True,False]
    pg.reload(); pg.wait_for_selector('#shell:not(.hidden)'); assert pg.locator('#pinBox a.pin').count()==2, 'pins survive a reload'
    # the command palette lists each page once
    dup=pg.evaluate("(()=>{const h=[...document.querySelectorAll('#nav a[href^=\"#/\"]:not(.pin)')].map(a=>a.getAttribute('href'));return h.length-new Set(h).size})()"); assert dup==0
    pg.click('#pinBox .pinhead .pinedit'); pg.wait_for_selector('#modalRoot label')
    for lab in ['Invoices','Contacts']: pg.locator('#modalRoot label').filter(has_text=lab).first.click()
    pg.locator('#modalRoot button:has-text("Save")').click(); pg.wait_for_timeout(300)
    assert pg.locator('#pinBox a.pin').count()==0 and pg.locator('#pinBox .pinadd').is_visible(), 'unpinning everything shows the Pin pages button again'
    # phones keep the bottom bar; pins are not shown in the phone header
    pg.set_viewport_size({'width':390,'height':844}); pg.wait_for_timeout(300); assert not pg.locator('#pinBox').is_visible()
    print('ERRS',errs); assert not errs
    print('navpins ok'); br.close()
