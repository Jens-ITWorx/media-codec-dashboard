CREATE TABLE quality_workspace_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  updated_at TEXT NOT NULL
);

-- A Tdarr Flow can finish as an error before its final preservation webhook arrives.
-- Reconcile those historical dashboard rows without changing any media or Tdarr data.
UPDATE tdarr_queue_items
SET
  status = 'failed',
  terminal_outcome = 'retained',
  tdarr_status = COALESCE((
    SELECT run.error
    FROM transcode_runs AS run
    WHERE run.preservation_reason IS NOT NULL
      AND (
        run.external_run_id = tdarr_queue_items.external_run_id
        OR run.source_path = tdarr_queue_items.source_path COLLATE NOCASE
      )
      AND run.updated_at >= tdarr_queue_items.submitted_at
    ORDER BY run.updated_at DESC
    LIMIT 1
  ), 'Bewust behouden: een later kwaliteitsrapport bevestigde dat omzetting niet zinvol was.'),
  error = NULL,
  last_checked_at = COALESCE((
    SELECT run.updated_at
    FROM transcode_runs AS run
    WHERE run.preservation_reason IS NOT NULL
      AND (
        run.external_run_id = tdarr_queue_items.external_run_id
        OR run.source_path = tdarr_queue_items.source_path COLLATE NOCASE
      )
      AND run.updated_at >= tdarr_queue_items.submitted_at
    ORDER BY run.updated_at DESC
    LIMIT 1
  ), tdarr_queue_items.last_checked_at)
WHERE tdarr_queue_items.status = 'failed'
  AND COALESCE(tdarr_queue_items.terminal_outcome, 'failed') = 'failed'
  AND EXISTS (
    SELECT 1
    FROM transcode_runs AS run
    WHERE run.preservation_reason IS NOT NULL
      AND (
        run.external_run_id = tdarr_queue_items.external_run_id
        OR run.source_path = tdarr_queue_items.source_path COLLATE NOCASE
      )
      AND run.updated_at >= tdarr_queue_items.submitted_at
  );
