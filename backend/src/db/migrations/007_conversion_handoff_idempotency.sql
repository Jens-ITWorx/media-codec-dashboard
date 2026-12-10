DROP INDEX IF EXISTS idx_conversion_batches_updated_at;

ALTER TABLE conversion_batches RENAME TO conversion_batches_legacy;

CREATE TABLE conversion_batches (
  batch_id TEXT PRIMARY KEY,
  selection_hash TEXT NOT NULL UNIQUE,
  media_ids_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('previewed', 'submitting', 'submitted', 'failed', 'indeterminate')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  detail TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_attempt_at TEXT
);

INSERT INTO conversion_batches (
  batch_id,
  selection_hash,
  media_ids_json,
  status,
  created_at,
  updated_at,
  detail,
  idempotency_key,
  payload_json,
  attempt_count,
  last_attempt_at
)
SELECT
  batch_id,
  selection_hash,
  media_ids_json,
  status,
  created_at,
  updated_at,
  detail,
  'conversion-batch:' || batch_id,
  NULL,
  CASE WHEN status = 'submitted' THEN 1 ELSE 0 END,
  CASE WHEN status = 'submitted' THEN updated_at ELSE NULL END
FROM conversion_batches_legacy;

DROP TABLE conversion_batches_legacy;

CREATE INDEX idx_conversion_batches_updated_at
  ON conversion_batches (updated_at DESC);
