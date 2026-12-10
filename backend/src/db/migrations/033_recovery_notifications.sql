-- Durable observation prevents duplicate recovery notifications after restarts.
CREATE TABLE recovery_notification_state (
  request_id TEXT PRIMARY KEY,
  outcome TEXT NOT NULL,
  run_id TEXT,
  last_seen_at TEXT NOT NULL
);
