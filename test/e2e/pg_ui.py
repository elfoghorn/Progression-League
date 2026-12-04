import asyncio, json, urllib.request
from playwright.async_api import async_playwright
def call(m,p,b=None,tok=None):
    h={'content-type':'application/json'}
    if tok: h['cookie']='pl_session='+tok
    r=urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8787/api'+p,method=m,headers=h,data=None if m=='GET' else json.dumps(b or {}).encode()))
    return json.loads(r.read() or b'{}'), (r.headers.get('set-cookie') or '').split(';')[0].split('=',1)[-1]
login=lambda u: call('POST','/auth/login',{'username':u,'password':'password1'})[1]
admin=login('brad'); ana=login('ana'); eve=login('eve')
ids={u['username']:u['id'] for u in call('GET','/users')[0]}
ev,_=call('POST','/events',{'name':'Friday pods','format':'pods','user_ids':[str(ids[n]) for n in ['ana','ben','cal','dee']]},tok=admin)
call('POST',f"/events/{ev['id']}/rounds",{'seeding':'random'},tok=admin)
async def shot(b, tok, path, name, click=None):
    ctx=await b.new_context(viewport={'width':1360,'height':900})
    await ctx.add_cookies([{'name':'pl_session','value':tok,'domain':'127.0.0.1','path':'/'}])
    pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto('http://127.0.0.1:8787/'+path); await pg.wait_for_timeout(1500)
    if click:
        async with ctx.expect_page() as newp:
            await pg.click(click)
        tab = await newp.value; await pg.wait_for_timeout(1500)
        print('new tab opened at:', tab.url)
        await pg.wait_for_timeout(800)
    await pg.screenshot(path=f'/tmp/{name}.png', full_page=True); await ctx.close(); return errs
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); errs=[]
        errs+=await shot(b, eve, '#/', 'g_banner')
        errs+=await shot(b, eve, '#/me', 'g_profile')
        errs+=await shot(b, ana, f"#/event/{ev['id']}", 'g_pod_before')
        errs+=await shot(b, ana, f"#/event/{ev['id']}", 'g_pod_after', click='[data-pg-lobby]')
        errs+=await shot(b, admin, '#/admin?tab=playgroup', 'g_console')
        print('errors:', errs); await b.close()
asyncio.run(main())
