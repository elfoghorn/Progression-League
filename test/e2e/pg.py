import json, urllib.request, urllib.error, subprocess
B='http://127.0.0.1:8787/api'
def call(m,p,b=None,tok=None,expect=200):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,method=m,headers=h,data=None if m=='GET' else json.dumps(b or {}).encode())); code=r.status; raw=r.read(); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e: code=e.code; raw=e.read(); ck=None
    assert code==expect,(m,p,code,raw[:400]); return json.loads(raw or b'{}'), (ck.split(';')[0].split('=',1)[1] if ck else None)
def st(**kw): json.dump(kw, open('/tmp/pg_state.json','w'))
admin=call('POST','/auth/login',{'username':'brad','password':'password1'})[1]
toks, ids = {}, {}
for n in ['ana','ben','cal','dee','eve']:
    t=call('POST','/auth/register',{'username':n,'password':'password1','display_name':n.title(),'league_code':'nerdvana'})[1]
    toks[n]=t; ids[n]=call('GET','/me',tok=t)[0]['user']['id']
MEMBERS=[{'user_id':900,'username':'brad_pg','admin':True,'joined_at':'2026-01-01T00:00:00Z'}]+[{'user_id':100+i,'username':f'{n.title()}_PG','admin':False,'joined_at':'2026-01-02T00:00:00Z'} for i,n in enumerate(['ana','ben','cal','dee'])]
st(members=MEMBERS, games=[])

me,_=call('GET','/me',tok=toks['ana']); print('before setup:', me['playgroup']); assert me['playgroup']['enabled'] is False
pgd,_=call('GET','/playgroup',tok=admin); print('connected as', pgd['account'], [g['name'] for g in pgd['playgroups']]); assert pgd['connected'] and pgd['account']=='brad_pg'
call('GET','/playgroup',tok=toks['ana'],expect=403)
call('PUT','/playgroup',{'playgroup_id':77,'league_id':5,'bracket':3,'invite_url':'https://evil.example/x'},tok=admin,expect=400)
call('PUT','/playgroup',{'playgroup_id':77,'league_id':5,'bracket':3,'invite_url':'https://playgroup.gg/playgroups/join?playgroup_invite_token=abc'},tok=admin)
me,_=call('GET','/me',tok=toks['ana']); print('after setup:', me['playgroup']); assert me['playgroup']['enabled'] and not me['playgroup']['linked'] and 'abc' in me['playgroup']['invite_url']

# linking: case and a leading @ don't matter; a name not in the playgroup stays unlinked
prof=lambda n,pgn: {'display_name':n.title(),'bio':'','avatar_card':'','playgroup_name':pgn,'discord_name':'','cube_url':'','in_rotation':True}
r,_=call('PUT','/me',prof('ana','@ana_pg'),tok=toks['ana']); assert r['playgroup_linked'] is True
for n in ['ben','cal','dee']: assert call('PUT','/me',prof(n,f'{n.upper()}_PG'),tok=toks[n])[0]['playgroup_linked'] is True
r,_=call('PUT','/me',prof('eve','eve_pg'),tok=toks['eve']); assert r['playgroup_linked'] is False; print('eve (not in playgroup) linked:', r['playgroup_linked'])
# two players can't claim the same Playgroup account
r,_=call('PUT','/me',prof('eve','ana_pg'),tok=toks['eve']); assert r['playgroup_linked'] is False and call('GET','/me',tok=toks['ana'])[0]['playgroup']['linked']

# an event pod with the four linked players
ev,_=call('POST','/events',{'name':'PG Night','format':'pods','user_ids':[str(ids[n]) for n in ['ana','ben','cal','dee']]},tok=admin)
call('POST',f"/events/{ev['id']}/rounds",{'seeding':'random'},tok=admin)
pod=call('GET',f"/events/{ev['id']}")[0]['rounds'][0]['pods'][0]
call('POST',f"/pods/{pod['id']}/playgroup",{},tok=toks['eve'],expect=403)
r,_=call('POST',f"/pods/{pod['id']}/playgroup",{},tok=toks['ben']); print('lobby:', r)
sent=json.loads(open('/tmp/pg_lobbies.log').read().strip().split('\n')[-1]); print('sent to Playgroup:', sent)
assert sent=={'player_amount':4,'life_amount':40,'playgroup_id':77,'league_id':5,'bracket':3,'discoverable':False,'client_identifier':f"progression-league-pod-{pod['id']}"}
r2,_=call('POST',f"/pods/{pod['id']}/playgroup",{},tok=toks['cal']); assert r2['url']==r['url'] and r2['existing']
assert call('GET',f"/events/{ev['id']}")[0]['rounds'][0]['pods'][0]['table_link']==r['url']

