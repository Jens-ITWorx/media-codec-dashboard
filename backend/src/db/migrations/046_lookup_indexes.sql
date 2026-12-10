-- Tdarr preservation reconciliation looks up the newest handoff for a source
-- path. Without a path index SQLite scanned the whole queue table per lookup.
CREATE INDEX IF NOT EXISTS idx_tdarr_queue_items_source_path_submitted
  ON tdarr_queue_items (source_path COLLATE NOCASE, submitted_at DESC, id DESC);

-- The library revision reads MAX(updated_at); with this index that is a
-- single index step instead of a scan of every media item.
CREATE INDEX IF NOT EXISTS idx_media_items_updated_at
  ON media_items (updated_at);
