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
    print('ERRS',errs); assert not errs
    print('contrast ok'); br.close()
