# Stand-in for api.scryfall.com/cards/search?q=e:<set>&page=N, 5 cards per page
import json, http.server, urllib.parse
CORE = ['Black Lotus','Lightning Bolt','Dark Ritual','Sol Ring','Demonic Tutor','Juggernaut','Darkpact','Lord of the Pit','Time Walk','Island','Swamp','Mountain']
SETS = {
 'lea': CORE, 'leb': CORE + ['Volcanic Island'], '2ed': CORE + ['Volcanic Island'],
 'arn': ['Juzám Djinn','Bazaar of Baghdad','Erhnam Djinn','Mountain','Stone-Throwing Devils'],
 'atq': ["Mishra's Factory",'Su-Chi','Triskelion'],
 'vis': ['Natural Order','Quirion Ranger'],
 'leg': ['Chains of Mephistopheles','Fire // Ice'],
 'drk': ["Gaea's Touch",'Maze of Ith'],
}
PAGE = 5
NUMBERS = {('drk', '77†'): "Gaea's Touch", ('arn', '33†'): 'Stone-Throwing Devils', ('lea', '161'): 'Lightning Bolt'}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):   # /cards/collection
        ids = json.loads(self.rfile.read(int(self.headers['content-length'])))['identifiers']
        data, nf = [], []
        for i in ids:
            if 'collector_number' in i:
                n = NUMBERS.get((i['set'], i['collector_number']))
                if n: data.append({'name': n, 'set': i['set'], 'collector_number': i['collector_number']})
                else: nf.append(i)
            else:
                st = i.get('set')
                hit = [(c, n) for c, ns in SETS.items() for n in ns if n.lower() == i['name'].lower() and (not st or st == c)]
                if hit: data.append({'name': hit[0][1], 'set': hit[0][0], 'collector_number': '1'})
                else: nf.append(i)
        body = json.dumps({'object': 'list', 'data': data, 'not_found': nf}).encode()
        self.send_response(200); self.send_header('content-type', 'application/json'); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = urllib.parse.parse_qs(u.query)
        code = q.get('q', [''])[0].replace('e:', ''); page = int(q.get('page', ['1'])[0])
        if code == 'm11':   # a set that isn't open: the app must never ask for it
            with open('/tmp/scryfall_hits.log', 'a') as f: f.write('m11 1\n')
            self.send_response(500); self.end_headers(); return
        cards = SETS.get(code, [])
        chunk = cards[(page - 1) * PAGE: page * PAGE]
        with open('/tmp/scryfall_hits.log', 'a') as f: f.write(f'{code} {page}\n')
        if not chunk:
            body = json.dumps({'object': 'error', 'status': 404, 'code': 'not_found'}).encode(); self.send_response(404)
        else:
            more = page * PAGE < len(cards)
            body = json.dumps({'object': 'list', 'total_cards': len(cards), 'has_more': more,
              'data': [{'object': 'card', 'name': n, 'set': code, 'all_parts': [{'name': 'Some Token'}]} for n in chunk]}).encode()
            self.send_response(200)
        self.send_header('content-type', 'application/json'); self.end_headers(); self.wfile.write(body)
http.server.ThreadingHTTPServer(('127.0.0.1', 9998), H).serve_forever()
