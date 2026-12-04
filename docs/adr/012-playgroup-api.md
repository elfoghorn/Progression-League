# ADR-012: Playgroup.gg public API for lobbies, linked accounts and results

## Status
Accepted — 4 Dec 2026. Supersedes the "no API" part of ADR-009.

## Context
Playgroup.gg now publishes a public API (`https://playgroup.gg/api/public/v1`, spec at `/.well-known/openapi.yaml`). With an API key (Bearer token, created in a Playgroup account's settings) it can create Playgroup Live sessions, list a playgroup's members and list its games with each participant's Playgroup user ID and whether they won. It has no webhooks and can't create or edit games.

## Decision
- **One key, an organiser's.** The Worker holds `PLAYGROUP_API_KEY` as a secret. Players never handle keys.
- **Lobbies:** *Start game on Playgroup* on a pod calls `POST /live_sessions` (private, in the league's playgroup, optional Playscore league and bracket) and stores the link in `pods.table_link`, so the existing *Join table* flow shows it to the pod. A second click returns the stored link instead of making another table.
- **Linked accounts:** a player's existing *Playgroup username* is matched (ignoring case and a leading @) against `GET /playgroups/{id}/members`, and the Playgroup user ID is stored in `users.playgroup_user_id` (unique: the first player to claim an account keeps it).
- **Results:** a cron every 15 minutes, plus *Check for new games now*, reads `GET /playgroups/{id}/games`. Each finished game not seen before goes in `playgroup_games` and is:
  - **logged** as a confirmed game against the open pod with exactly the same (linked) players, winner and length taken from Playgroup, deck from the pod's usual rule; or
  - **unmatched**, for an organiser to log (into a pod or as a game outside pods) or ignore, when a player isn't linked or no open pod has those players; or
  - **ignored** when nobody in it is a league player.
- **Free-plan limits:** at most 3 games are imported per run (`more: true` tells the console to call again). The list order isn't documented, so the sync detects newest-first vs oldest-first from the IDs and keeps a page cursor for the oldest-first case.

## Alternatives considered
- **Each player's own key:** would let lobbies be created as the player, but asks every player to make and paste a secret, and we'd have to store them.
- **Polling more often:** not needed for weekly pods, and the 15-minute cron stays well inside the free plan.
- **Logging unmatched games automatically as games outside pods:** risks counting casual games and games with guests in the league table, so an organiser decides.

## Consequences
- Results only flow for linked players; the dashboard asks unlinked players to join the playgroup and add their username.
- Tables are created by the key's account. If Playgroup seats the creator, the organiser who owns the key may need to leave the table: check this on the first real game.
- If Playgroup changes its API, sync errors show in Console → Playgroup and in the Worker logs; manual result reporting keeps working.
