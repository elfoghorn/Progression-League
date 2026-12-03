import json, urllib.request, urllib.error, urllib.parse
B='http://127.0.0.1:8787/api'
def call(m,p,b=None,tok=None,expect=200):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,method=m,headers=h,data=None if m=='GET' else json.dumps(b or {}).encode())); code=r.status; raw=r.read(); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e: code=e.code; raw=e.read(); ck=None
    assert code==expect,(m,p,code,raw[:300]); return json.loads(raw or b'{}'), (ck.split(';')[0].split('=',1)[1] if ck else None)
toks={}
def login(u):
    if u not in toks: toks[u]=call('POST','/auth/login',{'username':u,'password':'password1'})[1]
    return toks[u]
admin=login('brad')
users,_=call('GET','/users'); ids={u['username']:u['id'] for u in users}

# ---------- deck flags
lew=[d for d in call('GET',f"/decks?user_id={ids['lewis']}")[0] if d['name']=='Pit Lord'][0]
print('Pit Lord flags:', lew['flags']); assert lew['flags']['legal']
call('POST','/bans',{'card_name':'Dark Ritual','action':'ban'},tok=admin)
lew=[d for d in call('GET',f"/decks?user_id={ids['lewis']}")[0] if d['name']=='Pit Lord'][0]
print('after banning Dark Ritual:', lew['flags']['legal'], lew['flags']['banned_names']); assert not lew['flags']['legal'] and lew['flags']['banned']==1
d,_=call('POST','/decks',{'name':'Illegal','raw_text':'Commander\n1 Nicol Bolas\nDeck\n1 Black Lotus\n1 Time Walk\n97 Island'},tok=login('sam'))
sd,_=call('GET',f"/decks?user_id={ids['sam']}"); f=[x for x in sd if x['id']==d['id']][0]['flags']
print('Sam illegal deck:', f['missing'], 'missing', f['missing_names'][:3], 'size_ok', f['size_ok']); assert f['missing']>=3 and not f['legal']
con,_=call('GET','/admin/console',tok=admin); print('console flagged:', [(x['display_name'],x['name']) for x in con['flagged']]); assert len(con['flagged'])>=2
bans,_=call('GET','/bans'); bid=[h for h in bans['history'] if h['card_name']=='Dark Ritual'][0]['id']
call('DELETE',f'/bans/{bid}',tok=admin)
lew=[d for d in call('GET',f"/decks?user_id={ids['lewis']}")[0] if d['name']=='Pit Lord'][0]; assert lew['flags']['legal']; print('legal again after unban')

# ---------- seasons + ELO
se,_=call('GET','/seasons'); print('seasons:', [(s['name'],s['ends_on']) for s in se['seasons']], 'current:', se['current']['name'])
print('standings top:', [(r['display_name'],r['points'],r['wins'],r['elo']) for r in se['standings'][:3]], 'ratings:', [(r['display_name'],r['elo']) for r in se['ratings'][:3]])
assert se['ratings'][0]['elo']>=1500  # season 3 starts tomorrow (Release 2 opened today), so its table is empty

