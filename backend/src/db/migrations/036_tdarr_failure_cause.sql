-- Diagnostic cause for a failed dashboard handoff, read from Tdarr's own job
-- report. It never changes the handoff status; it only explains it.
ALTER TABLE tdarr_queue_items ADD COLUMN failure_reason_code TEXT;
ALTER TABLE tdarr_queue_items ADD COLUMN failure_summary TEXT;
ALTER TABLE tdarr_queue_items ADD COLUMN failure_detail TEXT;
ALTER TABLE tdarr_queue_items ADD COLUMN failure_action TEXT;
ALTER TABLE tdarr_queue_items ADD COLUMN failure_job_id TEXT;
ALTER TABLE tdarr_queue_items ADD COLUMN failure_checked_at TEXT;

CREATE INDEX idx_tdarr_queue_items_failure_pending
  ON tdarr_queue_items(failure_checked_at, submitted_at DESC)
  WHERE status = 'failed' AND terminal_outcome = 'failed';
