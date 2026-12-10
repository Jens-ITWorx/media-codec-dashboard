ALTER TABLE webhook_events ADD COLUMN media_title TEXT;
ALTER TABLE webhook_events ADD COLUMN media_path TEXT;

CREATE TABLE quality_recommendation_reviews (
  recommendation_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  proposed_change TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_quality_recommendation_reviews_decision
  ON quality_recommendation_reviews(decision, updated_at DESC);
