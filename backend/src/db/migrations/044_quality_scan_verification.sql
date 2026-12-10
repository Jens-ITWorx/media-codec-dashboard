-- The reporter rewrites an unchanged quality report every few minutes. Writing
-- a full new generation for it took 40-80 s and kept eight identical copies.
-- content_key identifies the report content without its file time. When an
-- identical report arrives, the latest scan is confirmed instead of copied: its
-- generated_at, imported_at and completed_at take the times such a copy would
-- have had, so every reader orders and dates it exactly like that copy.
-- first_generated_at keeps the report time the scan was written with, and
-- verified_count lets retention count the copies that were not written.
ALTER TABLE quality_scan_runs ADD COLUMN content_key TEXT;
ALTER TABLE quality_scan_runs ADD COLUMN first_generated_at TEXT;
ALTER TABLE quality_scan_runs ADD COLUMN verified_count INTEGER NOT NULL DEFAULT 0 CHECK (verified_count >= 0);
