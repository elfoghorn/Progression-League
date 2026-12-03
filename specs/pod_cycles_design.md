# Feature: Weekly / fortnightly pod cycles

## Goal
Every cycle (a week or a fortnight), put everyone who's playing into four-player free-for-all pods, mixed so people meet different opponents, and tell them. Players arrange the game on Playgroup Live during the cycle and report the result in the app.

## Requirements (EARS)

**Settings**
- R1. The system shall store, as organiser-editable settings: cycle length (7 or 14 days), the first cycle's start date, pods per player per cycle (1–3), remainder handling (`fill` or `byes`), pairing style (`mix` or `balanced`), and whether pods are made automatically.

**Who is in a cycle**
- R2. While a player is active and *in the weekly rotation*, the system shall include them in the next cycle's pods unless they've marked themselves as sitting out that cycle.
- R3. When a player marks themselves as sitting out (or back in) for an upcoming cycle, the system shall record it for that cycle's start date only.
- R4. Where an organiser changes another player's availability, the system shall record the organiser in the audit log.

**Making pods**
- R5. When a cycle's pods are made, the system shall size pods four players first, handling the remainder by `fill` (pods of 3, or one pod of 5 when there are exactly 5) or `byes` (only pods of 4; the rest sit out).
- R6. While `byes` is in effect, the system shall pick who sits out by fewest byes so far, breaking ties at random.
- R7. When pairing players, the system shall minimise how recently and how often pod-mates have already played together, and in `balanced` mode also spread win rates across pods.
- R8. The system shall randomise turn order (seat) within each pod.
- R9. If fewer than 3 players are available, then the system shall make no pods and say why.

**Scheduling**
- R10. While auto-generation is on, when the daily scheduled job runs on or after a cycle's start date and that cycle has no pods, the system shall make them.
- R11. When the daily job runs after a cycle's end date, the system shall close that cycle; only organisers may report results for a closed cycle.
- R12. If a cycle's pods already exist, then the system shall not make a second set (scheduled or manual) unless an organiser explicitly remakes them.
- R13. If any result has been reported in a cycle, then the system shall refuse to remake that cycle's pods.
- R14. Where a Discord webhook is configured, when pods are made, the system shall post the pod list without triggering any @mentions.

**Viewing and playing**
- R15. The Pods page shall show the current cycle's dates, days left, all pods with your own first, players sitting out, and each pod's Playgroup link and result.
- R16. The Overview's "Waiting on you" panel shall include your unplayed pod for the current cycle.
- R17. Organisers shall be able to preview pods without saving, make them, and remake them.

## Design

### [Backend]

**Migration `0003_cycles_security.sql`**
- `settings(key, value)` with defaults: 7-day cycles from Monday 7 Dec 2026, 1 pod per player, `fill`, `mix`, auto on.
- `cycles(id, starts_on UNIQUE, ends_on, event_id → events, status active|closed, generated_by, created_at)`
- `cycle_byes(cycle_id, round_no, user_id)`
- `availability(user_id, starts_on, available)`
- `events.kind` (`event` | `cycle`), `users.in_rotation` (default 1)
- Security tables: `login_attempts(key, count, window_start)`, `audit_log(id, user_id, action, detail, created_at)`; `sessions` cleared (tokens now stored hashed).

**Pure module `src/pods.js`**
- `podSizes(n, mode)` → `{ sizes, byes }`
- `planCycle({ players, rounds, mode, pairing, pairWeights, byeCounts, winrates, rng })` → `[{ pods: [[ids]], byes: [ids] }]`
- `cycleWindow(date, anchor, lengthDays)` → `{ starts_on, ends_on }`

**Endpoints**

