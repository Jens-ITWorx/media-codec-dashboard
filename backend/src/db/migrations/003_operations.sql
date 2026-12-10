CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL CHECK (trigger IN ('startup', 'scheduled', 'manual', 'webhook')),
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'degraded', 'failed')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  imported_count INTEGER,
  warning_count INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS library_snapshots (
  snapshot_date TEXT PRIMARY KEY,
  captured_at TEXT NOT NULL,
  total INTEGER NOT NULL,
  av1 INTEGER NOT NULL,
  non_av1 INTEGER NOT NULL,
  unknown_count INTEGER NOT NULL,
  total_size_bytes INTEGER NOT NULL,
  backlog_size_bytes INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_decisions (
  media_id INTEGER PRIMARY KEY,
  disposition TEXT NOT NULL CHECK (disposition IN ('planned', 'deferred', 'ignored')),
  note TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (media_id) REFERENCES media_items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notification_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  acknowledged_at TEXT
);

CREATE TABLE IF NOT EXISTS integration_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  integration TEXT NOT NULL,
  action TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('previewed', 'submitted', 'failed')),
  created_at TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS notification_rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  backlog_count_threshold INTEGER,
  sync_failure_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sync_failure_enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_started_at ON sync_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_decisions_disposition ON media_decisions (disposition);
CREATE INDEX IF NOT EXISTS idx_notification_events_created_at ON notification_events (created_at DESC);
