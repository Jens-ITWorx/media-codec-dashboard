CREATE TABLE source_instances (
  source TEXT NOT NULL CHECK (source IN ('radarr', 'sonarr')),
  instance_id TEXT NOT NULL CHECK (length(instance_id) > 0),
  label TEXT NOT NULL CHECK (length(label) > 0),
  configured INTEGER NOT NULL DEFAULT 0 CHECK (configured IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source, instance_id)
);

INSERT INTO source_instances (source, instance_id, label, configured)
VALUES
  ('radarr', 'default', 'Radarr', 0),
  ('sonarr', 'default', 'Sonarr', 0);

INSERT OR IGNORE INTO source_instances (source, instance_id, label, configured)
SELECT DISTINCT source, instance_id, instance_id, 0
FROM media_items;

CREATE TEMP TABLE migration_008_media_normalized AS
SELECT
  id,
  source,
  instance_id,
  media_type,
  title,
  secondary_title,
  codec_raw,
  codec_normalized,
  status,
  resolution,
  size_bytes,
  path,
  quality_profile,
  poster_url,
  backdrop_url,
  CASE
    WHEN external_media_id LIKE instance_id || ':%'
      AND length(external_media_id) > length(instance_id) + 1
    THEN substr(external_media_id, length(instance_id) + 2)
    ELSE external_media_id
  END AS normalized_external_media_id,
  updated_at,
  last_imported_at
FROM media_items;

CREATE TEMP TABLE migration_008_media_ranked AS
SELECT
  normalized.*,
  MIN(id) OVER (
    PARTITION BY source, instance_id, media_type, normalized_external_media_id
  ) AS canonical_id,
  ROW_NUMBER() OVER (
    PARTITION BY source, instance_id, media_type, normalized_external_media_id
    ORDER BY updated_at DESC, id DESC
  ) AS freshness_rank
FROM migration_008_media_normalized AS normalized;

CREATE TEMP TABLE migration_008_media_id_map AS
SELECT id AS old_id, canonical_id
FROM migration_008_media_ranked;

CREATE TEMP TABLE migration_008_max_media_id AS
SELECT COALESCE(MAX(id), 0) AS max_id
FROM media_items;

CREATE TEMP TABLE migration_008_decisions AS
SELECT media_id, disposition, note, updated_at
FROM (
  SELECT
    id_map.canonical_id AS media_id,
    decisions.disposition,
    decisions.note,
    decisions.updated_at,
    ROW_NUMBER() OVER (
      PARTITION BY id_map.canonical_id
      ORDER BY decisions.updated_at DESC, decisions.media_id DESC
    ) AS decision_rank
  FROM media_decisions AS decisions
  INNER JOIN migration_008_media_id_map AS id_map
    ON id_map.old_id = decisions.media_id
)
WHERE decision_rank = 1;

CREATE TEMP TABLE migration_008_batch_media_ids AS
SELECT
  batches.batch_id,
  CAST(entries.key AS INTEGER) AS position,
  COALESCE(id_map.canonical_id, CAST(entries.value AS INTEGER)) AS media_id
FROM conversion_batches AS batches
INNER JOIN json_each(batches.media_ids_json) AS entries
LEFT JOIN migration_008_media_id_map AS id_map
  ON id_map.old_id = CAST(entries.value AS INTEGER);

CREATE TEMP TABLE migration_008_batch_remaps AS
SELECT DISTINCT batches.batch_id
FROM conversion_batches AS batches
INNER JOIN json_each(batches.media_ids_json) AS entries
INNER JOIN migration_008_media_id_map AS id_map
  ON id_map.old_id = CAST(entries.value AS INTEGER)
WHERE id_map.old_id <> id_map.canonical_id;

CREATE TEMP TABLE migration_008_batch_payload_items AS
SELECT
  batches.batch_id,
  CAST(entries.key AS INTEGER) AS position,
  COALESCE(id_map.canonical_id, CAST(json_extract(entries.value, '$.id') AS INTEGER)) AS media_id,
  json_set(
    entries.value,
    '$.id',
    COALESCE(id_map.canonical_id, CAST(json_extract(entries.value, '$.id') AS INTEGER))
  ) AS item_json
FROM conversion_batches AS batches
INNER JOIN json_each(batches.payload_json, '$.items') AS entries
LEFT JOIN migration_008_media_id_map AS id_map
  ON id_map.old_id = CAST(json_extract(entries.value, '$.id') AS INTEGER)
WHERE batches.payload_json IS NOT NULL
  AND json_valid(batches.payload_json)
  AND json_type(batches.payload_json, '$.items') = 'array';

UPDATE conversion_batches AS batch
SET media_ids_json = (
  SELECT json_group_array(media_id)
  FROM (
    SELECT media_id, MIN(position) AS first_position
    FROM migration_008_batch_media_ids
    WHERE batch_id = batch.batch_id
    GROUP BY media_id
    ORDER BY first_position
  )
)
WHERE EXISTS (
  SELECT 1
  FROM migration_008_batch_remaps
  WHERE batch_id = batch.batch_id
)
  AND batch.status = 'previewed'
  AND batch.attempt_count = 0;

UPDATE conversion_batches AS batch
SET payload_json = json_set(
  payload_json,
  '$.items',
  json((
    SELECT json_group_array(json(item_json))
    FROM (
      SELECT item_json, media_id, MIN(position) AS first_position
      FROM migration_008_batch_payload_items
      WHERE batch_id = batch.batch_id
      GROUP BY media_id
      ORDER BY first_position
    )
  ))
)
WHERE EXISTS (
  SELECT 1
  FROM migration_008_batch_remaps
  WHERE batch_id = batch.batch_id
)
  AND batch.status = 'previewed'
  AND batch.attempt_count = 0;

