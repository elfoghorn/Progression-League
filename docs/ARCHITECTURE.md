# Progression League — Architecture

Status: v2 (adds scheduled pod cycles and security hardening) · Last reviewed: 3 Dec 2026

## 1. What the system is for

A web app for a private Magic: The Gathering Commander league. Commander is played as **four-player free-for-all**: four players at one table, one winner. The league's card pool grows set by set through Magic's history. The app replaces the Google Form + spreadsheet with:

| # | Capability | Who uses it |
|---|---|---|
| F1 | Player accounts and profiles (record, decks, pool, games) | Everyone |
| F2 | Deck lists with versions, card images, and a pool/ban legality check | Players |
| F3 | Card pool submissions per set, verified by an organiser | Players → organisers |
| F4 | Game logging with peer confirmation | Players |
| F5 | **Pod cycles** — every week or fortnight, put everyone who's available into four-player pods, post them, collect results | Automatic + organisers |
| F6 | One-off events (pod rounds, knockout) | Organisers |
| F7 | Ban list, unbans and lowest-win-rate picks with history | Organisers |
| F8 | Set schedule (which sets are open, boosters per set) | Organisers |
| F9 | Playgroup Live table links per pod | Players |

### Non-functional requirements

| Area | Requirement | Why it is enough |
|---|---|---|
| Scale | 5–40 players, a few hundred requests a day | A friend-group league. Nothing here needs to scale past one small database |
| Cost | £0 on Cloudflare's free tier. Must still work if the league moves to the $5/month paid plan | Hobby project |
| Performance | Pages usable in < 2 s on a phone; API p95 < 300 ms | Single-region D1, edge Worker |
| Availability | Best effort (~99%). A missed day of the scheduled job must be recoverable | Games are arranged over days, not minutes |
| Data loss | RPO ≤ 24 h: D1 Time Travel (7 days on free, 30 on paid) + organiser JSON export | Losing a day of results is annoying, not serious |
| Security | No emails or real names needed. Passwords hashed. Only organisers can change other people's data | Low-sensitivity data, but accounts must not be hijackable |
| Maintainability | One repo, one deploy command, no build step, readable by a Python/SQL person | Maintained by league volunteers |

### Platform constraints that shape the design (Cloudflare Workers Free)

- **10 ms CPU per request and per cron run.** Time waiting on the database or network does not count. The pod optimiser therefore runs on a fixed evaluation budget, not "until good enough".
- **50 D1 queries per invocation.** Multi-row writes go through `db.batch()`, one transaction, and pod creation never loops one query per player.
- **5 cron triggers per account.** We use one, daily.

The paid plan lifts all three ($5/month), so none of these choices block upgrading.

## 2. Architecture

```mermaid
graph TD
    subgraph Browser
        SPA["Single-page app<br/>public/js/app.js"]
    end
    subgraph Cloudflare["Cloudflare edge"]
        Assets["Static assets<br/>HTML / CSS / JS + _headers (CSP)"]
        Worker["Worker — src/worker.js<br/>REST API under /api/*"]
        Cron["Cron trigger<br/>daily 07:00 UTC"]
        Cache[("Edge cache<br/>card data, 7 days")]
        D1[("D1 (SQLite)<br/>league data")]
    end
    Scryfall["Scryfall API<br/>card data"]
    ScryImg["cards.scryfall.io<br/>card images"]
    Discord["Discord webhook<br/>(optional)"]
    Playgroup["Playgroup Live<br/>game tables"]

    SPA -- "GET /, /js, /css" --> Assets
    SPA -- "fetch /api/* (cookie session)" --> Worker
    SPA -- "<img>" --> ScryImg
    SPA -. "players open table links" .-> Playgroup
    Worker --> D1
    Worker -- "POST /cards/collection" --> Scryfall
    Worker --> Cache
    Cron --> Worker
    Worker -- "new pods posted" --> Discord
```

