# Settings › Appearance › Contrast: Soft, Standard and Strong change field borders and stay chosen after a reload.
import sys
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1280,'height':800}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)')
    fb=lambda: pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--field-border').trim()")
    assert pg.evaluate("document.documentElement.dataset.contrast")=='standard'
    seen={}
    for v in ['soft','strong','standard']:
        pg.goto(B+'#/settings'); pg.wait_for_selector('#contrastSeg'); pg.click(f'#contrastSeg [data-contrast="{v}"]'); pg.wait_for_timeout(300)
        assert pg.evaluate("document.documentElement.dataset.contrast")==v
        assert pg.locator(f'#contrastSeg [data-contrast="{v}"]').get_attribute('aria-pressed')=='true'
        seen[v]=fb()
    print(seen); assert len(set(seen.values()))==3, 'each level has its own field border'
    pg.click('#contrastSeg [data-contrast="strong"]'); pg.reload(); pg.wait_for_selector('#shell:not(.hidden)')
    assert pg.evaluate("document.documentElement.dataset.contrast")=='strong', 'choice survives a reload'
    pg.goto(B+'#/settings'); pg.wait_for_selector('#contrastSeg'); pg.click('#contrastSeg [data-contrast="standard"]')
    # keyboard: choosing keeps focus on the button just used, so Tab carries on from there
    for sel in ['#contrastSeg [data-contrast="soft"]','#modeSeg [data-mode="dark"]','#swatches [data-accent="#2f62e8"]','#contrastSeg [data-contrast="standard"]','#modeSeg [data-mode="light"]']:
        pg.focus(sel); pg.keyboard.press('Enter'); pg.wait_for_timeout(200)
        assert pg.evaluate("s=>document.activeElement===document.querySelector(s)&&document.activeElement.getAttribute('aria-pressed')==='true'",sel), ('focus lost after choosing',sel)
        assert pg.evaluate("s=>document.querySelector(s).parentElement.querySelectorAll('.on').length",sel)==1, ('one choice marked',sel)
    # the Contrast buttons themselves must stay readable in dark mode (they once picked up the light colours)
    pg.click('#modeSeg [data-mode="dark"]'); pg.wait_for_timeout(200)
    cols=pg.evaluate("[...document.querySelectorAll('#contrastSeg button:not(.on)')].map(b=>getComputedStyle(b).color)"); plain=pg.evaluate("getComputedStyle(document.querySelector('#modeSeg button:not(.on)')).color"); print(cols,plain)
    assert all(c==plain for c in cols), 'contrast buttons do not match the other buttons in dark mode'
    pg.click('#modeSeg [data-mode="light"]')
    print('ERRS',errs); assert not errs
    print('contrast ok'); br.close()