# ---------- Swiss tournament: 9 players, 2 rounds + final
nine=[ids[u] for u in ['brad','lewis','sam','kat','dan','player0','player1','player2','player3']]
ev,_=call('POST','/events',{'name':'Swiss Cup','format':'swiss','rounds_planned':2,'top_cut':True,'user_ids':[str(i) for i in nine]},tok=admin)
call('POST',f"/events/{ev['id']}/rounds",{},tok=login('sam'),expect=403)
r1,_=call('POST',f"/events/{ev['id']}/rounds",{},tok=admin); print('round 1 byes:', r1['sitting_out'])
e,_=call('GET',f"/events/{ev['id']}"); rnd=e['rounds'][0]; assert [len(p['players']) for p in rnd['pods']]==[4,4] and len(rnd['byes'])==1
call('POST',f"/events/{ev['id']}/rounds",{},tok=admin,expect=400)  # results missing
for p in rnd['pods']: call('POST',f"/pods/{p['id']}/result",{'winner_id':p['players'][0]['user_id']},tok=admin)
r2,_=call('POST',f"/events/{ev['id']}/rounds",{},tok=admin)
e,_=call('GET',f"/events/{ev['id']}"); rnd2=e['rounds'][1]
print('round 2 bye:', [b['display_name'] for b in rnd2['byes']], '(round 1 bye was', [b['display_name'] for b in rnd['byes']],')')
assert rnd2['byes'][0]['user_id']!=rnd['byes'][0]['user_id']
# winners of round 1 (3 pts) should share a pod in round 2 (Swiss)
w1={p['players'][0]['user_id'] for p in rnd['pods']}
pod_of={x['user_id']:i for i,p in enumerate(rnd2['pods']) for x in p['players']}
print('round-1 winners in round 2 pods:', [pod_of.get(w) for w in w1])
for p in rnd2['pods']: call('POST',f"/pods/{p['id']}/result",{'winner_id':p['players'][1]['user_id']},tok=admin)
e,_=call('GET',f"/events/{ev['id']}"); print('standings:', [(s['display_name'],s['points'],s['byes']) for s in e['standings'][:5]])
fin,_=call('POST',f"/events/{ev['id']}/rounds",{},tok=admin); assert fin.get('final')
e,_=call('GET',f"/events/{ev['id']}"); fp=e['rounds'][2]['pods'][0]; top4=[s['user_id'] for s in e['standings'][:4]]
assert sorted(x['user_id'] for x in fp['players'])==sorted(top4); print('final pod = top 4:', [x['display_name'] for x in fp['players']])
call('POST',f"/events/{ev['id']}/rounds",{},tok=admin,expect=400)
# a player in the final reports; another confirms -> champion automatically
uname={v:k for k,v in ids.items()}
p1,p2=fp['players'][0]['user_id'],fp['players'][1]['user_id']
res,_=call('POST',f"/pods/{fp['id']}/result",{'winner_id':p2},tok=login(uname[p1]))
e,_=call('GET',f"/events/{ev['id']}"); assert not e['event']['winner_id']
call('POST',f"/games/{res['game_id']}/confirm",{'agree':True},tok=login(uname[p2]))
e,_=call('GET',f"/events/{ev['id']}"); print('champion:', e['event']['winner_name'], e['event']['status']); assert e['event']['winner_id']==p2 and e['event']['status']=='finished'

# ---------- weekly pods with swiss / level pairing
for mode in ['swiss','level']:
    call('PUT','/cycles/settings',{'pairing':mode,'pod_mode':'byes'},tok=admin)
    pv,_=call('POST','/cycles/preview',{},tok=admin); print(mode,'preview:', [len(p) for p in pv['rounds'][0]['pods']], 'byes', [b['display_name'] for b in pv['rounds'][0]['byes']])

# ---------- release opens -> new season, old one crowned
import datetime
yday=(datetime.date.today()-datetime.timedelta(days=1)).isoformat()
se0,_=call('GET','/seasons'); cur=se0['current']
call('PUT',f"/seasons/{cur['id']}",{'starts_on':'2026-11-01'},tok=admin)   # make room for yesterday's games
for _ in range(6): call('POST','/games',{'played_on':yday,'players':[{'user_id':ids[u]} for u in ['dan','kat','sam','lewis']],'winner_id':ids['dan']},tok=admin)
call('PUT','/releases/'+urllib.parse.quote('Release 3'),{'released':True},tok=admin)
se,_=call('GET','/seasons'); print('after opening Release 3:', [(s['name'],s['ends_on'],s['champion_name']) for s in se['seasons']][:2])
assert se['current']['name'].endswith('Release 3') and se['seasons'][1]['champion_name']=='Dan'
assert not [r for r in se['standings'] if r['games']>0], 'new season starts empty'
call('PUT','/releases/'+urllib.parse.quote('Release 3'),{'released':False},tok=admin)
call('PUT','/releases/'+urllib.parse.quote('Release 3'),{'released':True},tok=admin)
se2,_=call('GET','/seasons'); assert len(se2['seasons'])==len(se['seasons']), 're-opening does not start another season'
call('PUT',f"/seasons/{se['seasons'][1]['id']}",{'champion_id':ids['lewis']},tok=admin)
call('PUT',f"/seasons/{se['seasons'][1]['id']}",{'champion_id':ids['dan']},tok=login('sam'),expect=403)
call('PUT','/cycles/settings',{'points_win':4,'points_bye':2},tok=admin)
se3,_=call('GET','/seasons'); assert se3['points']['win']==4
posts=[json.loads(l)['content'].split('\n')[0][:80] for l in open('/tmp/hook.jsonl')]
print('discord:', posts[-4:])
print('SEASONS OK')
