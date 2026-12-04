# Stand-in for https://playgroup.gg/api/public/v1, shaped like its OpenAPI spec. State lives in /tmp/pg_state.json.
import json, http.server, urllib.parse, os, itertools
KEY = 'testkey'; ME = {'id': 900, 'username': 'brad_pg'}
counter = itertools.count(1)
def state():
    try: return json.load(open('/tmp/pg_state.json'))
    except Exception: return {'members': [], 'games': []}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('content-type', 'application/json'); self.end_headers(); self.wfile.write(b)
    def auth(self):
        with open('/tmp/pg_calls.log', 'a') as f: f.write(f"{self.command} {self.path} ua={self.headers.get('user-agent')}\n")
        if self.headers.get('authorization') != 'Bearer ' + KEY: self.send(401, {}); return False
        return True
    def do_GET(self):
        if not self.auth(): return
        u = urllib.parse.urlparse(self.path); q = urllib.parse.parse_qs(u.query); p = u.path.replace('/api/public/v1', '')
        st = state()
        if p == '/me': return self.send(200, ME)
        if p == '/users/900/playgroups': return self.send(200, [{'id': 77, 'name': 'Nerdvana', 'game_count': 3, 'member_count': len(st['members']), 'created_at': '2026-01-01T00:00:00Z', 'leagues': [{'id': 5, 'name': 'Winter league', 'active': True}]}])
        if p == '/playgroups/77/members': return self.send(200, st['members'])
        if p == '/playgroups/77/games':
            page = int(q.get('page', ['1'])[0]); limit = int(q.get('limit', ['10'])[0])
            games = sorted(st['games'], key=lambda g: -g['id'])          # newest first
            return self.send(200, games[(page - 1) * limit: page * limit])
        self.send(404, {})
    def do_POST(self):
        if not self.auth(): return
        body = json.loads(self.rfile.read(int(self.headers.get('content-length') or 0)) or b'{}')
        if self.path.endswith('/live_sessions'):
            with open('/tmp/pg_lobbies.log', 'a') as f: f.write(json.dumps(body) + '\n')
            if body.get('playgroup_id') != 77: return self.send(403, {'error': 'Not a member of that playgroup'})
            return self.send(201, {'url': f'https://playgroup.gg/live_sessions/TEST{next(counter)}'})
        self.send(404, {})
http.server.ThreadingHTTPServer(('127.0.0.1', 9997), H).serve_forever()
