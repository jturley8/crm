import json, urllib.request, http.cookiejar
import os; B=os.environ.get('QA_BASE','http://localhost:3951').rstrip('/')
cj=http.cookiejar.CookieJar(); op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
def call(m,u,b=None):
    r=urllib.request.Request(B+'/api'+u,method=m,data=json.dumps(b).encode() if b is not None else None,headers={'Content-Type':'application/json'})
    try: return json.loads(op.open(r).read() or b'{}')
    except urllib.error.HTTPError as e: print('SEED ERR',m,u,e.read()[:200]); return {}
call('POST','/login',{'password':'testpassword123'})
co2=call('POST','/companies',{'name':'Second Co','email':'hi@second.co','reminders_on':1})['id']
us=call('POST','/contacts',{'first_name':'Ursula','last_name':'Upton','company':'Acme Inc','country':'US','email':'u@acme.com','rate':15000,'status':'client'})['id']
gb=call('POST','/contacts',{'first_name':'Gordon','last_name':'Gray','company':'Bristol Ltd','country':'GB','email':'g@bristol.co.uk','company_id':co2,'status':'client'})['id']
p=call('POST','/projects',{'contact_id':us,'name':'Website'})['id']
call('POST','/time_entries',{'project_id':p,'hours':3,'description':'Build'})
p2=call('POST','/projects',{'contact_id':gb,'name':'Intranet','status':'active'})['id']
i1=call('POST','/invoices',{'contact_id':us,'status':'sent','issue_date':'2026-09-01','due_date':'2026-09-15','items':[{'description':'Work','qty':2,'unit_price':50000}]})['id']
call('POST',f'/invoices/{i1}/credit-notes',{'items':[{'description':'Goodwill credit','qty':1,'unit_price':10000}],'reason':'QA'})
call('POST','/invoices',{'contact_id':gb,'items':[{'description':'UK work','qty':1,'unit_price':80000}]})
call('POST','/quotes',{'contact_id':gb,'items':[{'description':'Scoping','qty':1,'unit_price':120000}]})
call('POST','/recurring',{'contact_id':us,'description':'Retainer','amount':100000,'interval':'monthly','next_date':'2030-01-01'})
call('POST','/expenses',{'vendor':'AWS','amount':2500,'currency':'USD','category':'Software & subscriptions'})
call('POST','/expenses',{'vendor':'Train','amount':4000,'currency':'USD','category':'Travel'})
call('POST','/catalog',{'description':'Consulting hour','unit':'hour','unit_price':15000,'kind':'service'})
call('POST','/catalog',{'description':'Router','unit':'each','unit_price':9900,'kind':'product'})
d=call('POST','/deals',{'lead_first_name':'Mary Ann','lead_last_name':'Smith','lead_company':'Smith & Co','lead_email':'ma@smith.test','value':500000,'note':'Needs M365 migration'})['id']
call('POST','/deals',{'lead_first_name':'Bo','lead_last_name':'Li','stage':'meeting','value':120000})
call('POST','/prospects',{'org_name':'Seed Architects','first_name':'Sam','email':'sam@seed-architects.test','city':'Santa Monica','sector':'Architecture','fit_reason':'No IT provider listed'})
call('POST','/activities',{'deal_id':d,'type':'note','text':'Called back'})
import datetime; t=datetime.date.today()
for n,dd in [('Call Acme',t),('Send proposal',t+datetime.timedelta(days=2)),('Chase invoice',t-datetime.timedelta(days=3))]: call('POST','/activities',{'text':n,'type':'task','contact_id':us,'due_date':dd.isoformat()})
print('seeded',us,gb,p,i1,d)