UPDATE conversion_batches AS batch
SET
  status = 'indeterminate',
  detail = 'Stable identity migration remapped a selected local media ID after this batch was created; the canonical payload was preserved byte-for-byte and automatic retry is blocked.',
  updated_at = CURRENT_TIMESTAMP
WHERE EXISTS (
  SELECT 1
  FROM migration_008_batch_remaps
  WHERE batch_id = batch.batch_id
)
  AND batch.status IN ('previewed', 'failed', 'submitting')
  AND NOT (batch.status = 'previewed' AND batch.attempt_count = 0);

INSERT INTO integration_audit (
  integration,
  action,
  item_count,
  status,
  created_at,
  detail
)
SELECT
  'conversion-webhook',
  'identity-migration-retry-blocked',
  COUNT(*),
  'failed',
  CURRENT_TIMESTAMP,
  'Attempted conversion batches kept their canonical payload bytes and were marked indeterminate when local media IDs changed.'
FROM migration_008_batch_remaps AS remaps
INNER JOIN conversion_batches AS batches
  ON batches.batch_id = remaps.batch_id
WHERE batches.status = 'indeterminate'
  AND batches.detail LIKE 'Stable identity migration remapped%'
HAVING COUNT(*) > 0;

INSERT INTO integration_audit (
  integration,
  action,
  item_count,
  status,
  created_at,
  detail
)
SELECT
  'database',
  'stable-source-identity-migration',
  COUNT(*) - COUNT(DISTINCT canonical_id),
  'submitted',
  CURRENT_TIMESTAMP,
  'Merged legacy media rows that resolved to the same source instance identity.'
FROM migration_008_media_ranked
HAVING COUNT(*) > COUNT(DISTINCT canonical_id);

DROP TABLE media_decisions;

CREATE TABLE media_items_stable_identity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('radarr', 'sonarr')),
  instance_id TEXT NOT NULL DEFAULT 'default',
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
  poster_url TEXT,
  backdrop_url TEXT,
  external_media_id TEXT NOT NULL,
  series_external_id TEXT,
  updated_at TEXT NOT NULL,
  last_imported_at TEXT,
  UNIQUE (source, instance_id, media_type, external_media_id),
  CHECK (
    series_external_id IS NULL
    OR (source = 'sonarr' AND media_type = 'episode')
  ),
  FOREIGN KEY (source, instance_id)
    REFERENCES source_instances(source, instance_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT
);

INSERT INTO media_items_stable_identity (
  id,
  source,
  instance_id,
  media_type,
  title,
  secondary_title,
  codec_raw,
  codec_normalized,
  status,
  resolution,
  size_bytes,
  path,
  quality_profile,
  poster_url,
  backdrop_url,
  external_media_id,
  series_external_id,
  updated_at,
  last_imported_at
)
SELECT
  canonical_id,
  source,
  instance_id,
  media_type,
  title,
  secondary_title,
  codec_raw,
  codec_normalized,
  status,
  resolution,
  size_bytes,
  path,
  quality_profile,
  poster_url,
  backdrop_url,
  normalized_external_media_id,
  NULL,
  updated_at,
  last_imported_at
FROM migration_008_media_ranked
WHERE freshness_rank = 1;

DROP TABLE media_items;
ALTER TABLE media_items_stable_identity RENAME TO media_items;

CREATE TABLE media_decisions (
  media_id INTEGER PRIMARY KEY,
  disposition TEXT NOT NULL CHECK (disposition IN ('planned', 'deferred', 'ignored')),
  note TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (media_id) REFERENCES media_items(id) ON DELETE CASCADE
);

INSERT INTO media_decisions (media_id, disposition, note, updated_at)
SELECT media_id, disposition, note, updated_at
FROM migration_008_decisions;

CREATE INDEX idx_media_items_status
  ON media_items (status);

CREATE INDEX idx_media_items_codec_normalized
  ON media_items (codec_normalized);

CREATE INDEX idx_media_items_library_filters
  ON media_items (media_type, status, codec_normalized, source, title COLLATE NOCASE, id);

CREATE INDEX idx_media_items_priority_size
  ON media_items (status, codec_normalized, size_bytes DESC, id);

CREATE INDEX idx_media_items_instance
  ON media_items (source, instance_id, external_media_id);

CREATE INDEX idx_media_items_series_identity
  ON media_items (instance_id, series_external_id, id)
  WHERE source = 'sonarr';

CREATE INDEX idx_media_decisions_disposition
  ON media_decisions (disposition);

UPDATE sqlite_sequence
SET seq = (
  SELECT max_id
  FROM migration_008_max_media_id
)
WHERE name = 'media_items';

CREATE TEMP TABLE migration_008_fk_guard (
  valid INTEGER NOT NULL CHECK (valid = 1)
);

INSERT INTO migration_008_fk_guard (valid)
SELECT CASE
  WHEN EXISTS (SELECT 1 FROM pragma_foreign_key_check)
  THEN 0
  ELSE 1
END;

DROP TABLE migration_008_fk_guard;
DROP TABLE migration_008_batch_payload_items;
DROP TABLE migration_008_batch_remaps;
DROP TABLE migration_008_batch_media_ids;
DROP TABLE migration_008_decisions;
DROP TABLE migration_008_media_id_map;
DROP TABLE migration_008_media_ranked;
DROP TABLE migration_008_media_normalized;
DROP TABLE migration_008_max_media_id;
