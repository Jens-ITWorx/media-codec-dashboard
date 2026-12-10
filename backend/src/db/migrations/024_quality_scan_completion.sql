-- A scan run only becomes the report readers see once every assessment has
-- landed. Without this marker an import had to be one transaction, which meant
-- blocking the event loop for seconds on a production-sized report.
ALTER TABLE quality_scan_runs ADD COLUMN completed_at TEXT;

UPDATE quality_scan_runs SET completed_at = imported_at WHERE completed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_quality_scan_runs_completed
  ON quality_scan_runs (completed_at, generated_at DESC, imported_at DESC);
