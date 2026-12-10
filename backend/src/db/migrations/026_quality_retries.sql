CREATE TABLE quality_retry_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 2 AND 6)
);
INSERT INTO quality_retry_settings VALUES (1, 1, 6);

CREATE TABLE quality_retry_attempts (
  external_run_id TEXT PRIMARY KEY,
  source_path TEXT NOT NULL COLLATE NOCASE,
  source_fingerprint TEXT NOT NULL,
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  source_size_bytes INTEGER NOT NULL,
  source_imported_at TEXT,
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 6),
  metric TEXT,
  cq REAL,
  score REAL,
  output_percent REAL,
  next_cq REAL,
  status TEXT NOT NULL CHECK (status IN ('pending','dispatching','submitted','indeterminate','finished','review','retained','superseded')),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_path, source_fingerprint, attempt)
);
CREATE INDEX quality_retry_pending ON quality_retry_attempts(status, created_at);
