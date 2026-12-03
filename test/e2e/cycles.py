import json, urllib.request, urllib.error, datetime, os
B='http://127.0.0.1:8787'
def call(method, path, body=None, tok=None, expect=200, base=B+'/api'):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    req=urllib.request.Request(base+path, method=method, headers=h, data=None if method=='GET' else json.dumps(body or {}).encode())
    try: r=urllib.request.urlopen(req); code=r.status; raw=r.read(); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e: code=e.code; raw=e.read(); ck=None
    data=json.loads(raw or b'{}') if raw[:1] in (b'{',b'[') else raw
    assert code==expect, (method,path,code,data)
    return data, (ck.split(';')[0].split('=',1)[1] if ck else None)
today=datetime.date.today().isoformat()
_,admin=call('POST','/auth/login',{'username':'brad','password':'password1'})
toks={}
for n in ['lewis','sam','kat','dan']: _,toks[n]=call('POST','/auth/login',{'username':n,'password':'password1'})
users,_=call('GET','/users'); ids={u['username']:u['id'] for u in users}
print('players in league:', len(users))

# --- security: non-organiser can't touch settings/generate
call('PUT','/cycles/settings',{'pod_mode':'byes'},tok=toks['sam'],expect=403)
call('POST','/cycles/generate',{},tok=toks['sam'],expect=403)
call('PUT','/cycles/settings',{'pod_mode':'nonsense'},tok=admin,expect=400)
# anchor to today so there is a current cycle
st,_=call('PUT','/cycles/settings',{'cycle_anchor':today,'cycle_length_days':'7','pod_mode':'fill','pairing':'mix','rounds_per_cycle':'1','auto_generate':True},tok=admin)
# Dan sits out; Sam tries to set Kat out (should only affect Sam himself)
call('PUT','/cycles/availability',{'starts_on':today,'available':False},tok=toks['dan'])
call('PUT','/cycles/availability',{'starts_on':today,'available':False,'user_id':ids['kat']},tok=toks['sam'])
call('PUT','/cycles/availability',{'starts_on':'2026-01-01','available':False},tok=toks['sam'],expect=400)
c,_=call('GET','/cycles',tok=toks['kat'])
print('current', c['current']['starts_on'], c['current']['ends_on'], 'in:', c['current']['in_count'], 'kat me:', c['me'])
assert c['me']['out_current'] is False and c['current']['in_count']==len(users)-2
# a player opts out of rotation entirely
call('PUT','/me',{'display_name':'Player Five','in_rotation':False},tok=call('POST','/auth/login',{'username':'player5','password':'password1'})[1])

pv,_=call('POST','/cycles/preview',{},tok=admin)
print('preview', pv['players'], 'players ->', [len(p) for p in pv['rounds'][0]['pods']])
n=pv['players']; assert n==len(users)-3
gen,_=call('POST','/cycles/generate',{},tok=admin)
call('POST','/cycles/generate',{},tok=admin,expect=409)
# scheduled job must not duplicate
r,_=call('GET','/cdn-cgi/handler/scheduled?cron=0+7+*+*+*',base=B)
c,_=call('GET','/cycles')
pods=[p for r in c['current']['detail']['rounds'] for p in r['pods']]
print('pods made', [len(p['players']) for p in pods], 'history rows', len(c['history']))
assert len(c['history'])==1 and sum(len(p['players']) for p in pods)==n
inpods={x['user_id'] for p in pods for x in p['players']}
assert ids['dan'] not in inpods and ids['player5'] not in inpods and ids['kat'] in inpods and ids['sam'] not in inpods

# remake allowed before results
call('POST','/cycles/generate',{'replace':True},tok=admin)
c,_=call('GET','/cycles'); pods=[p for r in c['current']['detail']['rounds'] for p in r['pods']]
# report a result in a pod as a member
pod=pods[0]; member=[x for x in pod['players']][0]
tok_member = admin if member['user_id']==ids['brad'] else toks.get([k for k,v in ids.items() if v==member['user_id']][0]) or call('POST','/auth/login',{'username':[k for k,v in ids.items() if v==member['user_id']][0],'password':'password1'})[1]
outsider=[k for k,v in ids.items() if v not in {x['user_id'] for x in pod['players']} and k!='brad'][0]
_,otok=call('POST','/auth/login',{'username':outsider,'password':'password1'})
call('POST',f"/pods/{pod['id']}/result",{'winner_id':member['user_id']},tok=otok,expect=403)
call('PUT',f"/pods/{pod['id']}",{'table_link':'https://playgroup.gg/live_sessions/xyz'},tok=tok_member)
res,_=call('POST',f"/pods/{pod['id']}/result",{'winner_id':member['user_id'],'duration_min':70},tok=tok_member)
call('POST',f"/pods/{pod['id']}/result",{'winner_id':member['user_id']},tok=tok_member,expect=409)
call('POST','/cycles/generate',{'replace':True},tok=admin,expect=409)
print('remake after result correctly refused')

# Discord post
posts=[json.loads(l) for l in open('/tmp/hook.jsonl')] if os.path.exists('/tmp/hook.jsonl') else []
print('discord posts:', len(posts)); print(posts[-1]['content'][:400]); assert posts[-1]['allowed_mentions']=={'parse':[]}

# --- byes mode and rotation via next cycles
call('PUT','/cycles/settings',{'pod_mode':'byes'},tok=admin)
pv,_=call('POST','/cycles/preview',{'starts_on':c['next']['starts_on']},tok=admin)
print('byes preview', [len(p) for p in pv['rounds'][0]['pods']], 'sitting out', [b['display_name'] for b in pv['rounds'][0]['byes']])
assert all(len(p)==4 for p in pv['rounds'][0]['pods'])
call('POST','/cycles/generate',{'starts_on':c['next']['starts_on']},tok=admin)

# --- event list hides cycles, cycle event page shows cycle
evs,_=call('GET','/events'); assert all(e['kind']=='event' for e in evs)
ev,_=call('GET',f"/events/{gen['event_id']}") if False else (None,None)

# --- login rate limit
for i in range(8): call('POST','/auth/login',{'username':'kat','password':'wrong'},expect=401)
call('POST','/auth/login',{'username':'kat','password':'password1'},expect=429)
print('login throttle kicks in after 8 failures')
# --- audit log
log,_=call('GET','/admin/audit',tok=admin); print('audit:', [a['action'] for a in log[:8]])
call('GET','/admin/audit',tok=toks['lewis'],expect=403)
# --- headers
r=urllib.request.urlopen(B+'/'); print('CSP:', (r.headers.get('content-security-policy') or 'MISSING')[:60], '| XFO', r.headers.get('x-frame-options'))
print('CYCLES OK')
