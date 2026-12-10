-- The first classifier treated any report that mentioned ffmpeg as an encoder
-- failure. Re-check those (and unknown) causes once with the sharper classifier.
-- Diagnostic columns only; no handoff status changes.
UPDATE tdarr_queue_items
SET failure_reason_code = NULL, failure_summary = NULL, failure_detail = NULL,
    failure_action = NULL, failure_job_id = NULL, failure_checked_at = NULL
WHERE failure_reason_code IN ('encoder', 'unknown');
