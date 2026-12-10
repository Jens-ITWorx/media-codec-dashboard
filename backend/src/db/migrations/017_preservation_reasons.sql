ALTER TABLE transcode_runs
  ADD COLUMN preservation_reason TEXT
  CHECK (
    preservation_reason IS NULL OR preservation_reason IN (
      'quality-size-tradeoff',
      'dynamic-hdr-protected',
      'ambiguous-hdr-metadata',
      'legacy-unspecified'
    )
  );

ALTER TABLE transcode_runs
  ADD COLUMN preservation_detail TEXT;

ALTER TABLE quality_assessments
  ADD COLUMN source_size_bytes INTEGER
  CHECK (source_size_bytes IS NULL OR source_size_bytes >= 0);

UPDATE quality_assessments
SET source_size_bytes = (
  SELECT m.size_bytes
  FROM media_items m
  WHERE m.path = quality_assessments.path COLLATE NOCASE
  ORDER BY m.updated_at DESC
  LIMIT 1
)
WHERE source_size_bytes IS NULL;

UPDATE transcode_runs
SET
  preservation_reason = 'legacy-unspecified',
  preservation_detail = COALESCE(error, 'De exacte reden is niet beschikbaar voor dit historische resultaat.')
WHERE state = 'failed'
  AND error LIKE 'Bewust behouden:%';

CREATE INDEX idx_transcode_runs_preservation_updated
  ON transcode_runs(preservation_reason, updated_at DESC)
  WHERE preservation_reason IS NOT NULL;

CREATE INDEX idx_quality_assessments_source_generation
  ON quality_assessments(path COLLATE NOCASE, source_size_bytes);

PRAGMA optimize;
