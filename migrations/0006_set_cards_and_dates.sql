-- Every set's card list from Scryfall, so pools can be checked on submission
-- and cards without a set code can be matched to the set that printed them.
CREATE TABLE set_cards (
  set_code  TEXT NOT NULL,
  name_key  TEXT NOT NULL,   -- normalised name (front face, lower case, no accents)
  name      TEXT NOT NULL,   -- Scryfall's name
  PRIMARY KEY (set_code, name_key)
);
CREATE INDEX set_cards_by_name ON set_cards (name_key);
ALTER TABLE sets ADD COLUMN cards_loaded INTEGER;              -- NULL = not fetched yet; 0 = Scryfall has no list
ALTER TABLE sets ADD COLUMN cards_page INTEGER NOT NULL DEFAULT 0;  -- last page fetched

-- A fresh start: release months are cleared for the organisers to set, and the
-- placeholder seasons go. Season 1 begins when an organiser starts the league.
UPDATE sets SET league_release = NULL;
DELETE FROM seasons;
