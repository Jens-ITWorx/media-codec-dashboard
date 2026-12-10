-- The Tdarr queue list reads the newest handoffs, ORDER BY submitted_at DESC,
-- id DESC with a LIMIT. Without an index SQLite scanned the whole table and
-- sorted it in a temporary B-tree on every request.
CREATE INDEX IF NOT EXISTS idx_tdarr_queue_items_submitted
  ON tdarr_queue_items (submitted_at DESC, id DESC);
