# ADR-008: Repeat-opponent minimisation with a bounded local search

## Status
Accepted — 3 Dec 2026

## Context
Pods should mix people up week to week. Optionally, strong players should be spread across pods. The free plan gives 10 ms of CPU per run.

## Decision
Score a set of pods by summing, over every pair of players sharing a pod, how recently and how often they've played together: each shared game in the last 120 days adds `1 / (1 + days_ago / 14)`, and pairs already together in an earlier round of the same cycle add 5. In `balanced` mode, add a penalty for how far each pod's average win rate sits from the league average. Search with random restarts plus pairwise-swap hill climbing, stopping at a fixed budget of score evaluations (about 12,000). Turn order within a pod is random.

## Alternatives considered
- **Pure random** — cheap, but small groups get the same tables repeatedly.
- **Exact optimisation (ILP)** — optimal, but needs a solver and won't fit the CPU budget.
- **Round-robin schedule tables** — perfect mixing for fixed numbers, breaks as soon as availability changes week to week.

## Consequences
- Positive: good mixing in a few milliseconds for 40 players; deterministic budget, so it can't blow the CPU limit.
- Negative: not guaranteed optimal; with very few players, repeats are unavoidable.

## Trade-off
Good-enough mixing, guaranteed to finish inside the limit.
