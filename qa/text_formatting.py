# The formatting toolbar: buttons, shortcuts, typing a list, links, pasting, old notes left as they were, and formatting shown everywhere a note appears.
import sys,os
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
SHOT=os.environ.get('SHOT')
with sync_playwright() as p:
    br=p.chromium.launch(); pg=br.new_context(viewport={'width':1440,'height':1000}).new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(1200); pg.keyboard.press('Escape')
    api=lambda m,u,b=None: pg.evaluate("([m,u,b])=>fetch('/api'+u,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json())",[m,u,b]); ok=lambda t=500: pg.wait_for_timeout(t)
    # text → editor → text gives back exactly the same thing
    same=pg.evaluate("""()=>{const d=document.createElement('div');return ['plain','a\\n\\nb\\n','**b** _i_ **_x_** end','- one\\n- **two**\\nafter','1. a\\n2. b\\n5. c','see https://x.test/_a_b_ now','[words](https://x.test/a)','  spaced  out','snake_case 2 * 3 * 4','<b>not html</b> & "q"','a\\n- b\\n\\n- c','[mail](mailto:a@x.test)'].filter(t=>{d.innerHTML=RT.html(t,{edit:true});return RTE.toText(d)!==t})}"""); assert same==[],same
    c=api('POST','/contacts',{'name':'Tf Dana','country':'US','currency':'USD','notes':'* old - note\n\nwith  gaps'})['id']; pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector('.composer .rte-ed'); ok()
    ed='.composer .rte-ed'; val=lambda: pg.evaluate("document.querySelector('.composer textarea').value"); bt=lambda n: pg.click(f'.composer .rte-bar [data-c={n}]')
    pg.click(ed); bt('bold'); pg.keyboard.type('Important'); assert pg.get_attribute('.composer [data-c=bold]','aria-pressed')=='true'; bt('bold'); pg.keyboard.type(' then '); pg.keyboard.press('Control+i'); pg.keyboard.type('soft'); pg.keyboard.press('Control+i'); pg.keyboard.press('Enter')
    pg.keyboard.type('- first'); pg.keyboard.press('Enter'); pg.keyboard.type('second'); pg.keyboard.press('Enter'); pg.keyboard.press('Enter'); pg.keyboard.type('1. alpha'); pg.keyboard.press('Enter'); pg.keyboard.type('beta'); pg.keyboard.press('Enter'); pg.keyboard.press('Enter'); pg.keyboard.type('see site')
    assert val()=='**Important** then _soft_\n- first\n- second\n1. alpha\n2. beta\nsee site',repr(val())
    for _ in range(4): pg.keyboard.press('Shift+ArrowLeft')
    pg.keyboard.press('Control+k'); assert pg.locator('.cmdk:visible').count()==0; pg.keyboard.type('x.test/a_b_c'); pg.keyboard.press('Enter'); assert val().endswith('see [site](https://x.test/a_b_c)'),repr(val())
    if SHOT: pg.locator('.notes').first.screenshot(path=SHOT+'/tf_typing.png')
    pg.click(ed); pg.keyboard.press('Control+Enter'); ok(1200); a=api('GET',f'/activities?contact_id={c}')[0]; assert a['text'].startswith('**Important**')
    n=pg.locator('.tl2 .nt.rt').first; assert n.locator('b').inner_text()=='Important' and n.locator('ul li').count()==2 and n.locator('ol li').count()==2 and n.locator('a').get_attribute('href')=='https://x.test/a_b_c' and '**' not in n.inner_text()
    if SHOT: pg.screenshot(path=SHOT+'/tf_note.png')
    # paste from Word or a web page keeps the simple parts and drops the rest
    pg.click(ed); pg.evaluate("""()=>{const d=new DataTransfer();d.setData('text/html','<style>p{color:red}</style><p style="color:red">Hi <span style="font-weight:700">there</span></p><ul><li><p>a</p></li><li>b<ul><li>c</li></ul></li></ul><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a>');d.setData('text/plain','x');document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""); ok(200)
    assert val()=='Hi **there**\n- a\n- b\n- c\nbad',repr(val()); assert pg.locator(ed+' img, '+ed+' [style*=red]').count()==0; pg.evaluate("document.querySelector('.composer textarea').value=''"); assert pg.inner_text(ed).strip()==''
    # an old note is not rewritten by looking at it, and edits in place
    ie='.ie[data-ie=notes]'; pg.locator(ie).click(); pg.wait_for_selector(ie+' .rte-ed'); pg.click('#main h1'); ok(600); assert api('GET',f'/contacts/{c}')['notes']=='* old - note\n\nwith  gaps'
    pg.locator(ie).click(); pg.locator(ie+' .rte-ed').click(); pg.keyboard.press('Control+End'); pg.keyboard.type(' more'); pg.locator(ie+' [data-c=insertOrderedList]').click(); pg.click('#main h1'); ok(900); got=api('GET',f'/contacts/{c}')['notes']; assert got=='- old - note\n\n1. with  gaps more',repr(got); assert pg.locator(ie+' ol li').count()==1
    pg.locator(ie).click(); pg.locator(ie+' .rte-ed').click(); pg.keyboard.type('zzz'); pg.keyboard.press('Escape'); ok(400); assert api('GET',f'/contacts/{c}')['notes']==got,'Esc cancels'
    # invoice: line note and notes, the preview of the client's page
    i=api('POST','/invoices',{'contact_id':c,'items':[{'description':'Work','qty':1,'unit_price':5000}]})['id']; pg.goto(B+f'#/invoice/{i}'); pg.wait_for_selector('#rows'); ok(); pg.click('[data-reveal=n]'); pg.keyboard.type('- Reset MFA'); pg.keyboard.press('Enter'); pg.keyboard.type('Checked logs'); assert pg.locator('#rows .rte-bar').is_visible()
    f='.docfoot .field:not(.internal) '; pg.click(f+'.rte-ed'); ok(400); assert not pg.locator('#rows .rte-bar').is_visible(); pg.click(f+'[data-c=bold]'); pg.keyboard.type('Thank you')
    if SHOT: pg.screenshot(path=SHOT+'/tf_invoice.png')
    pg.click('#save'); ok(1200); v=api('GET',f'/invoices/{i}'); assert (v['items'][0]['details'],v['notes'])==('- Reset MFA\n- Checked logs','**Thank you**'),(v['items'][0]['details'],v['notes'])
    api('POST',f'/invoices/{i}/status',{'status':'sent'}); pg.goto(B+'#/'); ok(300); pg.goto(B+f'#/invoice/{i}'); fr=pg.frame_locator('#docFrame'); fr.locator('.ldet li').first.wait_for(); assert fr.locator('.box b').first.inner_text()=='Thank you'
    # a quote that can't be edited shows the text without a toolbar
    q=api('POST','/quotes',{'contact_id':c,'notes':'**Scope**','items':[{'description':'W','qty':1,'unit_price':5000}]})['id']; api('POST',f'/quotes/{q}/status',{'status':'accepted'}); pg.goto(B+f'#/quote/{q}'); pg.wait_for_selector('.docfoot .rte'); ok(); assert pg.locator(f+'.rte-ed').get_attribute('contenteditable')=='false' and not pg.locator(f+'.rte-bar').is_visible()
    # a full-page form, and the phone
    pr=api('POST','/projects',{'contact_id':c,'name':'Tf P','notes':'_quiet_'})['id']; pg.goto(B+f'#/project/{pr}'); pg.wait_for_selector('.card.rt i'); pg.click('#edit'); pg.wait_for_selector('form.formpage .rte-ed'); assert pg.inner_text('form.formpage .rte-ed').strip()=='quiet'; pg.fill('[name=name]','Tf P2'); pg.locator('form.formpage .btn.primary').first.click(); ok(900); assert api('GET',f'/projects/{pr}')['notes']=='_quiet_'
    pg.set_viewport_size({'width':390,'height':844}); pg.goto(B+f'#/contact/{c}'); pg.wait_for_selector(ed); ok(); pg.click(ed); ok(200)
    if SHOT: pg.locator('.composer').first.screenshot(path=SHOT+'/tf_phone.png')
    assert pg.evaluate('document.documentElement.scrollWidth-innerWidth')<=1
    print('ERRS',errs); assert not errs; print('text formatting ok'); br.close()
