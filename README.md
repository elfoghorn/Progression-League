# Progression League

This is a web app for running a Commander progression league. It runs on Cloudflare's free tier: a Worker serves the API and the site, and D1 holds the database. Card images come from Scryfall.

## What it does

The look is the "Binder": a collector's binder with divider tabs for each section. Players appear as sleeved cards showing their commander's art, framed in its colour identity.

- **Profiles:** each player has their win/loss record, current decks, previous (retired) decks, their card pool by set and their game history. Profile pictures are the art of any card the player picks.
- **Decks:** upload a .txt from Moxfield, Archidekt or Draftmancer, or paste the list. Every upload is kept as a version, with a list of changes from the version before.
  - Decks show as card images grouped by type, or as a plain list.
  - Every deck is checked against the owner's *verified* pool and the ban list. A deck with cards outside the pool, banned cards, the wrong card count or duplicates gets a red flag on its sleeve, in pods and in the console's **Decks with problems** list. Flags update when a pool is verified or a ban changes.
  - **Copy for Playgroup** puts a plain list on the clipboard to paste into Playgroup Live's deck import.
- **Card pool submissions:** players paste their **whole pool** at once (or pick several files), or upload one set at a time. Organisers review each set's pool as card images.
  - Each card's set comes from its set code (`(ARN)` or `[ARN]`), a set named on its own line above it (`Alpha`, `# Arabian Nights`), the file name, or else the open set that printed it. Cards printed in more than one open set go with the rest of the list and can be moved before submitting.
  - Cards that aren't in any open set get "Did you mean" suggestions, fixable in one click: first the card at that line's set code and collector number on Scryfall (if given), then the closest names in the open sets.
  - **Checked on submission:** every card must have been printed in its set, against Scryfall's card list for that set. Lists are fetched once per set and kept in the database (`set_cards`). Basic lands are allowed in any set. A set Scryfall has no list for is saved and marked for the organisers to check.
  - **Check against Scryfall** confirms every card was actually printed in that set.
  - Organisers then verify or reject it with a note. Duplicate submissions for the same set get flagged.
