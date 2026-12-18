# Project tasks, progress, templates and fixed-fee billing in a real browser
import sys, time
from playwright.sync_api import sync_playwright
B=sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951').rstrip('/')+'/'
def until(pg, js, t=8):
    end=time.time()+t
    while time.time()<end:
        if pg.evaluate(js): return True
        pg.wait_for_timeout(120)
    raise AssertionError('timed out: '+js)
def clear(pg): pg.evaluate("document.querySelectorAll('#modalRoot > *').forEach(x=>x.remove())")
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    pg=b.new_context(viewport={'width':1280,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(400); clear(pg)
    cid=pg.evaluate("fetch('/api/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'PM Client',country:'US',rate:10000})}).then(r=>r.json()).then(j=>j.id)")
    pid=pg.evaluate(f"fetch('/api/projects',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{contact_id:{cid},name:'PM test',budget_hours:4}})}}).then(r=>r.json()).then(j=>j.id)")
    pg.goto(B+f'#/project/{pid}'); pg.wait_for_selector('#pmAdd'); clear(pg)
    # add one task from the form, then several at once
    pg.fill('#pmAdd input[name=title]','First task'); pg.fill('#pmAdd input[name=estimate_hours]','2'); pg.press('#pmAdd input[name=title]','Enter')
    until(pg, "document.querySelectorAll('.pmtasks .pmtask').length===1")
    assert pg.evaluate("document.activeElement && document.activeElement.name==='title'"), 'focus stays in the add box'
    pg.click('#pmMany'); pg.fill('form.formpage textarea[name=lines]','Second task | 1.5h\nThird task'); pg.locator('form.formpage .btn.primary').first.click()   # record forms are full pages
    until(pg, "document.querySelectorAll('.pmtasks .pmtask').length===3")
    # reorder: move Third up
    pg.locator('.pmtask', has_text='Third task').locator('[data-tmove="-1"]').click()
    until(pg, "[...document.querySelectorAll('.pmtasks .pmlist .pmtt')].map(e=>e.textContent).join('|')==='First task|Third task|Second task'")
    # tick one off; progress shows it
    pg.locator('.pmtask', has_text='First task').locator('input[type=checkbox]').check()
    until(pg, "/1 of 3 done/.test(document.querySelector('.pmprog')?.innerText||'')")
    # log time against a task; budget warning appears at 80%
    pg.click('#log'); pg.fill('form.formpage input[name=hours]','3.5'); pg.select_option('form.formpage select[name=task_id]', label='Second task'); pg.locator('form.formpage .btn.primary').first.click()
    until(pg, "!!document.querySelector('.pmwarn')"); print('warning:', pg.inner_text('.pmwarn'))
    assert 'Second task' in pg.inner_text('#main table')
    # edit a task, then delete one
    pg.locator('.pmtask', has_text='Third task').locator('[data-tedit]').click(); pg.fill('form.formpage input[name=title]','Third task (renamed)'); pg.locator('form.formpage .btn.primary').first.click()
    until(pg, "/Third task \\(renamed\\)/.test((document.querySelector('.pmtasks')||{innerText:''}).innerText)")
    pg.locator('.pmtask', has_text='renamed').locator('[data-tedit]').click(); pg.check('form.formpage input[name=remove]'); pg.locator('form.formpage .btn.primary').first.click()
    pg.wait_for_selector('#modalRoot .back'); pg.locator('#modalRoot button', has_text='OK').or_(pg.locator('#modalRoot .btn.danger')).or_(pg.locator('#modalRoot .btn.primary')).first.click()
    until(pg, "!/renamed/.test((document.querySelector('.pmtasks')||{innerText:''}).innerText)")
    # save as template, see it on the Templates page, start a new project from it
    pg.click('#pmTpl'); pg.fill('#modalRoot input[name=name]','QA template'); pg.click('#modalRoot .btn.primary'); pg.wait_for_timeout(400)
    pg.goto(B+'#/project-templates'); pg.wait_for_selector('.pmtpl'); assert 'QA template' in pg.inner_text('#main')
    pg.goto(B+'#/projects'); pg.wait_for_selector('#new'); pg.click('#new'); pg.wait_for_selector('form.formpage select[name=template_id]')
    pg.select_option('form.formpage select[name=contact_id]', str(cid)); pg.fill('form.formpage input[name=name]','From template')
    pg.select_option('form.formpage select[name=template_id]', label=pg.locator('form.formpage select[name=template_id] option', has_text='QA template').inner_text())
    pg.click('form.formpage .actions .btn.primary'); until(pg, "/^#\\/project\\/\\d+$/.test(location.hash) && !!document.querySelector('.pmtasks')")
    n=pg.evaluate("document.querySelectorAll('.pmtasks .pmtask').length"); print('tasks from template:', n); assert n==2, n
    # fixed fee: part invoice
    fid=pg.evaluate(f"fetch('/api/projects',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{contact_id:{cid},name:'Fixed job',billing:'fixed',fixed_fee:200000}})}}).then(r=>r.json()).then(j=>j.id)")
    pg.goto(B+f'#/project/{fid}'); pg.wait_for_selector('#billFixed'); clear(pg)
    pg.click('#billFixed'); pg.fill('#modalRoot input[name=amount]','500'); pg.click('#modalRoot .btn.primary')
    until(pg, "/^#\\/invoice\\/\\d+/.test(location.hash)"); pg.wait_for_timeout(600)
    pg.goto(B+f'#/project/{fid}'); pg.wait_for_selector('.pmprog'); txt=pg.inner_text('.pmprog'); print('fixed:', txt.replace('\n',' | ')); assert '$500.00 of $2,000.00 invoiced' in txt
    # follow-ups: a late project task can be ticked off there
    pg.evaluate(f"fetch('/api/projects/{pid}/tasks',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{title:'Late QA task',due_date:'2020-01-01'}})}})")
    pg.goto(B+'#/tasks'); pg.wait_for_selector('#pmDue .task'); assert 'Late QA task' in pg.inner_text('#pmDue')
    pg.locator('#pmDue .task', has_text='Late QA task').locator('input').check(); until(pg, "!/Late QA task/.test(document.querySelector('#pmDue').innerText)")
    pg.goto(B+'#/'); pg.wait_for_timeout(700); print('dashboard:', pg.inner_text('#main .attnlist')[:200].replace('\n',' | ') if pg.locator('#main .attnlist').count() else '-')
    print('ERRS',errs); assert not errs
