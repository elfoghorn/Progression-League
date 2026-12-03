# ADR-006: Daily idempotent cron for cycle generation

## Status
Accepted — 3 Dec 2026

## Context
Pods should appear at the start of each cycle without anyone pressing a button, and a missed run must not leave a week without pods.

## Decision
One Cron Trigger runs daily at 07:00 UTC. It works out which cycle today falls in, and if that cycle has no pods (and auto-generation is on) it makes them. It also closes cycles whose end date has passed. Generation first inserts the cycle row with `UNIQUE(starts_on)`; if that fails, the cycle already exists and nothing happens.

## Alternatives considered
- **Cron exactly on the cycle's start day** — cron expressions can't express "every other Monday from 7 Dec", and a single failure loses the week.
- **Durable Object alarms** — precise scheduling, but another product to learn and paid-plan only.
- **Manual only** — simplest, but relies on an organiser remembering.

## Consequences
- Positive: self-healing (tomorrow's run catches today's failure); organisers can still generate early or remake.
- Negative: pods land at 07:00 UTC, not a chosen local time. Players set "sitting out" before then.

## Trade-off
Robustness over precise timing.
