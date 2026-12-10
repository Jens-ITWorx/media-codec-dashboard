CREATE INDEX IF NOT EXISTS idx_media_items_library_filters
  ON media_items (media_type, status, codec_normalized, source, title COLLATE NOCASE, id);

CREATE INDEX IF NOT EXISTS idx_media_items_priority_size
  ON media_items (status, codec_normalized, size_bytes DESC, id);

CREATE INDEX IF NOT EXISTS idx_webhook_events_received
  ON webhook_events (received_at DESC, id DESC);
