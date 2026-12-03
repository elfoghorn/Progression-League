-- Progression League schema (Cloudflare D1 / SQLite)
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  pass_hash     TEXT NOT NULL,
  pass_salt     TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player','admin')),
  bio           TEXT DEFAULT '',
  avatar_card   TEXT DEFAULT '',          -- card name whose art is used as the profile picture
  playgroup_name TEXT DEFAULT '',         -- username on playgroup.gg
  discord_name  TEXT DEFAULT '',
  cube_url      TEXT DEFAULT '',          -- link to their Cube Cobra pool
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE sets (
  code          TEXT PRIMARY KEY,         -- Scryfall set code e.g. LEA
  name          TEXT NOT NULL,
  release_date  TEXT,
  boosters      INTEGER,                  -- boosters each player opens (half box)
  set_type      TEXT,
  notes         TEXT,
  league_block  TEXT,                     -- e.g. 'Starter', 'Release 1'
  league_release TEXT,                    -- when the league opens it, e.g. '2026-10'
  released      INTEGER NOT NULL DEFAULT 0,  -- 1 = players may submit pools for it
  sort_order    INTEGER NOT NULL
);

CREATE TABLE pool_submissions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  set_code     TEXT NOT NULL REFERENCES sets(code),
  raw_text     TEXT NOT NULL,
  card_count   INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  admin_note   TEXT DEFAULT '',
  check_json   TEXT,                      -- result of the Scryfall set check run by an admin
  reviewed_by  INTEGER REFERENCES users(id),
  reviewed_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pool_user ON pool_submissions(user_id, set_code);

CREATE TABLE decks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'current' CHECK (status IN ('current','retired')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_decks_user ON decks(user_id);

CREATE TABLE deck_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  deck_id     INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  version_no  INTEGER NOT NULL,
  commander   TEXT NOT NULL,
  partner     TEXT DEFAULT '',
  raw_text    TEXT NOT NULL,
  card_count  INTEGER NOT NULL,
  notes       TEXT DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (deck_id, version_no)
);

CREATE TABLE events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  format      TEXT NOT NULL DEFAULT 'pods' CHECK (format IN ('pods','knockout')),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','running','finished')),
  starts_at   TEXT,
  notes       TEXT DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE event_entrants (
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deck_id   INTEGER REFERENCES decks(id),
  dropped   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE rounds (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  round_no  INTEGER NOT NULL,
  seeding   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, round_no)
);

CREATE TABLE pods (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id    INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  pod_no      INTEGER NOT NULL,
  table_link  TEXT DEFAULT '',            -- playgroup.gg lobby link
  game_id     INTEGER REFERENCES games(id) ON DELETE SET NULL
);

CREATE TABLE pod_players (
  pod_id   INTEGER NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seat     INTEGER NOT NULL,
  PRIMARY KEY (pod_id, user_id)
);

CREATE TABLE games (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  played_on     TEXT NOT NULL,
  duration_min  INTEGER,
  winner_id     INTEGER REFERENCES users(id),   -- NULL = draw
  notes         TEXT DEFAULT '',
  table_link    TEXT DEFAULT '',
  platform      TEXT DEFAULT 'Playgroup Live',
  pod_id        INTEGER REFERENCES pods(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','disputed')),
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE game_players (
  game_id          INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  deck_id          INTEGER REFERENCES decks(id) ON DELETE SET NULL,
  deck_version_id  INTEGER REFERENCES deck_versions(id) ON DELETE SET NULL,
  confirmed        INTEGER NOT NULL DEFAULT 0,  -- 1 = this player agrees with the result, -1 = disputes
  PRIMARY KEY (game_id, user_id)
);

CREATE TABLE bans (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  card_name   TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('ban','unban','pick')),
  category    TEXT DEFAULT 'progressive',     -- starting | progressive | winrate-unban | lowest-pick
  reason      TEXT DEFAULT '',
  chosen_by   INTEGER REFERENCES users(id),
  for_user    INTEGER REFERENCES users(id),   -- for 'pick': whose pool gets the card
  month       TEXT,                           -- e.g. '2026-11'
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_bans_card ON bans(card_name);
