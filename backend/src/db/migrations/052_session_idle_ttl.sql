-- A remembered device slides by a longer idle TTL than a normal sign-in. NULL
-- keeps the configured default idle TTL, so existing sessions are unchanged.
ALTER TABLE auth_sessions ADD COLUMN idle_ttl_ms INTEGER;