| Method & path | Who | Body / result |
|---|---|---|
| `GET /api/cycles` | anyone (login if PRIVATE) | settings, current cycle + its pods, next cycle window, my availability, recent cycles |
| `PUT /api/cycles/settings` | organiser | validated settings |
| `PUT /api/cycles/availability` | self, or organiser with `user_id` | `{ starts_on, available }` — `starts_on` must be a real cycle start, today or later |
| `POST /api/cycles/preview` | organiser | `{ starts_on? }` → proposed pods (not saved) |
| `POST /api/cycles/generate` | organiser | `{ starts_on?, replace? }` → `{ cycle_id, event_id }` |
| `PUT /api/me` | self | adds `in_rotation` |
| `scheduled()` | cron | open current cycle if missing, close ended ones, prune sessions and login attempts |

Writes for one cycle go in a single `db.batch()`: pods are linked by `(round_id, pod_no)` subqueries, so no per-player round trips.

### [Frontend]
- New **Pods** page (`#/pods`): current cycle header ("7–13 Dec · 4 days left"), your pod first, then a grid of pod cards (reusing the event pod card: Playgroup link, report result), "Sitting out this week".
- **Next cycle** panel: "You're in" / "Sit this one out" toggle with a count of who's in.
- **Organiser** panel on the same page: settings form, *Preview pods*, *Make pods now*, *Remake pods* (with confirmation; disabled once a result exists).
- Profile edit: "Include me in weekly pods" checkbox.
- Event page: cycle events show the cycle dates and hide join/round controls. Events list hides cycle events.
- Organiser page: recent audit log.

### [Security] checkpoint

| Check | Answer |
|---|---|
| Auth | Settings, preview, generate: organiser only (server-side `admin` route flag). Availability: logged-in user for self; `user_id` honoured only for organisers |
| Authz (IDOR) | Availability writes ignore `user_id` from non-organisers. Pod link and result endpoints keep the pod-membership check and add "cycle not closed" for non-organisers |
| Input validation | Settings: whitelisted enums and integer ranges, ISO date regex. `starts_on` must align with the cycle grid and not be in the past. Booleans coerced |
| Output | Pod lists expose display names and user IDs only, as elsewhere |
| Rate limiting | Generation is idempotent and organiser-only; preview is CPU-bounded by the optimiser budget |
| Logging | `audit_log` rows for settings changes, generate/remake, and organiser availability changes; cron outcome via `console.log` (Workers Logs) |
| Outbound | Discord webhook URL is a secret, never returned by the API. Posts use `allowed_mentions: { parse: [] }` and are truncated to 2,000 characters |
| Concurrency | `UNIQUE(cycles.starts_on)` prevents duplicate cycles; batch transaction prevents half-written pods |

## Acceptance criteria
1. With 11 available players in `fill` mode, a cycle has pods of 4, 4, 3. In `byes` mode it has 4, 4 and 3 players sit out. Over the next cycles, the people who sat out are not picked again until everyone else has had a bye.
2. Running the scheduled job twice on the same day makes one set of pods.
3. Remaking a cycle after a result has been reported is refused with a clear message.
4. A player who marks "sit this one out" isn't in the next cycle's pods; the week after, they are.
5. Week to week, repeat pod-mates are kept to the mathematical minimum: zero with 16+ players, and with 8 players exactly 4 pairs. With two pods of four, each new pod must take two people from the same old pod. (Checked by `test/pods.test.js`.)
6. A non-organiser can't change settings, generate, or set another player's availability (403).
7. Discord message contains no live mentions even if a display name is `@everyone`.

## Implementation plan
- [x] Design docs and ADRs
- [ ] Migration 0003
- [ ] `src/pods.js` + Node unit tests for sizing, byes rotation and mixing
- [ ] Cycle endpoints, scheduled handler, Discord post
- [ ] Security hardening: hashed sessions, login throttle, audit log, CSP, constant-time league code, stored PBKDF2 iterations, batched game writes
- [ ] Pods page, availability toggle, organiser settings, profile opt-out, audit list
- [ ] End-to-end tests against `wrangler dev` (including `/__scheduled`), screenshots
