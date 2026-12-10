UPDATE quality_comparisons
SET evidence_scope = 'sampled-aggregate',
    sample_count = 5,
    sample_duration_seconds = 8
WHERE evidence_scope IS NULL
  AND (
    (metric = 'vmaf' AND model = 'vmaf_v0.6.1')
    OR (metric = 'xpsnr' AND model = 'ab-av1-xpsnr')
  );

UPDATE transcode_runs
SET failure_code = 'legacy-tdarr-failure',
    failure_stage = 'Historische Tdarr-flow',
    failure_detail = COALESCE(NULLIF(TRIM(error), ''), 'Historische fout zonder bewaarde plug-indetails'),
    failure_retryable = NULL
WHERE state = 'failed'
  AND preservation_reason IS NULL
  AND COALESCE(error, '') NOT LIKE 'Bewust behouden:%'
  AND failure_code IS NULL;

PRAGMA optimize;
