# ADR-002: Plain JavaScript frontend with no build step

## Status
Accepted — 3 Dec 2026

## Context
The maintainers are comfortable with Python and SQL, less so with React toolchains. The UI is forms, tables and card grids.

## Decision
Write the SPA as ES modules served as-is: a tagged `html` template that escapes every value, a hash router, and one CSS file. No bundler, no npm dependencies in the browser.

## Alternatives considered
- **React + Vite** — nicer component model, but adds a build, dependency upgrades and a learning curve.
- **htmx + server-rendered HTML** — very light, but moves templating into the Worker and makes the card-image hydration awkward.

## Consequences
- Positive: edit a file, deploy, done. The parser module is shared with the Worker unchanged.
- Negative: no type checking; `app.js` is large. Split it by page if it keeps growing.

## Trade-off
Simplicity of maintenance over developer ergonomics.
