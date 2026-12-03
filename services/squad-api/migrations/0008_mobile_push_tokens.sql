-- A paired phone's Apple push token, per computer relay route (ADR-0324).
-- The computer registers it after the phone sends it over their encrypted
-- channel, and a token Apple reports gone (410) is deleted. The token alone
-- cannot send anything: pushing needs this service's APNs key.
CREATE TABLE IF NOT EXISTS mobile_push_tokens (
  route_id TEXT NOT NULL REFERENCES mobile_relay_routes(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  token TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  updated_at TEXT NOT NULL,
  last_sent_at TEXT,
  PRIMARY KEY (route_id, device_id)
);
CREATE INDEX IF NOT EXISTS mobile_push_tokens_token ON mobile_push_tokens(token);
