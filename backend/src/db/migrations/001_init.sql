CREATE TABLE IF NOT EXISTS media_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('radarr', 'sonarr')),
  media_type TEXT NOT NULL CHECK (media_type IN ('episode', 'movie')),
  title TEXT NOT NULL,
  secondary_title TEXT,
  codec_raw TEXT,
  codec_normalized TEXT NOT NULL CHECK (codec_normalized IN ('av1', 'h264', 'h265', 'unknown')),
  status TEXT NOT NULL CHECK (status IN ('av1', 'non-av1', 'unknown')),
  resolution TEXT,
  size_bytes INTEGER,
  path TEXT NOT NULL,
  quality_profile TEXT,
  external_media_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_imported_at TEXT,
  UNIQUE (source, media_type, external_media_id)
);

CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL CHECK (status IN ('error', 'idle', 'running')),
  last_full_sync_at TEXT,
  last_event_at TEXT,
  last_successful_update_at TEXT,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('radarr', 'sonarr')),
  event_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('failed', 'pending', 'processed'))
);

CREATE INDEX IF NOT EXISTS idx_media_items_status
  ON media_items (status);

CREATE INDEX IF NOT EXISTS idx_media_items_codec_normalized
  ON media_items (codec_normalized);

CREATE INDEX IF NOT EXISTS idx_webhook_events_status
  ON webhook_events (status);
