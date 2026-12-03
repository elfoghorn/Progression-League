import json, urllib.request, urllib.error
B='http://127.0.0.1:8787/api'
def call(m,p,b=None,tok=None,expect=200):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,method=m,headers=h,data=None if m=='GET' else json.dumps(b or {}).encode())); code=r.status; raw=r.read(); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e: code=e.code; raw=e.read(); ck=None
    assert code==expect,(m,p,code,raw[:400]); return json.loads(raw or b'{}'), (ck.split(';')[0].split('=',1)[1] if ck else None)
login=lambda u: call('POST','/auth/login',{'username':u,'password':'password1'})[1]
kat=call('POST','/auth/register',{'username':'poolie','password':'password1','display_name':'Poolie','league_code':'nerdvana'})[1]
sets,_=call('GET','/sets'); print('open:', [s['code'] for s in sets if s['released']][:12], 'dates:', {s['league_release'] for s in sets})
assert {s['league_release'] for s in sets}=={None}, 'dates cleared'
se,_=call('GET','/seasons'); assert se['seasons']==[] and se['current'] is None; print('no seasons yet')

# a 3-page set not loaded yet: a submission fetches 2 pages then asks to retry; the retry finishes it
call('POST','/pool',{'set_code':'2ED','raw_text':'1 Black Lotus\n1 Island'},tok=kat,expect=409)
r,_=call('POST','/pool',{'set_code':'2ED','raw_text':'1 Black Lotus\n2 Island'},tok=kat)
p,_=call('GET',f"/pool/{r['id']}"); print('2ED check:', p['check']); assert p['check']['source']=='submission' and p['check']['not_found']==[]
# a card from another set is refused, naming it
e,_=call('POST','/pool',{'set_code':'LEA','raw_text':'1 Volcanic Island\n1 Lightning Bolt\n1 Made Up Card'},tok=kat,expect=400); print('refused:', e)
assert 'Volcanic Island' in e['error'] and 'Made Up Card' in e['error'] and 'Lightning Bolt' not in e['error']
e,_=call('POST','/pool',{'set_code':'LEA','raw_text':'1 Lightning Blot\n1 Lord of teh Pit'},tok=kat,expect=400); print('suggested:', e['error'])
assert 'Lightning Blot (did you mean Lightning Bolt?)' in e['error'] and 'Lord of teh Pit (did you mean Lord of the Pit?)' in e['error']
# loading page by page through the endpoint
for code in ['LEB','ARN','ATQ','LEG']:
    while True:
        x,_=call('POST',f'/sets/{code}/cards',tok=kat)
        if x['done']: break
    print(code, x)
m,_=call('POST','/pool/match',{'names':['Juzam Djinn','Lightning Bolt','Volcanic Island','Fire // Ice','Nope']},tok=kat)
print('match:', m['sets_for'])
assert m['sets_for']['juzam djinn']==['ARN'] and sorted(m['sets_for']['volcanic island'])==['2ED','LEB'] and 'nope' not in m['sets_for'] and m['names']['juzam djinn']=='Juzám Djinn'
assert m['sets_for']['fire']==['LEG']
# bulk: all good -> saved with checks; any bad -> nothing saved and every problem listed
before=len(call('GET','/pool?status=pending')[0])
e,_=call('POST','/pool/bulk',{'submissions':[{'set_code':'ARN','raw_text':'1 Juzam Djinn\n1 Lightning Bolt'},{'set_code':'LEB','raw_text':'1 Volcanic Island\n1 Su-Chi'}]},tok=kat,expect=400)
print('bulk refused:', e['error']); assert 'Lightning Bolt' in e['error'] and 'Su-Chi' in e['error']
assert len(call('GET','/pool?status=pending')[0])==before
r,_=call('POST','/pool/bulk',{'submissions':[{'set_code':'ARN','raw_text':'1 Juzám Djinn\n3 Mountain\n1 Forest'},{'set_code':'LEB','raw_text':'1 Volcanic Island'},{'set_code':'LEG','raw_text':'1 Fire // Ice'}]},tok=kat)
print('bulk saved:', r['created'])
assert len(r['created'])==3
# a set Scryfall has no list for is saved, marked unchecked
dk=[s for s in sets if s['released'] and s['code'] not in ('LEA','LEB','2ED','ARN','ATQ','LEG','VIS')][0]['code']
r,_=call('POST','/pool',{'set_code':dk,'raw_text':'1 Anything'},tok=kat); p,_=call('GET',f"/pool/{r['id']}"); print(dk,'unchecked:',p['check'].get('unchecked')); assert p['check']['unchecked']
hits=open('/tmp/scryfall_hits.log').read().split('\n'); print('scryfall calls:', len([h for h in hits if h]))
# second load of a finished set doesn't call Scryfall again
n=len([h for h in hits if h]); call('POST','/sets/ARN/cards',tok=kat); assert len([h for h in open('/tmp/scryfall_hits.log').read().split('\n') if h])==n
nm,_=call('GET','/sets/names',tok=kat); print('names from open sets:', len(nm)); assert any(n=='Juzám Djinn' for n,_ in nm)
print('POOL OK')
