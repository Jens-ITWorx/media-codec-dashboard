-- The overview reads the first 24 conversion priorities and the 8 most recent
-- imports. Both orders were computed by scanning and sorting all media rows
-- (about 60 ms each on 45k rows, 380 ms cold). These indexes match the exact
-- ORDER BY expressions, so SQLite reads only the first rows. The priority
-- expression must stay identical to getPriorityScoreSql(); a test enforces it.
CREATE INDEX IF NOT EXISTS idx_media_items_priority_order
  ON media_items ((
    CASE WHEN status = 'av1' THEN 0 ELSE (
      CASE status
        WHEN 'unknown' THEN 55
        WHEN 'non-av1' THEN 35
        ELSE 0
      END +
      CASE codec_normalized
        WHEN 'h264' THEN 30
        WHEN 'h265' THEN 18
        WHEN 'unknown' THEN 15
        ELSE 0
      END +
      CASE
        WHEN size_bytes >= 21474836480 THEN 25
        WHEN size_bytes >= 8589934592 THEN 18
        WHEN size_bytes >= 4294967296 THEN 10
        ELSE 0
      END +
      CASE
        WHEN LOWER(COALESCE(resolution, '')) LIKE '%2160%'
          OR LOWER(COALESCE(resolution, '')) LIKE '%4k%'
          OR LOWER(COALESCE(resolution, '')) LIKE '%3840%' THEN 15
        WHEN LOWER(COALESCE(resolution, '')) LIKE '%1080%' THEN 5
        ELSE 0
      END +
      CASE
        WHEN media_type = 'movie' THEN 5
        ELSE 0
      END
    )
    END
  ) DESC, title COLLATE NOCASE, COALESCE(secondary_title, '') COLLATE NOCASE, id)
  WHERE status <> 'av1';

CREATE INDEX IF NOT EXISTS idx_media_items_recent_import
  ON media_items (COALESCE(last_imported_at, updated_at) DESC, title COLLATE NOCASE, id);
