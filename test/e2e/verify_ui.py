import asyncio, json, urllib.request
from playwright.async_api import async_playwright
def login(u):
    r=urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8787/api/auth/login',method='POST',headers={'content-type':'application/json'},data=json.dumps({'username':u,'password':'password1'}).encode()))
    return r.headers['set-cookie'].split(';')[0].split('=',1)[1]
PASTE = "3 Gaea's Touch (drk) 77†\n5 Stone-Throwing Devils (arn) 33†\n1 Bolt of Lightning (lea) 161\n1 Lightnig Blt\n"
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); errs=[]
        ctx=await b.new_context(viewport={'width':1360,'height':900})
        await ctx.add_cookies([{'name':'pl_session','value':login('poolie'),'domain':'127.0.0.1','path':'/'}])
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto('http://127.0.0.1:8787/#/pool'); await pg.wait_for_timeout(800)
        await pg.fill('#bulk-paste', PASTE)
        await pg.wait_for_selector('#bulk-preview table', timeout=20000); await pg.wait_for_timeout(800)
        print('sets:', [r.replace('\n',' ').replace('\t',' ')[:70] for r in await pg.locator('#bulk-preview tbody tr').all_inner_texts()])
        for li in await pg.locator('#bulk-preview li').all_inner_texts(): print('  row:', li.replace('\n', ' '))
        await pg.screenshot(path='/tmp/v_suggest.png', full_page=True)
        await pg.click('#fix-all'); await pg.wait_for_timeout(1500)
        print('disabled after fix:', await pg.is_disabled('#bulk-submit'), await pg.inner_text('#bulk-submit'))
        await pg.click('#bulk-submit'); await pg.wait_for_timeout(1500)
        ctx2=await b.new_context(viewport={'width':1360,'height':900})
        await ctx2.add_cookies([{'name':'pl_session','value':login('brad'),'domain':'127.0.0.1','path':'/'}])
        a=await ctx2.new_page(); a.on('pageerror', lambda e: errs.append(str(e)))
        a.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await a.goto('http://127.0.0.1:8787/#/admin'); await a.wait_for_timeout(1500)
        before = await (await a.request.get('http://127.0.0.1:8787/api/pool?status=pending')).json()
        print('pending before:', len(before), 'button:', await a.inner_text('#pick-passed'))
        await a.click('#pick-passed'); await a.wait_for_timeout(200)
        print('verify button:', await a.inner_text('#verify-many'))
        await a.screenshot(path='/tmp/v_console.png', full_page=True)
        await a.click('#verify-many'); await a.wait_for_timeout(1500)
        after = await (await a.request.get('http://127.0.0.1:8787/api/pool?status=pending')).json()
        print('pending after:', len(after), [(x['set_code'], x['display_name']) for x in after])
        print('errors:', errs); await b.close()
asyncio.run(main())
