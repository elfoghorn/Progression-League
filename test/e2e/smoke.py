import json, urllib.request, urllib.error
B='http://127.0.0.1:8787/api'
def call(method, path, body=None, tok=None, expect=200):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    req=urllib.request.Request(B+path, method=method, headers=h, data=None if body is None and method=='GET' else json.dumps(body or {}).encode())
    try:
        r=urllib.request.urlopen(req); code=r.status; data=json.loads(r.read() or b'{}'); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e:
        code=e.code; data=json.loads(e.read() or b'{}'); ck=None
    assert code==expect, (method,path,code,data)
    return data, (ck.split(';')[0].split('=',1)[1] if ck else None)

_,admin=call('POST','/auth/register',{'username':'brad','password':'password1','display_name':'Bradley','league_code':'nerdvana'})
call('POST','/auth/register',{'username':'xyz','password':'password1','league_code':'nope'},expect=403)
toks={}
for n in ['lewis','sam','kat','dan']:
    _,toks[n]=call('POST','/auth/register',{'username':n,'password':'password1','display_name':n.title(),'league_code':'nerdvana'})
me,_=call('GET','/me',tok=admin); assert me['user']['role']=='admin'
me,_=call('GET','/me',tok=toks['lewis']); assert me['user']['role']=='player'; lewis=me['user']['id']
call('POST','/auth/login',{'username':'lewis','password':'wrong'},expect=401)
_,t=call('POST','/auth/login',{'username':'LEWIS','password':'password1'}); assert t

pool="Deck\n1 Lord of the Pit (LEA) 116\n2 Dark Ritual (LEA) 98\n1 Sol Ring (LEA) 274\n1 Demonic Tutor (LEA) 99\n1 Juggernaut (LEA) 256\n\nSideboard\n1 Darkpact (LEA) 97\n1 Swamp (LEA) 292\n"
while not call('POST','/sets/LEA/cards',tok=toks['lewis'])[0]['done']: pass
p,_=call('POST','/pool',{'set_code':'LEA','raw_text':pool},tok=toks['lewis']); 
call('POST','/pool',{'set_code':'VIS','raw_text':pool},tok=toks['lewis'],expect=400)  # not released
call('POST',f"/pool/{p['id']}/review",{'status':'verified'},tok=toks['lewis'],expect=403)
call('POST',f"/pool/{p['id']}/review",{'status':'verified','admin_note':'ok','check':{'not_found':[],'set':'LEA','unique':7,'total':8,'checked_at':'2026-12-03'}},tok=admin)
pv,_=call('GET',f"/pool/{p['id']}"); assert pv['status']=='verified' and len(pv['cards'])==7, pv

deck="Commander\n1x Lord of the Pit (LEA) 116 *F*\n\nDeck\n1 Dark Ritual\n1 Sol Ring [Ramp]\n1 Demonic Tutor\n1 Juggernaut\n1 Darkpact\n1 Hypnotic Specter\n93 Swamp\n"
d,_=call('POST','/decks',{'name':'Pit Lord','raw_text':deck},tok=toks['lewis'])
dd,_=call('GET',f"/decks/{d['id']}")
c=dd['check']; print('check v1:',c)
assert dd['version']['commander']=='Lord of the Pit' and c['total']==100 and [m['name'] for m in c['missing']]==['Hypnotic Specter'] and c['banned']==['Darkpact']
call('POST',f"/decks/{d['id']}/versions",{'raw_text':deck.replace('1 Darkpact\n1 Hypnotic Specter\n','2 Swamp\n'),'commander':'Lord of the Pit','notes':'cut ante'},tok=toks['lewis'])
call('POST',f"/decks/{d['id']}/versions",{'raw_text':deck,'commander':'Lord of the Pit'},tok=toks['sam'],expect=403)
dd,_=call('GET',f"/decks/{d['id']}"); print('v2 diff',dd['diff'],'legal',dd['check']['legal'])
assert dd['check']['legal'] and dd['version']['version_no']==2

