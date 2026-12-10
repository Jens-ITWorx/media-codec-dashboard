-- Exact local dispatch identity; a binding alone does not prove delivery/start.
CREATE TABLE quality_recovery_dispatches (
  plan_run_id TEXT PRIMARY KEY,
  queue_run_id TEXT NOT NULL UNIQUE
);
