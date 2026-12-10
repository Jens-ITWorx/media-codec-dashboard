ALTER TABLE transcode_runs
  ADD COLUMN preservation_evidence_json TEXT
  CHECK (preservation_evidence_json IS NULL OR json_valid(preservation_evidence_json));

CREATE INDEX idx_transcode_runs_preservation_evidence
  ON transcode_runs(updated_at DESC)
  WHERE preservation_evidence_json IS NOT NULL;

PRAGMA optimize;