users,_=call('GET','/users'); ids={u['username']:u['id'] for u in users}
g,_=call('POST','/games',{'players':[{'user_id':ids['lewis'],'deck_id':d['id']},{'user_id':ids['sam']},{'user_id':ids['kat']}],'winner_id':ids['lewis'],'duration_min':80},tok=toks['lewis'])
gg,_=call('GET',f"/games/{g['id']}"); assert gg['status']=='pending'
call('POST',f"/games/{g['id']}/confirm",{'agree':True},tok=toks['dan'],expect=403)
call('POST',f"/games/{g['id']}/confirm",{'agree':True},tok=toks['sam'])
gg,_=call('GET',f"/games/{g['id']}"); assert gg['status']=='confirmed', gg['status']
g2,_=call('POST','/games',{'players':[{'user_id':ids['lewis']},{'user_id':ids['sam']},{'user_id':ids['kat']}],'winner_id':ids['kat']},tok=toks['sam'])
call('POST',f"/games/{g2['id']}/confirm",{'agree':False},tok=toks['kat'])
gg,_=call('GET',f"/games/{g2['id']}"); assert gg['status']=='disputed'

ev,_=call('POST','/events',{'name':'Pod night','format':'knockout','user_ids':[str(ids[n]) for n in ['brad','lewis','sam','kat','dan']]},tok=admin)
call('POST',f"/events/{ev['id']}/entrants",{'deck_id':d['id']},tok=toks['lewis'])
call('POST',f"/events/{ev['id']}/rounds",{'seeding':'random'},tok=admin)
e,_=call('GET',f"/events/{ev['id']}"); print('pods r1', [[p['display_name'] for p in pod['players']] for pod in e['rounds'][0]['pods']])
pods=e['rounds'][0]['pods']; assert len(pods)==1 and len(pods[0]['players'])==5
call('POST',f"/events/{ev['id']}/rounds",{'seeding':'random'},tok=admin,expect=400)
pod=pods[0]
call('PUT',f"/pods/{pod['id']}",{'table_link':'https://playgroup.gg/live_sessions/abc123'},tok=toks['sam'])
call('PUT',f"/pods/{pod['id']}",{'table_link':'javascript:alert(1)'},tok=toks['sam'],expect=400)
r,_=call('POST',f"/pods/{pod['id']}/result",{'winner_id':ids['dan']},tok=toks['dan'])
e,_=call('GET',f"/events/{ev['id']}"); print('standings', e['standings'][:2]); 
gg,_=call('GET',f"/games/{r['game_id']}"); assert any(p['deck_id']==d['id'] for p in gg['players'])
call('POST',f"/events/{ev['id']}/rounds",{'seeding':'winners'},tok=admin,expect=400)  # only 1 winner

# bigger event pod sizing
for n in range(6): call('POST','/auth/register',{'username':f'player{n}','password':'password1','league_code':'nerdvana'})
users,_=call('GET','/users'); 
ev2,_=call('POST','/events',{'name':'Big','user_ids':[str(u['id']) for u in users]},tok=admin)
call('POST',f"/events/{ev2['id']}/rounds",{'seeding':'balanced'},tok=admin)
e,_=call('GET',f"/events/{ev2['id']}"); print('11 players ->', [len(p['players']) for p in e['rounds'][0]['pods']])

b,_=call('POST','/bans',{'card_name':'Sol Ring','action':'ban','chosen_by':ids['kat']},tok=admin)
dd,_=call('GET',f"/decks/{d['id']}"); assert dd['check']['banned']==['Sol Ring']
call('POST','/bans',{'card_name':'Sol Ring','action':'unban'},tok=admin)
dd,_=call('GET',f"/decks/{d['id']}"); assert dd['check']['banned']==[]
bans,_=call('GET','/bans'); print('banned count', len(bans['banned']))
dash,_=call('GET','/dashboard',tok=toks['kat']); print('dash counts', dash['counts'], 'mine', dash['mine'])
call('GET','/admin/export',tok=toks['lewis'],expect=403)
ex,_=call('GET','/admin/export',tok=admin); assert 'pass_hash' not in ex['users'][0]
call('POST','/decks',{'name':'x','raw_text':'1 Sol Ring'},expect=401)
print('ALL OK')
