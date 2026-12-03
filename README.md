# Progression League

This is a web app for running a Commander progression league. It runs on Cloudflare's free tier: a Worker serves the API and the site, and D1 holds the database. Card images come from Scryfall.

## What it does

- **Profiles:** each player has their win/loss record, current decks, previous (retired) decks, their card pool by set and their game history. Profile pictures are the art of any card the player picks.
- **Decks:** upload a .txt from Moxfield, Archidekt or Draftmancer, or paste the list. Every upload is kept as a version, with a list of changes from the version before.
  - Decks show as card images grouped by type, or as a plain list.
  - Every deck is checked against the owner's *verified* pool and the ban list. Cards that aren't in the pool or are banned get flagged.
  - **Copy for Playgroup** puts a plain list on the clipboard to paste into Playgroup Live's deck import.
- **Card pool submissions:** players upload the Draftmancer sealed export for each set. Organisers review it as card images.
  - **Check against Scryfall** confirms every card was actually printed in that set.
  - Organisers then verify or reject it with a note. Duplicate submissions for the same set get flagged.
- **Games:** anyone in a game can log it (date, length, platform, table link, each player's deck, winner).
  - A result counts once a second player in the game confirms it. Anyone can dispute a result, which sends it to the organisers.
  - Results logged by organisers count straight away.
- **Pods and events:** organisers create an event, players join with a deck, and the app splits them into pods of 3–4. Seeding options:
  - random, avoiding people who've already played each other
  - balanced, spreading the top win rates across pods
  - Swiss, by wins in the event
  - knockout, where only pod winners go through
- **Playgroup Live in each pod:** any pod member clicks **Create a game on Playgroup** and pastes the lobby link back. Everyone else then gets a **Join table** button. Any pod member reports the result from the pod card.
- **Ban list:** it starts with the ante and culturally offensive cards from Appendix F. Organisers record each ban, unban and "lowest win rate picks a card" change with who chose it and the month.
  - The overview shows who's on ban duty (lowest win rate) and who chooses the next unban (highest).
- **Sets:** all 207 sets from the progression spreadsheet, with booster counts and the league blocks (Starter, Release 1–3). Organisers tick a set as *open* to let players submit pools for it.
- **Organiser page:** the pool verification queue, games needing attention, player roles and password resets, and a JSON backup download.

## Deploy (about 10 minutes)

You need a free Cloudflare account and Node.js 18+.

```bash
npm install
npx wrangler login

# 1. Create the database, then paste the database_id it prints into wrangler.toml
npx wrangler d1 create progression-league

# 2. Build the tables and load the sets + starting ban list
npm run db:migrate

# 3. Set the code players need to sign up (keeps randoms out)
npx wrangler secret put LEAGUE_CODE

# 4. Deploy
npm run deploy
```

Wrangler prints your site address (`https://progression-league.<you>.workers.dev`). Open it and create your account first: **the first account becomes the organiser**. Then share the link and league code in Discord. You can make other players organisers from the Organiser page.

To use your own domain, go to Cloudflare dashboard → Workers & Pages → progression-league → Settings → Domains & Routes.

### Settings (`wrangler.toml` → `[vars]`)

| Setting | What it does |
|---|---|
| `LEAGUE_NAME` | Name shown in the header |
| `MIN_GAMES_FOR_RANK` | Confirmed games a player needs before they appear on the win-rate table (default 3) |
| `PRIVATE` | `"true"` hides everything from anyone not logged in. Default `"false"`, so profiles and decks can be shared by link |

## Running it locally

```bash
npm install
echo 'LEAGUE_CODE=test' > .dev.vars
npm run db:migrate:local
npm run dev        # http://localhost:8787
```

## Updating the set list

The sets and starting bans are generated from the league spreadsheet:

```bash
python3 scripts/build_seed.py Progression_Spreadsheet.xlsx   # rewrites migrations/0002_seed.sql
```

The league blocks are set in `BLOCKS` at the top of that script. On a live site, it's easier to change blocks, booster counts and which sets are open from the **Sets** page while logged in as an organiser.

## How it's built

```
src/worker.js          API (auth, decks, pools, games, events/pods, bans, Scryfall proxy)
public/js/app.js       The site (plain JavaScript, no build step)
public/js/cardlist.js  Decklist parser shared by the site and the API
public/css/app.css     Styles
migrations/            Database tables and seed data
```

- Passwords are hashed with PBKDF2 and sessions are HttpOnly cookies.
- Card lookups go through the Worker (`/api/cards`), which caches Scryfall answers for a week, so nobody hammers Scryfall's rate limit.
- Card names are matched case- and accent-insensitively. Split and double-faced cards match on their front face.
- Basic lands are always allowed and never count against the pool.
