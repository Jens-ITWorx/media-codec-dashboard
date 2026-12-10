-- Keep the scanner's exact-generation playback verdict with its assessment.
-- Legacy assessments receive the conservative not-assessed value.
ALTER TABLE quality_assessments ADD COLUMN playback_status TEXT NOT NULL DEFAULT 'not-assessed'
  CHECK (playback_status IN ('hdr10-base', 'dolby-vision-only', 'review', 'not-assessed', 'not-dolby-vision'));
