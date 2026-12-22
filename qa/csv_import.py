import sys, tempfile, os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
csv="First Name,Last Name,Company,Email,Work Email 2,Mobile Phone,Office Phone,Website,Job Title\nAnna,Import,Acme CSV,anna@csv.example,anna.work@csv.example,212-555-0101,212-555-0102,https://anna.example,CFO\nBen,Import,Acme CSV,ben@csv.example;ben2@csv.example,,212-555-0103,,,CTO\n"
f=os.path.join(tempfile.mkdtemp(),'people.csv'); open(f,'w').write(csv)
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1360,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.add_init_script("localStorage.setItem('peek','0')"); pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); pg.keyboard.press('Escape')
    pg.goto(B+'#/settings'); pg.wait_for_timeout(600); pg.click('#t-data'); pg.wait_for_selector('#csvFile')
    pg.set_input_files('#csvFile', f); pg.wait_for_selector('.csvprev')
    sel=pg.locator('.csvprev th select'); n=sel.count(); vals=[sel.nth(i).input_value() for i in range(n)]
    print('auto map',vals)
    assert vals[3]=='email' and vals[4]=='x_email' and vals[5]=='phone' and vals[6]=='x_phone', vals
    sel.nth(7).select_option('x_note')   # website -> notes
    pg.screenshot(path='/tmp/csv_map.png')
    pg.click('#csvCheck'); pg.wait_for_selector('.csvtiles')
    t=pg.inner_text('.csvtiles'); print(t.replace('\n',' '))
    assert pg.locator('.csvt.ok b').inner_text()=='2'
    pg.screenshot(path='/tmp/csv_tiles.png')
    pg.click('#csvGo'); pg.wait_for_selector('#csvOut:has-text("Done")')
    pg.goto(B+'#/contacts?tab=people&q=Anna'); pg.wait_for_timeout(800); pg.click('text=Anna Import'); pg.wait_for_timeout(800)
    body=pg.inner_text('#main'); print('detail has extras:', 'anna.work@csv.example' in body, '212' in body, 'anna.example' in body)
    assert 'anna.work@csv.example' in body and 'Website' in body
    print('ERRS',errs); assert not errs
