-- Each stored failure cause records the classifier version that produced it, so
-- a sharper classifier re-checks older causes by itself. Existing causes have no
-- version and are therefore re-checked once. Diagnostic columns only.
ALTER TABLE tdarr_queue_items ADD COLUMN failure_classifier_version INTEGER;
