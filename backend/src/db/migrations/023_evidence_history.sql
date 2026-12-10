ALTER TABLE transcode_runs ADD COLUMN source_codec TEXT;
ALTER TABLE transcode_runs ADD COLUMN output_codec TEXT;
ALTER TABLE transcode_runs ADD COLUMN pipeline_version TEXT;
ALTER TABLE transcode_runs ADD COLUMN policy_version TEXT;
ALTER TABLE transcode_runs ADD COLUMN output_generation_key TEXT;
ALTER TABLE transcode_runs ADD COLUMN terminal_outcome TEXT
  CHECK (terminal_outcome IS NULL OR terminal_outcome IN ('active', 'completed', 'retained', 'failed'));

UPDATE transcode_runs
SET terminal_outcome = CASE
  WHEN state IN ('queued', 'processing') THEN 'active'
  WHEN state = 'completed' THEN 'completed'
  WHEN state = 'failed' AND (preservation_reason IS NOT NULL OR error LIKE 'Bewust behouden:%') THEN 'retained'
  ELSE 'failed'
END
WHERE terminal_outcome IS NULL;

-- Completed runs describe the current output generation. Historical queue and
-- preservation rows still describe the source generation.
CREATE INDEX idx_transcode_runs_output_generation
  ON transcode_runs(source_path COLLATE NOCASE, output_size_bytes, completed_at DESC)
  WHERE state = 'completed';
CREATE INDEX idx_transcode_runs_terminal_history
  ON transcode_runs(terminal_outcome, updated_at DESC);
CREATE INDEX idx_quality_comparisons_metric_created
  ON quality_comparisons(metric, created_at DESC, mean_score);

CREATE TABLE statistics_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  updated_at TEXT NOT NULL
);

PRAGMA optimize;
