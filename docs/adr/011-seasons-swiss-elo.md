# ADR-011: Seasons, Swiss and ELO ratings

## Status
Accepted

## Context
Each release of new sets is a season with its own winner, and scores reset between seasons. The league also wants fair, levelled pods and full Swiss tournaments with byes, using data that carries across seasons.

## Decision
- **Seasons are date ranges** (`seasons.starts_on` / `ends_on`). Standings are computed on read from confirmed games in that range, not stored. Opening a release block for the first time ends the current season today and starts the next one tomorrow, so games played on release day still belong to the old season.
- **Two numbers per player.** *Points* (win 3, draw 1, bye 1 by default, editable) rank a season or a Swiss event and reset. *Rating* is a multiplayer ELO (start 1500, K = 32/(n−1) per pairwise result: the winner beats each opponent, the rest draw) computed over all confirmed games ever, so it carries over.
- **Pairing reuses the existing optimiser** (ADR-008) with an extra cost term: the variance of a "level" value within each pod. Levelled pods use rating; Swiss uses points plus a small rating tiebreak. Repeat-opponent avoidance still applies.
- **Swiss byes** go to the player with the fewest byes so far, then the lowest rank. They are stored (`event_byes`, `cycle_byes`) and score bye points. An optional top-4 final crowns the champion automatically when its result is confirmed.

## Alternatives considered
- **Storing standings tables per season:** faster reads, but they go stale whenever a result is edited, disputed or the points change. Recomputing over a few hundred games stays well inside the free plan's CPU budget.
- **Glicko or TrueSkill:** better for multiplayer, but harder to explain to players and overkill for a league of this size.
- **Resetting ratings each season:** would throw away exactly the data needed to level pods early in a season.

## Consequences
- Changing points re-scores past seasons too (stated in the console).
- Ratings change retroactively if an old result is edited. That's intended: the record is the source of truth.
- If a league grows to thousands of games, ELO should be cached per game.
