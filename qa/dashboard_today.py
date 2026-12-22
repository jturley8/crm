# Dashboard: the Today list comes first, most urgent first, each with one button; money tiles link to invoices;
# the layout rearranges by the space it has (side by side when wide, stacked when narrow).
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.goto(B+'#/'); pg.wait_for_selector('.dash .todaylist')
    order=pg.evaluate("[...document.querySelectorAll('.todaylist li')].map(l=>l.className)"); print('order',order)
    rank={'bad':0,'warn':1,'info':2,'mute':3}; assert order and [rank[c] for c in order]==sorted(rank[c] for c in order), order
    assert pg.evaluate("[...document.querySelectorAll('.todaylist li')].every(l=>l.querySelector('a.btn[href^=\"#/\"], button[data-tdopen][aria-expanded]') && l.querySelector('.td').textContent.trim())")
    first=pg.evaluate("[...document.querySelector('.dash').children].map(e=>e.className)"); print('sections',first)
    assert first.index('dtop')<first.index('dlower')
    tiles=pg.evaluate("[...document.querySelectorAll('.dmtiles a.dmt')].map(a=>[a.getAttribute('href'), a.querySelector('.dmn').textContent])"); print('tiles',tiles)
    assert [t[0] for t in tiles]==['#/invoices','#/invoices?status=overdue','#/reports'] and all(t[1] for t in tiles)
    # no stretched rows: each Today row fills its card
    w=pg.evaluate("[document.querySelector('.todaylist').clientWidth, document.querySelector('.todaylist li').offsetWidth]"); assert abs(w[0]-w[1])<2, w
    def cols(sel): return pg.evaluate(f"getComputedStyle(document.querySelector('{sel}')).gridTemplateColumns.split(' ').length")
    pg.set_viewport_size({'width':1920,'height':1000}); pg.wait_for_timeout(300)
    assert cols('.dtop')==2 and cols('.dmtiles')==1, ('wide', cols('.dtop'), cols('.dmtiles'))
    pg.set_viewport_size({'width':1100,'height':900}); pg.wait_for_timeout(300)
    assert cols('.dtop')==1 and cols('.dmtiles')==3 and cols('.dlower')==2, ('laptop', cols('.dtop'), cols('.dmtiles'), cols('.dlower'))
    pg.set_viewport_size({'width':390,'height':844}); pg.wait_for_timeout(300)
    assert cols('.dmtiles')==1 and cols('.dlower')==1
    ov=pg.evaluate("document.documentElement.scrollWidth-innerWidth"); assert ov<=1, ('sideways scroll on a phone', ov)
    print('ERRS',errs); assert not errs
    print('dashboard ok'); br.close()
