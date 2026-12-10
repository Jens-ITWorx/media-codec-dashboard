-- Move only the known conservative pilot tuple to the normal bounded production buffer.
-- Custom operator settings are left untouched.
UPDATE tdarr_automation_settings
SET batch_size = 4,
    max_active = 10,
    per_collection_limit = 2,
    updated_at = CURRENT_TIMESTAMP
WHERE id = 1
  AND batch_size = 1
  AND max_active = 1
  AND per_collection_limit = 1;
