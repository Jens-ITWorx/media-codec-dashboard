CREATE TABLE tdarr_queue_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL REFERENCES conversion_batches(batch_id) ON DELETE CASCADE,
  media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  external_run_id TEXT NOT NULL UNIQUE,
  source_path TEXT NOT NULL,
  tdarr_path TEXT NOT NULL,
  tdarr_library_id TEXT NOT NULL,
  tdarr_library_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted', 'scanning', 'queued', 'processing', 'completed', 'failed', 'unknown')),
  tdarr_status TEXT,
  submitted_at TEXT NOT NULL,
  last_checked_at TEXT,
  error TEXT,
  UNIQUE (batch_id, media_id)
);

CREATE INDEX idx_tdarr_queue_items_active
  ON tdarr_queue_items(status, submitted_at DESC);

CREATE INDEX idx_tdarr_queue_items_media
  ON tdarr_queue_items(media_id, submitted_at DESC);
