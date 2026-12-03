# ADR-003: Username/password sessions gated by a league code

## Status
Accepted — 3 Dec 2026

## Context
Only league members should sign up. Players use Discord, but not everyone wants to link it, and OAuth needs an app registration and redirect handling.

## Decision
Accounts are username + password (PBKDF2-SHA256, per-user salt, iterations stored with the hash). Sign-up needs a shared league code held as a Worker secret. Sessions are random tokens in an HttpOnly cookie; only the token's SHA-256 is stored. Failed logins are rate limited per username and per IP.

## Alternatives considered
- **Discord OAuth** — no passwords to manage, and real Discord IDs would allow @mentions in pod posts. More setup; good future upgrade.
- **Magic links by email** — needs an email provider and collecting emails we otherwise don't need.
- **JWTs** — stateless, but revocation (logout, password reset) needs a denylist anyway.

## Consequences
- Positive: works with zero external services; organisers can reset passwords.
- Negative: password reuse risk sits with players; the league code is shared, so rotate it if it leaks.

## Trade-off
Lowest setup cost now, with a clean path to Discord sign-in later.
