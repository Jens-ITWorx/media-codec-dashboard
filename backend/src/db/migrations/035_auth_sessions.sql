-- Browser sessions survive a container restart. Only a SHA-256 hash of the
-- opaque cookie value is stored, bound to the access-token fingerprint it was
-- issued under; the CSRF token is derived from the cookie and never stored.
CREATE TABLE auth_sessions (
  id_hash TEXT PRIMARY KEY,
  token_fingerprint TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_auth_sessions_expires_at ON auth_sessions(expires_at);
