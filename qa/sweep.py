# Full sweep: finds every screen by following links from the sidebar and from each page (record pages included), and checks
# each one in light and dark, desktop, tablet and phone for: script errors, failed requests, content wider than the screen,
# blank pages, "undefined" / "NaN" / "[object" shown to the user, broken images, form controls with no label, repeated ids.
import sys, re
from playwright.sync_api import sync_playwright
B=(sys.argv[1] if len(sys.argv)>1 else __import__('os').environ.get('QA_BASE','http://localhost:3951')).rstrip('/')
SKIP=re.compile(r'#/(invoice|quote)/new|logout|#/company/new')
def norm(h):
    h=h.split('#',1)[1] if '#' in h else h
    path=h.split('?')[0]
    return '#'+path, '#'+re.sub(r'/\d+','/N',path)
issues=[]; seen_kinds={}
with sync_playwright() as pw:
    br=pw.chromium.launch()
    # discover pages once, on desktop
    ctx=br.new_context(viewport={'width':1440,'height':900}); pg=ctx.new_page()
    pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
    if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
    pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(500); pg.keyboard.press('Escape')
    queue=[norm(a)[0] for a in pg.eval_on_selector_all('#nav a[href^="#/"]','e=>e.map(a=>a.getAttribute("href"))')]+['#/account','#/reports/clients','#/reports/payments','#/reports/builder','#/time/capture','#/month-end','#/credits','#/settings/business','#/settings/email','#/settings/data','#/settings/users','#/settings/website','#/project-templates']
    pages=[]
    while queue and len(pages)<160:
        h=queue.pop(0); full,kind=norm(h)
        if SKIP.search(full) or full in pages: continue
        if seen_kinds.get(kind,0)>=2: continue       # two of each kind of record page is enough
        seen_kinds[kind]=seen_kinds.get(kind,0)+1; pages.append(full)
        pg.evaluate(f"location.hash={full!r}"); pg.wait_for_timeout(500)
        for a in pg.eval_on_selector_all('#main a[href^="#/"], #main [data-href^="#/"]','e=>e.map(a=>a.getAttribute("href")||a.dataset.href)'):
            f,_=norm(a)
            if f not in pages and f not in queue: queue.append(f)
    ctx.close()
    print('pages found:', len(pages))
    for scheme,w,h in (('light',1440,900),('dark',1440,900),('light',820,1100),('dark',390,844)):
        ctx=br.new_context(viewport={'width':w,'height':h},color_scheme=scheme,is_mobile=w<500,has_touch=w<500); pg=ctx.new_page(); tag=f'{scheme}{w}'
        pg.on('console',lambda m,t=tag:issues.append((t,'console',m.text[:180],pg.url.split('#')[-1])) if m.type=='error' else None)
        pg.on('pageerror',lambda e,t=tag:issues.append((t,'pageerror',str(e)[:180],pg.url.split('#')[-1])))
        pg.on('response',lambda r,t=tag:issues.append((t,'http',f'{r.status} {r.request.method} {r.url.split(":"+B.split(":")[-1])[-1][:80]}',pg.url.split('#')[-1])) if r.status>=400 else None)
        pg.goto(B); pg.wait_for_selector('#login:not(.hidden), #shell:not(.hidden)')
        if pg.locator('#login:not(.hidden)').count(): pg.fill('#email','admin'); pg.fill('#pw','testpassword123'); pg.click('#loginBtn')
        pg.wait_for_selector('#shell:not(.hidden)'); pg.wait_for_timeout(500); pg.keyboard.press('Escape')
        pg.evaluate(f"document.documentElement.dataset.theme={scheme!r}")
        for r in pages:
            pg.evaluate(f"location.hash={r!r}"); pg.wait_for_timeout(650)
            res=pg.evaluate("""()=>{const W=innerWidth,m=document.querySelector('#main');
              const clipped=x=>{for(let p=x.parentElement;p&&p!==document.body;p=p.parentElement){const o=getComputedStyle(p).overflowX;if(o!=='visible')return true}return false};
              const over=[...m.querySelectorAll('*')].filter(x=>{const b=x.getBoundingClientRect();return b.width>0&&b.right>W+2&&getComputedStyle(x).position!=='fixed'&&!clipped(x)}).slice(0,2).map(x=>x.tagName+'.'+[...x.classList].join('.')+(x.id?'#'+x.id:'')+(x.textContent||'').trim().slice(0,20));
              const txt=m.innerText;
              const bad=(txt.match(/\\bundefined\\b|\\bNaN\\b|\\[object|null null|Invalid Date/)||[])[0]||'';
              const imgs=[...m.querySelectorAll('img')].filter(i=>i.complete&&i.naturalWidth===0).map(i=>i.getAttribute('src')).slice(0,2);
              const unl=[...m.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(e=>{if(e.offsetParent===null)return false;const id=e.id;return !(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.closest('label')||(id&&document.querySelector('label[for="'+id+'"]'))||e.placeholder||e.title)}).slice(0,3).map(e=>e.tagName+'['+(e.name||e.dataset.k||e.className||'')+']');
              const ids={};document.querySelectorAll('[id]').forEach(e=>ids[e.id]=(ids[e.id]||0)+1);const dup=Object.keys(ids).filter(k=>ids[k]>1).slice(0,3);
              return {over,len:txt.trim().length,bad,imgs,unl,dup,scroll:document.documentElement.scrollWidth>W+2}}""")
            if res['over']: issues.append((tag,'too wide',res['over'],r))
            if res['len']<5: issues.append((tag,'blank page','',r))
            if res['bad']: issues.append((tag,'shows '+res['bad'],'',r))
            if res['imgs']: issues.append((tag,'broken image',res['imgs'],r))
            if res['unl'] and scheme=='light' and w==1440: issues.append((tag,'unlabeled control',res['unl'],r))
            if res['dup'] and scheme=='light' and w==1440: issues.append((tag,'repeated id',res['dup'],r))
        ctx.close()
    br.close()
seen=set()
for i in issues:
    k=(i[1],str(i[2])[:60],i[3])
    if k in seen: continue
    seen.add(k); print(i)
print('issues:', len(seen))
sys.exit(1 if seen else 0)
