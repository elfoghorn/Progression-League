-- Playgroup.gg integration: linked accounts, one-click lobbies, results imported automatically.
ALTER TABLE users ADD COLUMN playgroup_user_id INTEGER;      -- set when playgroup_name is found in the league's playgroup
CREATE UNIQUE INDEX users_playgroup_user ON users (playgroup_user_id) WHERE playgroup_user_id IS NOT NULL;
ALTER TABLE games ADD COLUMN playgroup_game_id INTEGER;
CREATE UNIQUE INDEX games_playgroup_game ON games (playgroup_game_id) WHERE playgroup_game_id IS NOT NULL;

-- Every finished Playgroup game the sync has seen, and what happened to it
CREATE TABLE playgroup_games (
  id            INTEGER PRIMARY KEY,           -- Playgroup's game id
  started_at    TEXT,
  ended_at      TEXT,
  players_json  TEXT NOT NULL,                 -- [{pg_user_id, user_name, deck_name, winner, user_id}]
  status        TEXT NOT NULL CHECK (status IN ('logged','unmatched','ignored')),
  game_id       INTEGER REFERENCES games(id) ON DELETE SET NULL,
  note          TEXT,
  seen_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX playgroup_games_status ON playgroup_games (status);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('playgroup_id', ''), ('playgroup_league_id', ''), ('playgroup_invite_url', ''), ('playgroup_bracket', ''),
  ('playgroup_page', '1'), ('playgroup_last_sync', ''), ('playgroup_last_error', '');
