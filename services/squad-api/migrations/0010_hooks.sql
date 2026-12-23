-- Public webhook addresses (ADR-0349). The computer mints the secret and only
-- its SHA-256 is kept here. An event is deleted when its computer collects it.
CREATE TABLE hooks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  day TEXT NOT NULL DEFAULT '',
  day_count INTEGER NOT NULL DEFAULT 0,
  collected_on TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX hooks_by_user ON hooks(user_id);
CREATE TABLE hook_events (
  id TEXT PRIMARY KEY,
  hook_id TEXT NOT NULL REFERENCES hooks(id) ON DELETE CASCADE,
  event_key TEXT,
  headers TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  received_at TEXT NOT NULL
);
CREATE UNIQUE INDEX hook_events_once ON hook_events(hook_id, event_key);
CREATE INDEX hook_events_waiting ON hook_events(hook_id, received_at);
