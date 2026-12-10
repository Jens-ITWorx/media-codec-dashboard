-- One-time backfill: close historical notices that the rules from migration 048
-- and later would have closed when they happened. Nothing is deleted; rows keep
-- their history and get `resolved_at`. Acknowledged rows are left as they are.

-- "Tdarr reachable again" is information, not a warning.
UPDATE notification_events SET severity = 'info'
WHERE kind = 'tdarr-recovered' AND severity <> 'info';

-- An outage ends at the first recovery notice at or after it.
UPDATE notification_events
SET resolved_at = (SELECT MIN(r.created_at) FROM notification_events r
                   WHERE r.kind = 'tdarr-recovered' AND r.created_at >= notification_events.created_at)
WHERE kind = 'tdarr-unreachable' AND resolved_at IS NULL AND acknowledged_at IS NULL
  AND EXISTS (SELECT 1 FROM notification_events r
              WHERE r.kind = 'tdarr-recovered' AND r.created_at >= notification_events.created_at);

-- "Not ready after start" ends with the first successful sync that started after it.
UPDATE notification_events
SET resolved_at = (SELECT MIN(COALESCE(s.completed_at, s.started_at)) FROM sync_runs s
                   WHERE s.status = 'succeeded' AND s.started_at >= notification_events.created_at)
WHERE kind = 'startup-not-ready' AND resolved_at IS NULL AND acknowledged_at IS NULL
  AND EXISTS (SELECT 1 FROM sync_runs s
              WHERE s.status = 'succeeded' AND s.started_at >= notification_events.created_at);

-- Recovery failures and backlog counts: the newest open one of each kind replaces the older ones.
UPDATE notification_events
SET resolved_at = (SELECT MIN(n.created_at) FROM notification_events n
                   WHERE n.kind = notification_events.kind AND n.created_at > notification_events.created_at
                     AND n.acknowledged_at IS NULL)
WHERE kind IN ('recovery-failed', 'backlog-threshold') AND resolved_at IS NULL AND acknowledged_at IS NULL
  AND EXISTS (SELECT 1 FROM notification_events n
              WHERE n.kind = notification_events.kind AND n.created_at > notification_events.created_at
                AND n.acknowledged_at IS NULL);
