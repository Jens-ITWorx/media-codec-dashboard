CREATE INDEX idx_quality_assessments_scan_path
  ON quality_assessments(scan_run_id, path COLLATE NOCASE);

CREATE INDEX idx_transcode_runs_source_recency
  ON transcode_runs(source_path COLLATE NOCASE, created_at DESC, updated_at DESC, external_run_id DESC);

CREATE INDEX idx_media_items_path_imported
  ON media_items(path COLLATE NOCASE, last_imported_at);

PRAGMA optimize;
