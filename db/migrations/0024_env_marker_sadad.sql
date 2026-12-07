CREATE TABLE IF NOT EXISTS env_marker (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  environment TEXT NOT NULL
);
ALTER TABLE env_marker ADD COLUMN sadad_mode TEXT;
ALTER TABLE env_marker ADD COLUMN sadad_key_fp TEXT;
ALTER TABLE env_marker ADD COLUMN sadad_peer_fp TEXT;
