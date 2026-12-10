CREATE INDEX idx_media_items_path_nocase_updated
  ON media_items(path COLLATE NOCASE, updated_at DESC);

PRAGMA optimize;