- **Games:** anyone in a game can log it (date, length, platform, table link, each player's deck, winner).
  - A result counts once a second player in the game confirms it. Anyone can dispute a result, which sends it to the organisers.
  - Results logged by organisers count straight away.
- **Weekly or fortnightly pods:** a four-player free-for-all draw for everyone who's playing that cycle.
  - On the first morning of each cycle, a scheduled job makes the pods and posts them to Discord if you've connected a webhook.
  - Players can mark **Sit this one out** for any upcoming cycle, or leave the weekly pods from their profile.
  - Pairing always avoids recent opponents. On top of that, organisers choose: *levelled* (similar ELO ratings together), *Swiss* (similar season points together), or *balanced* (strong players spread out). Turn order is random.
  - When numbers don't divide by four, organisers choose between pods of 3 (everyone plays) and 4-player pods only, where the extras sit out in turn.
  - Organisers can preview a draw, make pods early, or remake them until the first result is in.
- **One-off events:** organisers create an event, players join with a deck, and the app splits them into pods. Seeding options:
  - random, avoiding people who've already played each other
  - balanced, spreading the top win rates across pods
  - knockout, where only pod winners go through
- **Swiss tournaments:** pick the number of rounds (2–6) and whether the top 4 play a final.
  - Round 1 is seeded by rating; later rounds group players on equal points. Pods are always four, and anyone left over gets a bye (bye points, never twice while others haven't had one; the lowest-ranked player gets it).
  - Standings are points, then opponents' win rate, then wins, then rating.
  - When the final's result is confirmed, its winner becomes champion and it's posted to Discord.
- **Playgroup Live in each pod:** any pod member clicks **Create a game on Playgroup** and pastes the lobby link back. Everyone else then gets a **Join table** button. Any pod member reports the result from the pod card.
- **Ban list:** it starts with the ante and culturally offensive cards from Appendix F. Organisers record each ban, unban and "lowest win rate picks a card" change with who chose it and the month.
  - The overview shows who's on ban duty (lowest win rate) and who chooses the next unban (highest).
- **Sets:** all 207 sets from the progression spreadsheet, with booster counts and the league blocks (Starter, Release 1–3). Organisers tick a set as *open* to let players submit pools for it.
- **Organiser console** (the *Console* tab, organisers only):
  - **To do:** declare winners for pods with no result (they count straight away), confirm pending or disputed results, and verify card pools, one at a time or ticked in bulk (with a shortcut to tick every pool whose cards all passed the automatic check).
  - **Pods & games:** weekly pod settings, preview/make/remake pods, and log games.
  - **Events:** create events, declare a champion (posted to Discord) and finish events.
  - **Releases:** open or close a whole release block in one click (announced on Discord), change opening months, and create new releases from the next sets.
  - **Bans:** who's on ban/unban duty, record bans, unbans and picks.
  - **Players:** roles, password resets and the weekly-pods switch, plus a JSON backup.
  - **Activity:** the audit log.
- **Starting the league:** Console → Seasons → *Start the league* begins Season 1 today. Console → Releases has a planner: pick the first release's month and a gap (2, 3, 4, 6 months or any other) to fill in every release's opening month, then change any one by hand. The first weekly pods date is in Console → Pods & games.
- **Seasons:** each release is a season. Opening a release for the first time ends the current season (games played that day still count), crowns its points leader unless an organiser picked a champion, and starts the next season the following day. Points reset; ratings carry on.
  - Points default to win 3, draw (nobody won) 1, bye 1, editable in the console's **Seasons** tab, which also renames seasons, sets champions and can start a season by hand.
- **Ratings:** a multiplayer ELO everyone starts at 1500. The winner of a pod beats each other player; the others draw with each other. It carries across seasons and is what keeps levelled pods even.
- **Playgroup.gg** (once connected, see below):
  - *Start game on Playgroup* on any pod makes a private table in the league's playgroup and gives everyone in the pod the link.
  - Players link their account by putting their Playgroup username on their profile. Unlinked players get a banner with the playgroup's join link.
  - Every 15 minutes the site reads new Playgroup games and logs each result against the open pod with the same players, as a confirmed game. Games it can't place wait in Console → Playgroup to be logged or ignored.
- **Leaderboard** on the front page: this season's points table (top three as sleeved cards) with byes, opponents' win rate and rating, last season's champion, and an *All-time rating* tab.

## How it's deployed

The Worker is connected to this GitHub repo through **Cloudflare Workers Builds**, so every push to `main` deploys the site. GitHub Actions (`.github/workflows/test.yml`) only runs the tests, so a broken change shows up as a red cross on GitHub.

The database is D1 `progression-league` (ID in `wrangler.toml`).

**One-time setup in the Cloudflare dashboard** (Worker → Settings):
1. **Build → Deploy command:** `npm run deploy`. This applies any new database migrations, then deploys.
2. **Variables & Secrets:** add a **Secret** `LEAGUE_CODE` (the code players type to sign up). Optionally add a Secret `DISCORD_WEBHOOK_URL` to post pods to Discord.
3. Set `SITE_URL` in `wrangler.toml` under `[vars]`, not in the dashboard. Each deploy resets plain variables to what's in that file; secrets are kept.

**Connecting Playgroup.gg** (optional):
1. On Playgroup.gg, sign in as an organiser who is in the league's playgroup, open account settings and create an API key.
2. In Cloudflare (Worker → Settings → Variables & Secrets) add a **Secret** `PLAYGROUP_API_KEY` with that key.
3. On the site, open Console → Playgroup, pick the playgroup (and a Playscore league or bracket if you like), paste the playgroup's join link, and save.

If a build fails on the migration step with a permissions error, edit the build's API token (Settings → Build) and add **D1 · Edit**.

Then open the site and create your account first: **the first account becomes the organiser**. On the site, open **Pods** to set the cycle length and the first start date.

`scripts/ci-deploy.sh` is a self-contained deploy script, kept in case you ever move deploys to GitHub Actions.

## Deploying by hand instead

```bash
npm install
npx wrangler login
npx wrangler secret put LEAGUE_CODE
npx wrangler secret put DISCORD_WEBHOOK_URL   # optional
npm run deploy                                # migrates the database, then deploys
```

### Updating

Push to `main`. New migrations are applied before the new code goes live.

Wrangler prints your site address (`https://progression-league.<you>.workers.dev`). Open it and create your account first: **the first account becomes the organiser**. Then share the link and league code in Discord. You can make other players organisers from the Organiser page.

To use your own domain, go to Cloudflare dashboard → Workers & Pages → progression-league → Settings → Domains & Routes.

### Settings (`wrangler.toml` → `[vars]`)

| Setting | What it does |
|---|---|
| `LEAGUE_NAME` | Name shown in the header |
| `MIN_GAMES_FOR_RANK` | Confirmed games a player needs before they appear on the win-rate table (default 3) |
| `PRIVATE` | `"true"` hides everything from anyone not logged in. Default `"false"`, so profiles and decks can be shared by link |
| `SITE_URL` | Your site's address, used for the link in Discord posts |
| `PBKDF2_ITERATIONS` | Password hashing cost (default 100000). If logins fail with "exceeded CPU" on the free plan, lower it; existing passwords keep working |

The daily job runs at 07:00 UTC (`[triggers]` in `wrangler.toml`): 7am in winter, 8am in summer, UK time. Cycle settings live in the app, on the Pods page.

## Running it locally

```bash
npm install
echo 'LEAGUE_CODE=test' > .dev.vars
npm run db:migrate:local
npm run dev        # http://localhost:8787
npm test           # pod-making unit tests (sizing, byes rotation, mixing, CPU budget)

# run the daily job by hand while `npm run dev` is running
curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+7+*+*+*"
```

To test pool checks without reaching Scryfall, run `python3 test/e2e/scryfall_mock.py` and add `SCRYFALL_API=http://127.0.0.1:9998` to `.dev.vars`. `test/e2e/pool.py` uses it.

## Updating the set list

The sets and starting bans are generated from the league spreadsheet:

```bash
python3 scripts/build_seed.py Progression_Spreadsheet.xlsx   # rewrites migrations/0002_seed.sql
```

The league blocks are set in `BLOCKS` at the top of that script. On a live site, it's easier to change blocks, booster counts and which sets are open from the **Sets** page while logged in as an organiser.

## How it's built

The design is written up in `docs/ARCHITECTURE.md`: requirements, diagrams, data model, security model and failure modes. Each decision has an ADR in `docs/adr/`, and the pod-cycle feature spec is in `specs/pod_cycles_design.md`.

```
src/worker.js          API (auth, decks, pools, games, events, pod cycles, bans, Scryfall proxy) + daily job
src/pods.js            Pod sizing and pairing (pure functions, unit-tested in test/)
public/js/app.js       The site (plain JavaScript, no build step)
public/js/cardlist.js  Decklist parser shared by the site and the API
public/css/app.css     Styles
migrations/            Database tables and seed data
```

- Passwords are hashed with PBKDF2. Sessions are HttpOnly cookies, and only a hash of each session token is stored.
- Failed logins are rate limited (8 per username and 30 per IP every 15 minutes).
- Organiser actions are written to an audit log, shown on the Organiser page.
- `public/_headers` sets a strict Content Security Policy.
- Card lookups go through the Worker (`/api/cards`), which caches Scryfall answers for a week, so nobody hammers Scryfall's rate limit.
- Card names are matched case- and accent-insensitively. Split and double-faced cards match on their front face.
- Basic lands are always allowed and never count against the pool.
