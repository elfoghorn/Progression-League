# ADR-009: Playgroup Live integration by shared lobby links

## Status
Accepted — 3 Dec 2026. Partly superseded by [ADR-012](012-playgroup-api.md): lobbies and results now go through Playgroup's public API when it is connected. Pasting a link still works as a fallback.

## Context
Games are played on Playgroup Live. Lobbies are created at `playgroup.gg/live_sessions/new` and shared by link. We found no documented API for a third-party site to create lobbies.

## Decision
Each pod card has *Create a game on Playgroup* (opens a new lobby page) and a box to paste the lobby link. Once saved, every pod member gets *Join table*. Decks have *Copy for Playgroup*, which copies a plain list for its paste-a-decklist import.

## Alternatives considered
- **Create lobbies via API** — ideal, not available to us.
- **Embed Playgroup in the page** — likely blocked by framing rules, and confusing.

## Consequences
- Positive: works today with no credentials or scraping.
- Negative: one manual step per pod. Results are still reported here, not pulled from Playgroup.

## Trade-off
Works now; one place to change if an API appears.
