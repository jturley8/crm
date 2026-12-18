import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1100,'height':900},accept_downloads=True); pg=ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.goto(B+'#/reports'); pg.wait_for_selector('#rcsv')
    with pg.expect_download() as d: pg.click('#rcsv')
    path=d.value.path(); txt=open(path,encoding='utf-8-sig').read(); print('csv bytes',len(txt),'has sections:',all(k in txt for k in ['Profit and loss','Receivables ageing','By client']))
    assert 'Profit and loss' in txt and 'Receivables ageing' in txt
    pg.emulate_media(media='print'); pg.wait_for_timeout(200)
    vis=pg.evaluate("[['#nav',getComputedStyle(document.querySelector('#nav')).display],['#topbar',getComputedStyle(document.querySelector('#topbar')).display],['.printhead',getComputedStyle(document.querySelector('.printhead')).display],['#rprint',getComputedStyle(document.querySelector('#rprint')).display]]")
    print('print media:',vis); assert dict(vis)['#nav']=='none' and dict(vis)['.printhead']!='none' and dict(vis)['#rprint']=='none'
    pg.pdf(path='/tmp/report.pdf'); pg.screenshot(path='/tmp/ui_print.png')
    print('ERRS',errs); b.close(); assert not errs
