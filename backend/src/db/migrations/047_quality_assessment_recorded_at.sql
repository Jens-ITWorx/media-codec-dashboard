-- A report that differs from the latest scan in only a few rows is written
-- into that scan instead of as a full copy. Such a row appeared at a later
-- report time than the scan's first one; recorded_at keeps that time for the
-- media timeline. NULL for rows written with their scan.
ALTER TABLE quality_assessments ADD COLUMN recorded_at TEXT;
