-- Keep the scanner-observed file generation with its assessment.  The
-- dashboard must never substitute current library metadata here: doing that
-- would make a file replaced between scan and import look freshly assessed.
ALTER TABLE quality_assessments ADD COLUMN source_mtime_ns TEXT;
ALTER TABLE quality_assessments ADD COLUMN source_fingerprint TEXT;
ALTER TABLE quality_assessments ADD COLUMN decision_code TEXT;
ALTER TABLE quality_assessments ADD COLUMN source_disposition_code TEXT;

CREATE INDEX IF NOT EXISTS idx_quality_assessments_source_fingerprint
  ON quality_assessments (source_fingerprint);
