CREATE TABLE quality_recovery_requests (
  external_run_id TEXT PRIMARY KEY,
  failed_run_id TEXT NOT NULL REFERENCES transcode_runs(external_run_id),
  source_path TEXT NOT NULL COLLATE NOCASE,
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  source_size_bytes INTEGER NOT NULL,
  source_imported_at TEXT,
  parent_run_id TEXT REFERENCES quality_retry_attempts(external_run_id),
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 6),
  source_fingerprint TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','dispatching','submitted','indeterminate','finished','superseded')),
  result_run_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(media_id, failed_run_id)
);
CREATE UNIQUE INDEX quality_recovery_active_path ON quality_recovery_requests(source_path)
  WHERE status IN ('pending','dispatching','submitted','indeterminate');
