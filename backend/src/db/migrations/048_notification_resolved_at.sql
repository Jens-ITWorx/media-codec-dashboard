-- A sync notification is resolved (not deleted, not acknowledged) once a later
-- full sync succeeded: the failure or warning it reported no longer holds.
-- NULL for every other notification and for sync notifications still open.
ALTER TABLE notification_events ADD COLUMN resolved_at TEXT;
