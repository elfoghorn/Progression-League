-- Organiser console: event champions
ALTER TABLE events ADD COLUMN winner_id INTEGER REFERENCES users(id);
ALTER TABLE events ADD COLUMN winner_note TEXT DEFAULT '';
