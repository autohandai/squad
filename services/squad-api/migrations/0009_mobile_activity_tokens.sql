-- A paired phone's Live Activity push tokens, per computer relay route
-- (ADR-0329). `activity-start` is the one token that can start an activity
-- on that phone (iOS 17.2 and later) and `activity:<key>` is the token of one
-- running activity, where the key is a hash standing for a member. Kept apart
-- from mobile_push_tokens so that table and its key stay as ADR-0324 made them.
CREATE TABLE IF NOT EXISTS mobile_activity_tokens (
  route_id TEXT NOT NULL REFERENCES mobile_relay_routes(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  token TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (route_id, device_id, purpose)
);
