# Leads: more columns in List, a Grid, tabs, filters kept in the address, bulk next-step dates (closed ones are left alone), and the board still working with the tabs.
import sys,os,datetime
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
D=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e))); pg.add_init_script("localStorage.setItem('peek','0')")
    def login(u,w):
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email',u); pg.fill('#pw',w); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(900); pg.keyboard.press('Escape')
    login('admin','testpassword123')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b])
    for x in api('GET','/deals'): api('DELETE',f"/deals/{x['id']}")
    mk=lambda t,**k: api('POST','/deals',{'title':t,'currency':'USD',**k})['id']
    a=mk('Lq Late',lead_first_name='Nina',lead_company='Marlow <b>Co',lead_email='nina@lq.test',lead_phone='310-555-0142',stage='proposal',value=420000,source='Referral',next_step='Revise quote',next_step_date=D(-2),expected_close=D(12),tags='design')
    b=mk('Lq Soon',stage='meeting',source='Outreach',next_step='Visit',next_step_date=D(4)); c=mk('Lq Bare',stage='new',source='Outreach'); d=mk('Lq Won',stage='won',value=300000,source='Referral')
    ok=lambda t=500: pg.wait_for_timeout(t); shown=lambda: sorted(pg.evaluate("[...document.querySelectorAll('#main #lTable tbody tr, #main .lcard')].filter(r=>r.offsetParent).map(r=>r.querySelector('b').textContent.replace('Lq ',''))"))
    heads=lambda: pg.evaluate("[...document.querySelectorAll('#lTable thead th')].filter(t=>t.offsetParent&&t.textContent.trim()).map(t=>t.firstChild.textContent)")
    mode=lambda v: (pg.evaluate(f"document.querySelector('.seg[aria-label=View] [data-v={v}]').click()"),ok(800))
    # the board is still where it starts, and the tabs work on it
    pg.goto(B+'#/leads'); pg.wait_for_selector('.board'); ok(500); assert shown()==['Bare','Late','Soon','Won']; pg.click('.ptabs [data-tab=due]'); assert shown()==['Late']; assert 'tab=due' in pg.url
    pg.click('.ptabs [data-tab=none]'); assert shown()==['Bare']; pg.click('#attn'); assert shown()==['Bare','Late']; pg.click('#attn'); assert len(shown())==4
    pg.focus(f'.lcard[data-id="{c}"]'); pg.keyboard.press('ArrowRight'); ok(900); assert api('GET',f'/deals/{c}')['stage']=='contacted' and len(shown())==4
    # List: the fields that were missing
    mode('list'); print(heads()); assert heads()==['Lead','Email','Phone','Stage','Value','Source','Next step','Expected close','In stage']
    r=pg.locator('#lTable tbody tr',has_text='Lq Late'); t=r.inner_text(); print(t.replace('\n',' | ').replace('\t',' ')); assert '555-0142' in t.replace(') ','-').replace(' ','-') and 'nina@lq.test' in t and 'Marlow <b>Co' in t
    counts=pg.evaluate("Object.fromEntries([...document.querySelectorAll('.ptabs button')].map(b=>[b.dataset.tab,+b.querySelector('.muted').textContent]))"); print(counts); assert counts=={'all':4,'open':3,'due':1,'none':1,'won':1,'lost':0}
    pg.click('.ptabs [data-tab=open]'); pg.select_option('#src','Outreach'); assert shown()==['Bare','Soon']; pg.reload(); pg.wait_for_selector('#lTable'); ok(700); assert shown()==['Bare','Soon'] and pg.input_value('#src')=='Outreach'
    pg.click('#lTable tbody tr:not(.hidden) td:nth-child(5)'); ok(900); assert '#/deal/' in pg.url; pg.go_back(); pg.wait_for_selector('#lTable'); ok(700); assert shown()==['Bare','Soon']
    pg.fill('#q','zzz'); assert shown()==[] and pg.is_visible('#lClear'); pg.click('#lClear'); assert len(shown())==4; pg.fill('#q','nina revise'); assert shown()==['Late']; pg.fill('#q','')
    # Grid has every column and keeps its own choice; the phone number is in the export too
    mode('grid'); g=heads(); print(g); assert g[:3]==['Lead','Contact','Company'] and 'Tags' in g and 'Added' in g; assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; assert [x for x in api('GET','/deals') if x['id']==a][0]['phone']
    pg.locator('#lTable th',has_text='Value').click(); ok(200); assert 'sort' in ' '.join(pg.evaluate("Object.keys(localStorage)"))
    # a date for several at once; a closed lead is left alone and said so
    mode('list'); pg.check('#cpAll'); pg.click('#cbulk [data-b=lnext]'); pg.fill('.modal [name=date]',D(6)); pg.click('.modal button.primary'); ok(1300); msg=pg.inner_text('#toast'); print(msg); s={x['id']:x['next_step_date'] for x in api('GET','/deals')}; assert s[a]==s[b]==s[c]==D(6) and not s[d], s; assert '1 not changed' in msg
    # phone width; then view only
    pg.set_viewport_size({'width':390,'height':844}); ok(300); assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1; pg.set_viewport_size({'width':1440,'height':900})
    gid=api('POST','/groups',{'name':'Lq viewers','perms':{'contacts':'view'}})['id']; api('POST','/users',{'name':'Lv','email':'lv@x.test','password':'viewer-pass-12345','group_id':gid}); pg.context.clear_cookies(); pg.reload(); login('lv@x.test','viewer-pass-12345'); pg.goto(B+'#/leads'); pg.wait_for_selector('#lTable'); ok(600); assert len(shown())==4 and not pg.locator('.cpick,#newLead').count()
    print('ERRS',errs); assert not errs; print('leads list ok'); br.close()
