ALTER TABLE tdarr_queue_items
  ADD COLUMN source_size_bytes INTEGER
  CHECK (source_size_bytes IS NULL OR source_size_bytes >= 0);

ALTER TABLE tdarr_queue_items
  ADD COLUMN source_codec TEXT;

UPDATE tdarr_queue_items
SET source_size_bytes = (
  SELECT transcode_runs.source_size_bytes
  FROM transcode_runs
  WHERE transcode_runs.external_run_id = tdarr_queue_items.external_run_id
)
WHERE source_size_bytes IS NULL
  AND EXISTS (
    SELECT 1
    FROM transcode_runs
    WHERE transcode_runs.external_run_id = tdarr_queue_items.external_run_id
      AND transcode_runs.source_size_bytes IS NOT NULL
  );

UPDATE tdarr_queue_items
SET source_codec = (
  SELECT transcode_runs.source_codec
  FROM transcode_runs
  WHERE transcode_runs.external_run_id = tdarr_queue_items.external_run_id
)
WHERE source_codec IS NULL
  AND EXISTS (
    SELECT 1
    FROM transcode_runs
    WHERE transcode_runs.external_run_id = tdarr_queue_items.external_run_id
      AND transcode_runs.source_codec IS NOT NULL
  );
