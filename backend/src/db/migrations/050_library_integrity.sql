CREATE TABLE library_integrity_scans (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed')),
  total INTEGER NOT NULL DEFAULT 0,
  checked INTEGER NOT NULL DEFAULT 0,
  issues INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE UNIQUE INDEX idx_integrity_open_scan ON library_integrity_scans((1)) WHERE status <> 'completed';

CREATE TABLE library_integrity_files (
  id INTEGER PRIMARY KEY,
  scan_id INTEGER NOT NULL REFERENCES library_integrity_scans(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  expected_bytes INTEGER,
  status TEXT CHECK (status IN ('clean', 'suspect', 'changed', 'unreadable')),
  reason TEXT,
  actual_bytes INTEGER,
  bytes_read INTEGER,
  first_zero_offset INTEGER,
  longest_zero_run INTEGER,
  UNIQUE(scan_id, path)
);
CREATE INDEX idx_integrity_pending ON library_integrity_files(scan_id, id) WHERE status IS NULL;
CREATE INDEX idx_integrity_issues ON library_integrity_files(scan_id, id) WHERE status <> 'clean';
