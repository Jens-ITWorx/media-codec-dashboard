ALTER TABLE tdarr_queue_items
  ADD COLUMN terminal_outcome TEXT
  CHECK (terminal_outcome IS NULL OR terminal_outcome IN ('retained', 'completed', 'failed'));

UPDATE tdarr_queue_items
SET terminal_outcome = CASE
  WHEN status = 'failed' AND tdarr_status LIKE 'Bewust behouden:%' THEN 'retained'
  WHEN status = 'failed' THEN 'failed'
  WHEN status = 'completed' THEN 'completed'
  ELSE NULL
END;

CREATE INDEX idx_tdarr_queue_terminal_outcome
  ON tdarr_queue_items(terminal_outcome, submitted_at DESC);

CREATE TABLE tdarr_automation_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  batch_size INTEGER NOT NULL CHECK (batch_size BETWEEN 1 AND 50),
  max_active INTEGER NOT NULL CHECK (max_active BETWEEN 1 AND 200),
  per_collection_limit INTEGER NOT NULL CHECK (per_collection_limit BETWEEN 1 AND 10),
  maintenance_start TEXT,
  maintenance_end TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE source_upgrade_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('sonarr', 'radarr')),
  instance_id TEXT NOT NULL,
  external_media_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested', 'searching', 'detected', 'failed', 'cancelled')),
  baseline_path TEXT NOT NULL,
  baseline_size_bytes INTEGER,
  baseline_imported_at TEXT,
  requested_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  detected_at TEXT,
  detail TEXT
);

CREATE INDEX idx_source_upgrade_requests_status
  ON source_upgrade_requests(status, requested_at DESC);

CREATE INDEX idx_source_upgrade_requests_media
  ON source_upgrade_requests(media_id, requested_at DESC);
