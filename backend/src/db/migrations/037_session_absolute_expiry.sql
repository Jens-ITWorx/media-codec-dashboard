-- Sliding sessions: activity extends expires_at by the idle TTL, but never past
-- absolute_expires_at. Existing sessions keep their current expiry as hard cap.
ALTER TABLE auth_sessions ADD COLUMN absolute_expires_at INTEGER;
UPDATE auth_sessions SET absolute_expires_at = expires_at WHERE absolute_expires_at IS NULL;
