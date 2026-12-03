# ADR-001: Host on Cloudflare Workers, D1 and static assets

## Status
Accepted — 3 Dec 2026

## Context
The league needs a small always-on web app with a relational store, scheduled jobs and no server to look after. Volunteers maintain it, and the budget is zero.

## Decision
One Cloudflare Worker serves `/api/*`, static assets serve everything else, D1 (SQLite) stores the data, and a Cron Trigger runs scheduled work. One `wrangler deploy` ships the lot.

## Alternatives considered
- **Cloudflare Pages + Functions** — same runtime, but Workers static assets is now the recommended path and keeps config in one file.
- **Supabase / Firebase** — hosted Postgres or Firestore with built-in auth. Strong option, but a second vendor and more moving parts, and the free tiers pause idle projects.
- **A small VPS (Flask/Django)** — familiar Python, but someone has to patch, back up and pay for it.

## Consequences
- Positive: free for this scale, global edge, point-in-time recovery built into D1, no servers.
- Negative: free-plan limits (10 ms CPU, 50 queries per invocation) shape the code; SQLite's `ALTER TABLE` is limited, so migrations add columns rather than rewriting tables.

## Trade-off
Zero cost and zero operations are worth more here than raw compute headroom.
