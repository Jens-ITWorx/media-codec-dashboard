CREATE TABLE quality_scan_runs (
  id TEXT PRIMARY KEY,
  generated_at TEXT NOT NULL,
  audit_version TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  item_count INTEGER NOT NULL CHECK (item_count >= 0)
);

CREATE TABLE quality_assessments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_run_id TEXT NOT NULL REFERENCES quality_scan_runs(id) ON DELETE CASCADE,
  report_item_id TEXT NOT NULL,
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  codec TEXT NOT NULL,
  resolution TEXT NOT NULL,
  hdr_type TEXT NOT NULL,
  source_tier TEXT NOT NULL,
  source_confidence TEXT NOT NULL CHECK (source_confidence IN ('high', 'medium', 'low')),
  action_priority INTEGER NOT NULL CHECK (action_priority BETWEEN 0 AND 100),
  heuristic_score INTEGER NOT NULL CHECK (heuristic_score BETWEEN 0 AND 100),
  deep_analyzed INTEGER NOT NULL CHECK (deep_analyzed IN (0, 1)),
  recommendation TEXT NOT NULL,
  reasons TEXT NOT NULL,
  probe_error TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (scan_run_id, report_item_id)
);

CREATE INDEX idx_quality_assessments_media_scan
  ON quality_assessments(media_id, scan_run_id);
CREATE INDEX idx_quality_assessments_priority
  ON quality_assessments(action_priority DESC, id DESC);
CREATE INDEX idx_quality_assessments_path
  ON quality_assessments(path COLLATE NOCASE);

CREATE TABLE transcode_runs (
  external_run_id TEXT PRIMARY KEY,
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  source_path TEXT NOT NULL,
  output_path TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'processing', 'completed', 'failed')),
  encoder TEXT,
  cq REAL,
  preset TEXT,
  source_size_bytes INTEGER CHECK (source_size_bytes IS NULL OR source_size_bytes >= 0),
  output_size_bytes INTEGER CHECK (output_size_bytes IS NULL OR output_size_bytes >= 0),
  started_at TEXT,
  completed_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_transcode_runs_media_updated
  ON transcode_runs(media_id, updated_at DESC);
CREATE INDEX idx_transcode_runs_state_updated
  ON transcode_runs(state, updated_at DESC);
CREATE INDEX idx_transcode_runs_source_path
  ON transcode_runs(source_path COLLATE NOCASE);

CREATE TABLE quality_comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_run_id TEXT NOT NULL REFERENCES transcode_runs(external_run_id) ON DELETE CASCADE,
  metric TEXT NOT NULL,
  model TEXT NOT NULL,
  model_version TEXT NOT NULL,
  mean_score REAL NOT NULL,
  percentile_1 REAL,
  percentile_5 REAL,
  threshold REAL NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (external_run_id, metric, model, model_version)
);

CREATE INDEX idx_quality_comparisons_run_passed
  ON quality_comparisons(external_run_id, passed);

CREATE TABLE stream_validations (
  external_run_id TEXT PRIMARY KEY REFERENCES transcode_runs(external_run_id) ON DELETE CASCADE,
  hdr_metadata_passed INTEGER NOT NULL CHECK (hdr_metadata_passed IN (0, 1)),
  audio_passed INTEGER NOT NULL CHECK (audio_passed IN (0, 1)),
  subtitles_passed INTEGER NOT NULL CHECK (subtitles_passed IN (0, 1)),
  container_passed INTEGER NOT NULL CHECK (container_passed IN (0, 1)),
  details TEXT NOT NULL,
  created_at TEXT NOT NULL
);
