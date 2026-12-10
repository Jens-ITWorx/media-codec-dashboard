CREATE TABLE source_autopilot_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  minimum_priority INTEGER NOT NULL CHECK (minimum_priority BETWEEN 60 AND 100),
  max_searches_per_run INTEGER NOT NULL CHECK (max_searches_per_run BETWEEN 1 AND 10),
  max_searches_per_day INTEGER NOT NULL CHECK (max_searches_per_day BETWEEN 1 AND 50),
  cooldown_days INTEGER NOT NULL CHECK (cooldown_days BETWEEN 1 AND 90),
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_source_upgrade_requests_requested
  ON source_upgrade_requests(requested_at DESC, media_id);
