# ADR-010: Deploy from GitHub Actions

## Status
Superseded — 3 Dec 2026. The Worker is connected to the repo through Cloudflare Workers Builds, with the deploy command `npm run deploy` (migrate, then deploy). GitHub Actions now only runs the tests. `scripts/ci-deploy.sh` stays as a fallback.

## Context
The league wants the site published from GitHub, without anyone running Wrangler on their own machine. A deploy has to create the database the first time, apply schema migrations, and set secrets such as the league code.

## Decision
`.github/workflows/deploy.yml` runs on every push and pull request. The **test** job runs the pod-engine unit tests and a `wrangler deploy --dry-run` build. On `main` only, the **deploy** job runs `scripts/ci-deploy.sh`, which:
1. finds the D1 database by name, creating it on the first run;
2. writes its ID into `wrangler.toml` for that run only;
3. applies new migrations;
4. runs `wrangler deploy --secrets-file`, so secrets ship with the code version.

Credentials live in GitHub repository secrets. The site address lives in a repository variable.

## Alternatives considered
- **`cloudflare/wrangler-action`** — the official action. It works, but its secret handling can't skip an optional secret (the Discord webhook), and our steps need a little shell logic between Wrangler calls. Plain `npx wrangler` with `CLOUDFLARE_API_TOKEN` in the environment does the same job and is easier to read.
- **Cloudflare Workers Builds (Git integration in the dashboard)** — no workflow file at all, but it doesn't run D1 migrations or the unit tests before deploying.
- **Committing the database ID** — simpler, but needs a manual `d1 create` first and ties the repo to one account.

## Consequences
- Positive: a new organiser can stand up the whole league from a fresh GitHub repo and a free Cloudflare account. Migrations can never lag behind code.
- Negative: the API token needs D1 edit rights. Migrations run before the new code, so they must stay backwards-compatible (add columns and tables; don't rename or drop in the same release).

## Trade-off
A slightly longer workflow in exchange for zero manual database steps.