One deployable unit: static assets and the Worker ship together with `wrangler deploy`, run by Cloudflare Workers Builds on every push to `main`, with migrations applied first. GitHub Actions runs the tests (ADR-010). The Worker only runs for `/api/*` (`run_worker_first`). Everything else is served straight from the asset store, which is free and unmetered.

### Components

| Component | Responsibility | Notes |
|---|---|---|
| `public/js/app.js` | Hash-routed SPA: rendering, forms, Scryfall image hydration | Escapes all interpolated values through a tagged `html` template |
| `public/js/cardlist.js` | Decklist parser shared by browser and Worker | One parser, so the live deck check and the stored check always agree |
| `src/worker.js` | Router, auth, validation, business rules, scheduled job | Plain JS module, no framework |
| `src/pods.js` | Pod sizing and pairing optimiser (pure functions) | Testable in Node without Cloudflare |
| D1 | All league state | Schema in `migrations/` |
| Cron | Opens new cycles, closes finished ones, posts to Discord | Idempotent; safe to run twice |

### Data model

```mermaid
erDiagram
    users ||--o{ decks : owns
    decks ||--o{ deck_versions : "has versions"
    users ||--o{ pool_submissions : submits
    sets ||--o{ pool_submissions : "for set"
    games ||--o{ game_players : has
    users ||--o{ game_players : plays
    deck_versions ||--o{ game_players : "played with"
    events ||--o{ rounds : has
    rounds ||--o{ pods : has
    pods ||--o{ pod_players : seats
    pods |o--o| games : "result"
    cycles |o--|| events : "is a"
    cycles ||--o{ cycle_byes : "sat out"
    users ||--o{ availability : "per cycle"
    users ||--o{ bans : "chosen by"
    users ||--o{ audit_log : "acted"
```

A **cycle** is a week or fortnight. Under the hood it is an `event` (kind `cycle`) with one or more rounds of pods, so pods, table links, result reporting and standings work the same as for one-off events. See [ADR-005](adr/005-cycles-as-events.md).

### Key flows

**Making a cycle's pods (scheduled or by an organiser)**

```mermaid
sequenceDiagram
    participant C as Cron (07:00 UTC) / organiser
    participant W as Worker
    participant D as D1
    participant X as Discord
    C->>W: scheduled() / POST /api/cycles/generate
    W->>D: read settings, today's cycle window
    W->>D: INSERT cycles(starts_on) — UNIQUE claim
    alt cycle already exists
        W-->>C: nothing to do (idempotent)
    else claimed
        W->>D: players in rotation, minus "sitting out"
        W->>D: last 120 days of who-played-whom, bye counts
        W->>W: size pods (4s first), pick byes, optimise pairings (bounded)
        W->>D: batch: event, rounds, pods, seats, byes (one transaction)
        W->>X: post pod list (mentions disabled)
    end
```

**A pod's game**: someone opens a Playgroup Live table and pastes the link into the pod. The others click *Join table*. After the game anyone in the pod reports the winner. A second pod member confirms, or an organiser does, and the result counts toward win rates and ban duty.

## 3. Security model

| Concern | Control |
|---|---|
| Sign-up | League code (Worker secret), compared in constant time. First account becomes organiser |
| Passwords | PBKDF2-SHA256, per-user salt, iteration count stored with the hash so it can change later |
| Sessions | 32-byte random token in an `HttpOnly; Secure; SameSite=Lax` cookie. **Only its SHA-256 is stored**, so a database leak doesn't hand out live sessions. 30-day expiry |
| Brute force | Failed logins are counted per username and per IP in D1. Over the limit → HTTP 429 for 15 minutes |
| CSRF | State-changing requests must be JSON with a same-origin `Origin`. Cookies are `SameSite=Lax` |
| Authorisation | Checked server-side per route: owner-or-organiser for decks/pools, pod membership for table links and results, game membership for confirmations, organiser for everything league-wide |
| Injection | Every SQL statement is parameterised. The only interpolated values are integer limits |
| XSS | All HTML built through an escaping template. User URLs must be `http(s)://`. CSP blocks inline and third-party scripts |
| Data exposure | API responses never include password hashes, salts or session tokens. The export strips them too |
| Outbound | Discord posts set `allowed_mentions: {parse: []}`, so a display name like `@everyone` can't ping the server |
| Audit | Organiser actions (role changes, password resets, pool reviews, game edits, bans, cycle generation) go to `audit_log`, viewable on the Organiser page. Failed logins go to Workers Logs |

