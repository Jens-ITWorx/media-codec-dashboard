CREATE TABLE IF NOT EXISTS conversion_batches (
  batch_id TEXT PRIMARY KEY,
  selection_hash TEXT NOT NULL UNIQUE,
  media_ids_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('previewed', 'submitted', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversion_batches_updated_at
  ON conversion_batches (updated_at DESC);
