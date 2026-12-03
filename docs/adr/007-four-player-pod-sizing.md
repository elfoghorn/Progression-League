# ADR-007: Four-player pods first; organiser chooses how to handle the remainder

## Status
Accepted — 3 Dec 2026

## Context
Commander is played four-player free-for-all. Player counts rarely divide by four. Groups differ on whether a three-player pod or sitting someone out is worse.

## Decision
Pods are sized four-first. The remainder follows the `pod_mode` setting:

| Players | `fill` (everyone plays) | `byes` (only 4-player pods) |
|---|---|---|
| 8 | 4 4 | 4 4 |
| 9 | 3 3 3 | 4 4 + 1 sits out |
| 10 | 4 3 3 | 4 4 + 2 sit out |
| 11 | 4 4 3 | 4 4 + 3 sit out |
| 5 | one pod of 5 | 4 + 1 sits out |
| 3 | one pod of 3 | one pod of 3 |

In `byes` mode, the players who sit out are those with the fewest byes so far (ties at random), so sitting out rotates fairly.

## Alternatives considered
- **Always allow pods of 5** — keeps everyone in, but five-player Commander games run long.
- **Always byes** — purest four-player format, but unfair at small numbers without rotation.

## Consequences
- Positive: matches the format; the group picks its own fairness trade-off.
- Negative: `fill` mode yields three-player games, which skew win rates slightly (1-in-3 vs 1-in-4). The leaderboard shows raw win rate; a "wins above expected" column could correct for it later.

## Trade-off
Format fidelity, with the group in control of the remainder.