## 4. Failure modes

| Failure | Effect | Mitigation |
|---|---|---|
| Cron run fails or is skipped | Pods not posted that morning | The next daily run (or any organiser's *Make pods now*) generates the missing cycle. Generation is keyed on the cycle's start date, so it never duplicates |
| Two generations at once (cron + organiser) | Duplicate pods | `UNIQUE(cycles.starts_on)` — the second insert fails and returns the existing cycle |
| Generation fails halfway | Half-built pods | Pods, seats and byes are written in one `db.batch()` transaction. The cycle claim is removed if the batch fails |
| Scryfall down / rate-limited | No card images | Cards show as named tiles. Deck checks don't depend on Scryfall. Successful lookups are cached at the edge for 7 days |
| CPU limit hit on free plan | Error 1102 | Optimiser has a fixed evaluation budget. PBKDF2 iterations configurable (`PBKDF2_ITERATIONS`). Move to the paid plan if it recurs |
| Organiser deletes something by mistake | Lost data | D1 Time Travel restore (7/30 days). JSON export on the Organiser page |
| Player leaves mid-cycle | Pod of three plays on | Results allow any winner among pod members. Organisers can remake a cycle until its first result is in |

## 5. Risks and open questions

1. **Playgroup.gg has no documented way for us to create lobbies**, so pods use pasted links ([ADR-009](adr/009-playgroup-links.md)). If Playgroup publishes a lobby API, the pod card is the one place to change.
2. **PBKDF2 at 100k iterations is near the free plan's 10 ms CPU budget.** Workers treats the limit with some tolerance, but if logins start failing, set `PBKDF2_ITERATIONS` lower (existing hashes keep working) or upgrade.
3. **Display names aren't Discord user IDs**, so posts can't @mention people. Adding Discord sign-in (OAuth) would fix that and replace passwords — a sensible next step if the league grows.

## 6. Decision records

| ADR | Decision |
|---|---|
| [001](adr/001-cloudflare-workers-d1.md) | Host on Cloudflare Workers + D1 + static assets |
| [002](adr/002-no-build-frontend.md) | Plain JavaScript frontend with no build step |
| [003](adr/003-session-auth-league-code.md) | Username/password sessions gated by a league code |
| [004](adr/004-scryfall-proxy-cache.md) | Card data through a cached Worker proxy |
| [005](adr/005-cycles-as-events.md) | Model pod cycles as events |
| [006](adr/006-cron-idempotent-generation.md) | Daily idempotent cron for cycle generation |
| [007](adr/007-four-player-pod-sizing.md) | Four-player pods first; organiser picks pods of 3 or byes for the remainder |
| [008](adr/008-pairing-optimiser.md) | Recency-weighted repeat-opponent minimisation with bounded local search |
| [009](adr/009-playgroup-links.md) | Playgroup Live integration by shared lobby links |
| [010](adr/010-github-actions-deploy.md) | Deploy from GitHub Actions (superseded by Workers Builds; Actions now runs tests) |
| [011](adr/011-seasons-swiss-elo.md) | Seasons as date ranges, points that reset, ELO that carries over, Swiss with byes |
| [012](adr/012-playgroup-api.md) | Playgroup.gg API: one-click lobbies, linked accounts, results logged every 15 minutes |
