End-to-end checks against a local `wrangler dev` with a fresh database and `.dev.vars` containing `LEAGUE_CODE=nerdvana`.
Run `smoke.py` first (it creates the accounts), then `cycles.py`, then `console.py`. For the Discord check in `cycles.py`, point
`DISCORD_WEBHOOK_URL` at a local listener on http://127.0.0.1:9999/hook that appends each request body to `/tmp/hook.jsonl`.
