ALTER TABLE quality_assessments ADD COLUMN source_imported_at TEXT;

ALTER TABLE transcode_runs ADD COLUMN source_imported_at TEXT;
ALTER TABLE transcode_runs ADD COLUMN failure_code TEXT;
ALTER TABLE transcode_runs ADD COLUMN failure_stage TEXT;
ALTER TABLE transcode_runs ADD COLUMN failure_detail TEXT;
ALTER TABLE transcode_runs ADD COLUMN failure_retryable INTEGER
  CHECK (failure_retryable IS NULL OR failure_retryable IN (0, 1));

ALTER TABLE quality_comparisons ADD COLUMN evidence_scope TEXT
  CHECK (evidence_scope IS NULL OR evidence_scope IN ('sampled-aggregate', 'full-file'));
ALTER TABLE quality_comparisons ADD COLUMN sample_count INTEGER
  CHECK (sample_count IS NULL OR sample_count > 0);
ALTER TABLE quality_comparisons ADD COLUMN sample_duration_seconds REAL
  CHECK (sample_duration_seconds IS NULL OR sample_duration_seconds > 0);

UPDATE quality_assessments
SET source_confidence = CASE
  WHEN TRIM(COALESCE(probe_error, '')) <> '' OR LOWER(codec) = 'unknown' OR LOWER(resolution) = 'unknown' THEN 'low'
  WHEN deep_analyzed = 1 THEN 'high'
  ELSE 'medium'
END;

UPDATE quality_assessments
SET source_imported_at = (
  SELECT MAX(last_imported_at) FROM media_items
  WHERE media_items.path = quality_assessments.path COLLATE NOCASE
);

CREATE INDEX idx_quality_assessments_import_generation
  ON quality_assessments(path COLLATE NOCASE, source_imported_at);
CREATE INDEX idx_transcode_runs_failure
  ON transcode_runs(failure_code, updated_at DESC)
  WHERE failure_code IS NOT NULL;

PRAGMA optimize;
