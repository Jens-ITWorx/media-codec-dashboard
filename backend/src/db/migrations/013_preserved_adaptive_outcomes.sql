UPDATE transcode_runs
SET error = 'Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.'
WHERE state = 'failed'
  AND error LIKE 'Not required; output codec%not AV1';

UPDATE tdarr_queue_items
SET tdarr_status = 'Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.'
WHERE status = 'failed'
  AND tdarr_status LIKE 'Not required; output codec%not AV1';
