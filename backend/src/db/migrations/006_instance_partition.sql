ALTER TABLE media_items ADD COLUMN instance_id TEXT NOT NULL DEFAULT 'default';

CREATE INDEX IF NOT EXISTS idx_media_items_instance
  ON media_items (source, instance_id, external_media_id);
