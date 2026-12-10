-- The runner rebuilds with foreign keys suspended only for this transaction,
-- restores all existing indexes/triggers, and checks links before committing.
CREATE TEMP TABLE migration_030_sequence AS
SELECT seq FROM sqlite_sequence WHERE name = 'media_items';

CREATE TABLE media_items_codec_030 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('radarr', 'sonarr')),
  instance_id TEXT NOT NULL DEFAULT 'default',
  media_type TEXT NOT NULL CHECK (media_type IN ('episode', 'movie')),
  title TEXT NOT NULL,
  secondary_title TEXT,
  codec_raw TEXT,
  codec_normalized TEXT NOT NULL CHECK (codec_normalized IN ('av1', 'h264', 'h265', 'other', 'unknown')),
  status TEXT NOT NULL CHECK (status IN ('av1', 'non-av1', 'unknown')),
  resolution TEXT,
  size_bytes INTEGER,
  path TEXT NOT NULL,
  quality_profile TEXT,
  poster_url TEXT,
  backdrop_url TEXT,
  external_media_id TEXT NOT NULL,
  series_external_id TEXT,
  updated_at TEXT NOT NULL,
  last_imported_at TEXT,
  UNIQUE (source, instance_id, media_type, external_media_id),
  CHECK (series_external_id IS NULL OR (source = 'sonarr' AND media_type = 'episode')),
  FOREIGN KEY (source, instance_id) REFERENCES source_instances(source, instance_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

INSERT INTO media_items_codec_030 SELECT * FROM media_items;
DROP TABLE media_items;
ALTER TABLE media_items_codec_030 RENAME TO media_items;

UPDATE sqlite_sequence
SET seq = max(seq, COALESCE((SELECT seq FROM migration_030_sequence), 0))
WHERE name = 'media_items';
DROP TABLE migration_030_sequence;
