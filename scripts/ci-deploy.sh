#!/usr/bin/env bash
# Deploys the league site to Cloudflare. Run by .github/workflows/deploy.yml on every push to main.
#
# Needs in the environment (GitHub repository secrets):
#   CLOUDFLARE_API_TOKEN   token with Workers Scripts: Edit and D1: Edit
#   CLOUDFLARE_ACCOUNT_ID
#   LEAGUE_CODE            the code players need to sign up
# Optional:
#   DISCORD_WEBHOOK_URL    post each cycle's pods to Discord (secret)
#   SITE_URL               your site's address, for links in Discord posts (repository variable)
set -euo pipefail

DB_NAME="progression-league"
: "${CLOUDFLARE_API_TOKEN:?Add the CLOUDFLARE_API_TOKEN repository secret}"
: "${CLOUDFLARE_ACCOUNT_ID:?Add the CLOUDFLARE_ACCOUNT_ID repository secret}"
: "${LEAGUE_CODE:?Add the LEAGUE_CODE repository secret - players need it to sign up}"

# 1. Find the D1 database by name, creating it on the very first deploy
find_db() {
  npx wrangler d1 list --json | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      const db = JSON.parse(s).find(d => d.name === process.argv[1]);
      process.stdout.write(db ? String(db.uuid || db.id || db.database_id || "") : "");
    });' "$DB_NAME"
}
DB_ID="$(find_db)"
if [ -z "$DB_ID" ]; then
  echo "First deploy: creating the $DB_NAME database in western Europe"
  npx wrangler d1 create "$DB_NAME" --location weur
  DB_ID="$(find_db)"
fi
if [ -z "$DB_ID" ]; then echo "::error::Could not find or create the D1 database"; exit 1; fi
sed -i "s/^database_id = .*/database_id = \"$DB_ID\"/" wrangler.toml
echo "Using database $DB_NAME ($DB_ID)"

# 2. Bring the database schema up to date (only new migrations run)
npx wrangler d1 migrations apply "$DB_NAME" --remote

# 3. Deploy, uploading secrets with the same version so the site never runs without the league code
SECRETS="$(mktemp)"
trap 'rm -f "$SECRETS"' EXIT
node -e '
  const out = { LEAGUE_CODE: process.env.LEAGUE_CODE };
  if (process.env.DISCORD_WEBHOOK_URL) out.DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
  require("fs").writeFileSync(process.argv[1], JSON.stringify(out), { mode: 0o600 });' "$SECRETS"

ARGS=(--secrets-file "$SECRETS")
if [ -n "${SITE_URL:-}" ]; then ARGS+=(--var "SITE_URL:${SITE_URL}"); fi
npx wrangler deploy "${ARGS[@]}"
