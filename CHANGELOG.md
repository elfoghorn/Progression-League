# Changelog

Each version is named after the next set in the league's progression order, starting from Alpha. The version shows at the bottom of every page, so you can check what's live.

Versions are `major.minor.patch`: a new feature set bumps the middle number, a fix-only update bumps the last.

## 0.8.0, The Dark (4 Dec 2026)
- **Playgroup.gg connected** through its public API (needs the `PLAYGROUP_API_KEY` secret; see the README).
- **Start game on Playgroup:** one click on a pod makes a private table in the league's playgroup, with the Playscore league and bracket if set, and gives the whole pod the link.
- **Results log themselves:** every 15 minutes, new finished Playgroup games are matched to the open pod with the same players and logged as confirmed, with the winner and game length. Games that can't be placed (a guest, an unlinked player, no matching pod) wait in Console → Playgroup to be logged or ignored.
- **Linked accounts:** players' Playgroup usernames are checked against the playgroup's members. Unlinked players see a banner with the join link, and the profile page shows whether they're linked.
- **Console → Playgroup:** connection status, playgroup and league choice, join link, *Check for new games now*, linked players and games to sort out.
- Database migration `0007_playgroup.sql` and a second cron trigger (every 15 minutes).

## 0.7.0, Legends (3 Dec 2026)
- **Verify pools in bulk:** Console → To do lists every pending pool with its automatic card check. Tick pools one by one, all at once, or with *Tick the pools that passed the card check*, then *Verify* or *Reject* them together with an optional note.
- **Set codes with any collector number** are read properly, including variant marks like `3 Gaea's Touch (drk) 77†`. Before, these lines weren't read as cards at all.
- **Suggestions use the printing:** when a card's name isn't found but its line has a set code and collector number, the app looks up that exact printing on Scryfall and offers its name first, e.g. "Lightning Bolt (LEA #161 on Scryfall)".

## 0.6.2, Revised (3 Dec 2026)
- **Spelling suggestions:** a card that isn't in any open set gets up to three "Did you mean" suggestions from the open sets' card lists (typos, swapped letters, missing apostrophes or accents, names cut short). One click fixes it, *Use the first suggestion for all* fixes every one, and each fix can be undone.
- The one-set upload's error message suggests the right spelling too, e.g. "Lightning Blot (did you mean Lightning Bolt?)".
- Misspelt cards under a set heading are listed with the other cards that weren't found, instead of as "not printed in the set given".

## 0.6.1, Revised (3 Dec 2026)
- Pool uploads only use sets that are open in the league. A set code for any other set (exports often tag the printing, like `(M11)`) is ignored, and the card is matched to the open sets that printed it. The preview says how many codes were ignored.
- Card lists are only ever fetched from Scryfall for open sets, which fixes "Couldn't get the Magic 2011 card list from Scryfall".
- If Scryfall is busy, fetching a set's list waits and retries instead of failing, and a newer edit of the list cancels an older check.

## 0.6.0, Revised (3 Dec 2026)
- **Whole-pool upload:** paste everything at once, or pick several files. Each card's set comes from its set code, a set named on a line above it, the file name, or the open set that printed it. Cards printed in more than one open set can be moved before submitting.
- **Checked on submission:** every card must have been printed in its set, using Scryfall's card list for that set (fetched once per set and kept). Basic lands are allowed in any set. Organisers see "Checked automatically when submitted" on each pool.
- **Fresh dates:** every release month and the placeholder seasons are cleared. Games, pools and events are kept.
- **Release planner** in Console → Releases: a start month plus a gap (2, 3, 4 or 6 months, or any other) fills in every release, and each one can still be changed by hand. *Clear all dates* empties them.
- **Start the league** in Console → Seasons starts Season 1 today. The front page says the season hasn't started until then.
- Database migration `0006_set_cards_and_dates.sql` (runs automatically on deploy).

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