# results: one matching game, one in progress, one with a guest, one with nobody from the league
P=lambda uid,name,win=False: {'id':uid*10,'winner':win,'deck_id':1,'user_id':uid,'deck_name':'Deck','user_name':name}
st(members=MEMBERS, games=[
  {'id':501,'started_at':'2026-12-04T19:00:00Z','ended_at':'2026-12-04T20:12:00Z','playgroup_id':77,'win_con':'combat','participations':[P(100,'Ana_PG'),P(101,'Ben_PG',True),P(102,'Cal_PG'),P(103,'Dee_PG')]},
  {'id':502,'started_at':'2026-12-04T21:00:00Z','ended_at':None,'playgroup_id':77,'participations':[P(100,'Ana_PG'),P(101,'Ben_PG')]},
  {'id':503,'started_at':'2026-12-04T18:00:00Z','ended_at':'2026-12-04T18:40:00Z','playgroup_id':77,'participations':[P(100,'Ana_PG',True),P(102,'Cal_PG'),P(555,'Guest')]},
  {'id':504,'started_at':'2026-12-03T18:00:00Z','ended_at':'2026-12-03T18:40:00Z','playgroup_id':77,'participations':[P(777,'Stranger',True),P(778,'Other')]},
])
tot={'logged':0,'unmatched':0,'ignored':0}
for _ in range(5):
    r,_=call('POST','/playgroup/sync',{},tok=admin)
    for k in tot: tot[k]+=r[k]
    if not r['more']: break
print('sync:', tot); assert tot=={'logged':1,'unmatched':1,'ignored':1}
pod=call('GET',f"/events/{ev['id']}")[0]['rounds'][0]['pods'][0]; g,_=call('GET',f"/games/{pod['game_id']}")
print('game:', g['status'], g['winner_name'], g['duration_min'], g['played_on'], g['notes'])
assert g['status']=='confirmed' and g['winner_id']==ids['ben'] and g['duration_min']==72 and g['played_on']=='2026-12-04'
again,_=call('POST','/playgroup/sync',{},tok=admin); assert again['logged']==again['unmatched']==0, again
pgd,_=call('GET','/playgroup',tok=admin); um=pgd['unmatched']; print('to sort out:', [(u['id'],u['note']) for u in um]); assert [u['id'] for u in um]==[503]
r,_=call('POST','/playgroup/games/503',{'action':'log','pod_id':pod['id']},tok=admin,expect=409)
r,_=call('POST','/playgroup/games/503',{'action':'log'},tok=admin); g2,_=call('GET',f"/games/{r['game_id']}"); print('logged by hand:', [p['display_name'] for p in g2['players']], 'winner', g2['winner_name'])
assert g2['winner_id']==ids['ana'] and len(g2['players'])==2
call('POST','/playgroup/games/503',{'action':'ignore'},tok=admin,expect=409)
# the 15-minute cron picks up a newly finished game
s=json.load(open('/tmp/pg_state.json')); s['games'][1]['ended_at']='2026-12-04T22:00:00Z'; s['games'][1]['participations'][0]['winner']=True; json.dump(s,open('/tmp/pg_state.json','w'))
urllib.request.urlopen('http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*').read()
import time; time.sleep(2)
pgd,_=call('GET','/playgroup',tok=admin); print('after cron:', pgd['counts'], [(u['id'],u['note']) for u in pgd['unmatched']])
assert pgd['counts'].get('unmatched')==1 and [u['id'] for u in pgd['unmatched']]==[502]
call('POST','/playgroup/games/502',{'action':'ignore'},tok=admin)
ua=[l for l in open('/tmp/pg_calls.log') if 'ua=' in l][-1]; print('user agent:', ua.split('ua=')[1].strip())
print('PG OK')
