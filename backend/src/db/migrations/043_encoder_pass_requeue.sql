-- A pass whose Tdarr job was cut off (for example by a frozen node) ends without
-- any result run of the Flow. An operator may offer such a pass once more;
-- requeued_at records that single requeue.
ALTER TABLE encoder_passes ADD COLUMN requeued_at TEXT;
