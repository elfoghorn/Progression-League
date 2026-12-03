import json, urllib.request, urllib.error, urllib.parse
B='http://127.0.0.1:8787/api'
def call(m,p,b=None,tok=None,expect=200):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,method=m,headers=h,data=None if m=='GET' else json.dumps(b or {}).encode())); code=r.status; raw=r.read(); ck=r.headers.get('set-cookie')
    except urllib.error.HTTPError as e: code=e.code; raw=e.read(); ck=None
    assert code==expect,(m,p,code,raw[:300]); return json.loads(raw or b'{}'), (ck.split(';')[0].split('=',1)[1] if ck else None)
login=lambda u: call('POST','/auth/login',{'username':u,'password':'password1'})[1]
admin=login('brad'); sam=login('sam')
call('GET','/admin/console',tok=sam,expect=403)
con,_=call('GET','/admin/console',tok=admin)
print('console: pods',len(con['pods']),'games',len(con['games']),'pools',len(con['pools']),con['counts'])
# declare a pod winner as organiser -> confirmed immediately
pod=con['pods'][0]; w=pod['players'][1]['user_id']
r,_=call('POST',f"/pods/{pod['id']}/result",{'winner_id':w},tok=admin)
g,_=call('GET',f"/games/{r['game_id']}"); assert g['status']=='confirmed' and g['winner_id']==w; print('pod winner declared, confirmed')
# confirm a pending/disputed game with a winner
pg=con['games'][0]; call('PUT',f"/games/{pg['id']}",{'winner_id':pg['players'][0]['user_id'],'status':'confirmed'},tok=admin)
g,_=call('GET',f"/games/{pg['id']}"); assert g['status']=='confirmed'; print('pending game confirmed')
# releases
rel,_=call('GET','/releases'); print('blocks', [(b['name'],b['open'],len(b['sets'])) for b in rel['blocks']], 'unassigned', len(rel['unassigned']))
call('PUT','/releases/'+urllib.parse.quote('Release 2'),{'released':True},tok=sam,expect=403)
call('PUT','/releases/'+urllib.parse.quote('Release 2'),{'released':True,'league_release':'2027-02'},tok=admin)
sets,_=call('GET','/sets'); assert all(s['released']==1 for s in sets if s['league_block']=='Release 2')
call('POST','/releases',{'name':'Release 4','league_release':'2027-10','codes':['ULG','6ED','UDS'],'released':False},tok=admin)
call('POST','/releases',{'name':'Bad','codes':['NOPE']},tok=admin,expect=400)
rel,_=call('GET','/releases'); r4=[b for b in rel['blocks'] if b['name']=='Release 4'][0]; print('Release 4:', [s['code'] for s in r4['sets']], r4['open'])
# pool submission now allowed for VIS
call('POST','/pool',{'set_code':'VIS','raw_text':'1 Natural Order'},tok=sam)
# event champion
evs,_=call('GET','/events'); ev=evs[0]
call('PUT',f"/events/{ev['id']}",{'winner_id':ev['id'] and con['pods'][0]['players'][0]['user_id'],'winner_note':'Won with a 1/1 soldier'},tok=admin)
e,_=call('GET',f"/events/{ev['id']}"); assert e['event']['status']=='finished' and e['event']['winner_name']; print('champion:', e['event']['winner_name'], e['event']['status'])
evs,_=call('GET','/events'); assert any(x.get('winner_name') for x in evs)
call('PUT',f"/events/{ev['id']}",{'winner_id':1},tok=sam,expect=403)
# leaderboard
d,_=call('GET','/dashboard'); print('leaderboard', [(x['display_name'],x['games'],round(x['winrate'],2),x.get('commander')) for x in d['leaderboard']][:4], 'unranked', len(d['unranked_players']))
assert 'unranked_players' in d
# discord posts include release + champion
posts=[json.loads(l)['content'] for l in open('/tmp/hook.jsonl')]
print('discord:', [p.split('\n')[0][:70] for p in posts[-2:]])
log,_=call('GET','/admin/audit',tok=admin); print('audit:', [a['action'] for a in log[:5]])
print('CONSOLE OK')
