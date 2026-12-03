# Changelog

Each version is named after the next set in the league's progression order, starting from Alpha. The version shows at the bottom of every page, so you can check what's live.

Versions are `major.minor.patch`: a new feature set bumps the middle number, a fix-only update bumps the last.

## 0.5.0, Antiquities (3 Dec 2026)
- **Seasons:** opening a release for the first time ends the current season, crowns its points leader and starts a new season the next day. Points reset; ratings carry over.
- **ELO ratings** for every player, shown on the front page and used to level pods.
- **Swiss tournaments:** a set number of rounds, byes for leftover players, an optional top-4 final whose winner is crowned automatically.
- **Weekly pods** can be levelled by rating or grouped Swiss-style by season points.
- **Deck flags** for cards outside the owner's verified pool, banned cards, wrong card count or duplicates. The console lists every flagged deck.
- **Bulk pool upload:** several sealed pools at once, one file per set.
- Console **Seasons** tab: names, champions, points values, start a season by hand.
- Database migration `0005_seasons_swiss_flags.sql` (runs automatically on deploy).

## 0.4.0, Arabian Nights
- Organiser console: to do list, pods and games, events, releases, bans, players, activity log.
- Front-page leaderboard.

## 0.3.0, Unlimited
- The full app in the Binder design: weekly and fortnightly pods, accounts with a league code, security hardening.

## 0.2.0, Beta
- Deployment to Cloudflare Workers with a D1 database.

## 0.1.0, Alpha
- First version: profiles, decklists with card images, card pool submissions, games, events.
