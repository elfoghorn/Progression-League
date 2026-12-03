# ADR-004: Card data through a cached Worker proxy

## Status
Accepted — 3 Dec 2026

## Context
Decks and pools are shown as card images. Scryfall asks clients to identify themselves and stay around 10 requests per second; a deck page needs 100 cards.

## Decision
The browser calls `POST /api/cards` with up to 75 card identifiers. The Worker forwards one `/cards/collection` request to Scryfall with a proper User-Agent, keeps only the fields the UI needs, and caches the answer at the edge for 7 days. Images load directly from `cards.scryfall.io`.

## Alternatives considered
- **Browser calls Scryfall directly** — simpler, but every viewer hits Scryfall, and CORS/headers behaviour is outside our control.
- **Store card data in D1** — fastest at read time, but a bulk-data import job and storage to manage.

## Consequences
- Positive: repeat views cost Scryfall nothing; one place to change if Scryfall's API changes.
- Negative: the proxy is public (profiles are viewable logged-out), so it's capped at 75 cards per call and cached to blunt abuse.

## Trade-off
Be a good API citizen at the cost of one small endpoint.
