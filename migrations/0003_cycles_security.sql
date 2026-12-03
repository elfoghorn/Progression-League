-- Pod cycles (weekly/fortnightly four-player pods) + security hardening
-- See specs/pod_cycles_design.md and docs/adr/005–008.

ALTER TABLE events ADD COLUMN kind TEXT NOT NULL DEFAULT 'event';   -- 'event' | 'cycle'
ALTER TABLE users  ADD COLUMN in_rotation INTEGER NOT NULL DEFAULT 1; -- 0 = never put in weekly pods

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES
  ('cycle_length_days', '7'),
  ('cycle_anchor', '2026-12-07'),   -- first cycle starts Monday 7 December 2026
  ('rounds_per_cycle', '1'),        -- pods each player gets per cycle
  ('pod_mode', 'fill'),             -- fill = pods of 3 for the remainder | byes = only pods of 4, extras sit out
  ('pairing', 'mix'),               -- mix = avoid repeat opponents | balanced = also spread win rates
  ('auto_generate', '1');

CREATE TABLE cycles (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  starts_on    TEXT NOT NULL UNIQUE,    -- the UNIQUE claim that makes generation idempotent
  ends_on      TEXT NOT NULL,
  event_id     INTEGER REFERENCES events(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  generated_by INTEGER REFERENCES users(id),  -- NULL = the scheduled job
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE cycle_byes (
  cycle_id  INTEGER NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
  round_no  INTEGER NOT NULL,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (cycle_id, round_no, user_id)
);

CREATE TABLE availability (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_on  TEXT NOT NULL,              -- cycle start date
  available  INTEGER NOT NULL,           -- 0 = sitting this cycle out
  PRIMARY KEY (user_id, starts_on)
);

CREATE TABLE login_attempts (
  key          TEXT PRIMARY KEY,         -- 'u:<username>' or 'ip:<address>' or 'reg:<address>'
  count        INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- NULL = scheduled job
  action      TEXT NOT NULL,
  detail      TEXT DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_created ON audit_log(created_at);

CREATE INDEX idx_game_players_user ON game_players(user_id);
CREATE INDEX idx_games_played_on ON games(played_on);
CREATE INDEX idx_pod_players_user ON pod_players(user_id);

-- Session tokens are now stored as SHA-256 hashes; existing raw tokens can't be used any more.
DELETE FROM sessions;
