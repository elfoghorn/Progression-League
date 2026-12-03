# ADR-005: Model pod cycles as events

## Status
Accepted — 3 Dec 2026

## Context
The league wants pods made automatically every week or fortnight. The app already has events → rounds → pods, with table links, result reporting and standings built on them.

## Decision
A cycle is a row in `cycles` (start date, end date, status) pointing at an `event` with `kind = 'cycle'`. Each cycle's pods are that event's rounds — one round if each player plays once per cycle, more if the organisers set "pods per player" higher.

## Alternatives considered
- **Separate cycle/pod tables** — cleaner names, but duplicates the pod card, result reporting, confirmation and standings logic.
- **Make `pods.round_id` nullable and hang pods off cycles** — SQLite can't relax a NOT NULL column without rebuilding the table and its foreign keys.

## Consequences
- Positive: every pod feature works for cycles for free; only one migration that adds columns and tables.
- Negative: cycle events must be hidden from the one-off Events list, and the event page needs a cycle-aware header.

## Trade-off
Reuse over purity.
