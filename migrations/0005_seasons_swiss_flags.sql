-- Seasons (one per release), Swiss tournaments with byes, and deck legality flags

CREATE TABLE seasons (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  league_block TEXT,                    -- the release that started it
  starts_on    TEXT NOT NULL,
  ends_on      TEXT,                    -- NULL = the current season
  champion_id  INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO seasons (name, league_block, starts_on, ends_on) VALUES
  ('Season 1: Starter', 'Starter', '2026-06-01', '2026-09-30'),
  ('Season 2: Release 1', 'Release 1', '2026-10-01', NULL);

-- Players who sat out a round of an event (cycles keep theirs in cycle_byes)
CREATE TABLE event_byes (
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (round_id, user_id)
);

ALTER TABLE events ADD COLUMN swiss INTEGER NOT NULL DEFAULT 0;      -- 1 = Swiss tournament
ALTER TABLE events ADD COLUMN rounds_planned INTEGER;                -- Swiss rounds before any top cut
ALTER TABLE events ADD COLUMN top_cut INTEGER NOT NULL DEFAULT 0;    -- 1 = top 4 play a final pod

-- Cached legality check per deck version; check_key says which pool/ban state it was computed against
ALTER TABLE deck_versions ADD COLUMN check_json TEXT;
ALTER TABLE deck_versions ADD COLUMN check_key TEXT;
ALTER TABLE users ADD COLUMN pool_epoch INTEGER NOT NULL DEFAULT 0;  -- bumped when the player's verified pool changes

INSERT INTO settings (key, value) VALUES
  ('points_win', '3'), ('points_draw', '1'), ('points_bye', '1'),
  ('legality_epoch', '1');                                          -- bumped when bans change
