# Prospects: more columns (chosen separately for List and Grid), tabs, sector and city filters kept in the address, the board, bulk follow-ups, long lists, and a slow dashboard not drawing over it.
import sys,os,datetime,json
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    def login(u,w):
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(900); pg.keyboard.press('Escape')
    login('admin','testpassword123')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    for x in api('GET','/prospects'): api('DELETE',f"/prospects/{x['id']}")
    mk=lambda n,**k: api('POST','/prospects',{'org_name':n,**k})['id']
    a=mk('Pq Marlow',first_name='Nina',role='Director',email='nina@pq1.test',phone='310-555-0142',website='https://www.pq1.test/about',sector='Graphic design',city='Culver City',size_note='8 people',fit_reason='Hiring',status='new',next_follow_up=D(-2))
    b=mk('Pq Fable',email='t@pq2.test',sector='graphic design ',city='Venice',status='contacted',next_follow_up=D(3)); c=mk('Pq Hart',sector='Law',city='Venice',status='replied',next_follow_up=D(-1)); d=mk('Pq Gone',sector='Law',city='Venice',status='not_interested',next_follow_up=D(-9),website='javascript:alert(1)')
    ok=lambda t=500: pg.wait_for_timeout(t); shown=lambda: sorted(pg.evaluate("[...document.querySelectorAll('#main tbody tr, #main .vcard')].filter(r=>r.offsetParent).map(r=>r.querySelector('b').textContent.replace('Pq ',''))"))
    heads=lambda: pg.evaluate("[...document.querySelectorAll('#pTable thead th')].filter(t=>t.offsetParent&&t.textContent.trim()).map(t=>t.firstChild.textContent)")
    mode=lambda v: (pg.evaluate(f"document.querySelector('.seg[aria-label=View] [data-v={v}]').click()"),ok(700))
    pg.goto(B+'#/prospects'); pg.wait_for_selector('#pTable'); ok(700); print(heads()); assert heads()==['Prospect','Email','Phone','Website','Sector','City','Size','Status','Follow up']
    assert pg.get_attribute('#pTable tbody tr[data-id="%d"] .pc-website a'%a,'href')=='https://www.pq1.test/about' and pg.inner_text('#pTable tbody tr[data-id="%d"] .pc-website'%a)=='pq1.test'; assert not pg.locator('#pTable tbody tr[data-id="%d"] .pc-website a'%d).count(), 'only web links are links'
    # tabs and filters, kept by a refresh and by Back
    counts=pg.inner_text('.ptabs').split(); print(counts)
    pg.click('[data-tab=due]'); assert shown()==['Hart','Marlow'], shown(); pg.click('[data-tab=waiting]'); assert shown()==['Fable']; pg.click('[data-tab=all]')
    opts=pg.evaluate("[...document.querySelector('[data-f=sector]').options].map(o=>o.text)"); print(opts); assert 'Graphic design (2)' in opts or 'graphic design (2)' in opts, 'spelling variants count as one'
    pg.select_option('[data-f=sector]','graphic design'); assert shown()==['Fable','Marlow']; pg.select_option('[data-f=city]','culver city'); assert shown()==['Marlow']; assert 'sector=' in pg.url; pg.reload(); pg.wait_for_selector('#pTable'); ok(700); assert shown()==['Marlow'] and pg.input_value('[data-f=city]')=='culver city'
    pg.click('#pTable tbody tr:not(.hidden) .pc-size'); pg.wait_for_selector('#pNote'); pg.go_back(); pg.wait_for_selector('#pTable'); ok(700); assert shown()==['Marlow']
    pg.fill('#q','nothing like this'); assert pg.is_visible('#pNone') and shown()==[]; pg.click('#pClear'); assert len(shown())==4 and pg.input_value('#q')==''; pg.fill('#q','nina culver'); assert shown()==['Marlow'], 'words can be in different fields'; pg.fill('#q','')
    # List and Grid remember their own columns; more columns than fit scroll instead of being cut off
    pg.click('.viewmenu > summary'); pg.click('.colpick:not(.denspick):not(.svmenu) [data-reset]'); ok(200); assert len(heads())>=11 and pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; assert pg.locator('#pTable.wide').count()==1; pg.keyboard.press('Escape')
    mode('grid'); g=heads(); print(g); assert len(g)==17; pg.click('.viewmenu > summary'); pg.locator('.colpick:not(.denspick):not(.svmenu) label',has_text='Country').locator('input').uncheck(); assert 'Country' not in heads(); pg.reload(); pg.wait_for_selector('#pTable'); ok(700); assert 'Country' not in heads() and len(heads())==16
    # ticks: a row that a filter hides is no longer ticked; then a follow-up date for several at once
    mode('list'); pg.check('#cpAll'); pg.click('[data-tab=due]'); ok(200); print(pg.inner_text('#cbulkN')); assert pg.inner_text('#cbulkN').startswith('2 ')
    pg.click('#cbulk [data-b=prfollow]'); pg.fill('.modal [name=date]',D(5)); pg.click('.modal button.primary'); ok(1200); r={x['id']:x['next_follow_up'] for x in api('GET','/prospects')}; assert r[a]==r[c]==D(5) and r[b]==D(3) and r[d]==D(-9), r
    # board: the menu, dragging, and a question before Do not contact
    pg.goto(B+'#/prospects'); pg.wait_for_selector('#pTable'); ok(400); mode('board'); col=lambda k: pg.evaluate("k=>[...document.querySelectorAll(`.board .col[data-col=${k}] .vcard b`)].map(x=>x.textContent)",k); st=lambda i: api('GET',f'/prospects/{i}')['status']
    assert col('new')==['Pq Marlow'] and col('replied')==['Pq Hart']; pg.select_option(f'.vcard[data-id="{a}"] [data-mv]','meeting'); ok(900); assert col('meeting')==['Pq Marlow'] and st(a)=='meeting'
    pg.drag_and_drop(f'.vcard[data-id="{b}"] .vt','.board .col[data-col=replied] h3'); ok(1000); assert st(b)=='replied' and 'Pq Fable' in col('replied')
    pg.select_option(f'.vcard[data-id="{b}"] [data-mv]','do_not_contact'); ok(300); pg.locator('.modal button:not(.primary):not(.danger)').first.click(); ok(300); assert st(b)=='replied'
    pg.select_option('[data-f=sector]','law'); ok(200); assert shown()==['Gone','Hart'] and pg.inner_text('.board .col[data-col=meeting] h3 .muted')=='0'
    pg.set_viewport_size({'width':390,'height':844}); ok(300); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; pg.set_viewport_size({'width':1440,'height':900}); mode('cards'); assert shown()==['Gone','Hart']; mode('list')
    # a long list: the filter finds rows beyond the first hundred
    pg.evaluate("async()=>{for(let i=0;i<140;i++)await fetch('/api/prospects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({org_name:'Pq Bulk '+i,sector:i===0?'Zoo':'Farm'})})}")
    pg.goto(B+'#/'); ok(600); pg.goto(B+'#/prospects?sector=zoo'); pg.wait_for_selector('#pTable'); ok(700); assert shown()==['Bulk 0'], shown(); pg.select_option('[data-f=sector]',''); ok(300); assert len(shown())==100
    # the dashboard arriving late does not draw over this page
    pg.route('**/api/activities?recent=1*',lambda r:(pg.wait_for_timeout(0),__import__('time').sleep(1.2),r.continue_())); pg.evaluate("location.hash='#/'"); ok(500); pg.evaluate("location.hash='#/prospects'"); ok(2600); assert pg.inner_text('#main h1')=='Prospects'; pg.unroute('**/api/activities?recent=1*')
    # view only: no ticks, no board menu
    gid=api('POST','/groups',{'name':'Pq viewers','perms':{'contacts':'view'}})['id']; api('POST','/users',{'name':'Pv','email':'pv@x.test','password':'viewer-pass-12345','group_id':gid}); pg.context.clear_cookies(); pg.reload(); login('pv@x.test','viewer-pass-12345'); pg.goto(B+'#/prospects'); pg.wait_for_selector('#pTable'); ok(500); assert not pg.locator('.cpick').count(); mode('board'); assert pg.locator('.vcard').count() and not pg.locator('[data-mv],[draggable=true]').count()
    print('ERRS',errs); assert not errs; print('prospects list ok'); br.close()
