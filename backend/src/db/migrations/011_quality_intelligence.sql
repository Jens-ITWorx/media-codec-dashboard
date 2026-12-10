CREATE TABLE quality_intelligence_reports (
  item_key TEXT PRIMARY KEY,
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  path TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  verdict TEXT NOT NULL,
  worth_transcoding INTEGER NOT NULL CHECK (worth_transcoding IN (0, 1)),
  confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  summary TEXT NOT NULL,
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  risks_json TEXT NOT NULL,
  expected_savings_low INTEGER NOT NULL CHECK (expected_savings_low BETWEEN 0 AND 100),
  expected_savings_high INTEGER NOT NULL CHECK (expected_savings_high BETWEEN 0 AND 100),
  settings_notes TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT,
  operator_decision TEXT CHECK (operator_decision IS NULL OR operator_decision IN ('transcode', 'keep', 'reacquire', 'defer')),
  operator_rating TEXT CHECK (operator_rating IS NULL OR operator_rating IN ('useful', 'needs-adjustment')),
  operator_note TEXT,
  operator_updated_at TEXT
);

CREATE INDEX idx_quality_intelligence_media
  ON quality_intelligence_reports(media_id, updated_at DESC);
CREATE INDEX idx_quality_intelligence_decision
  ON quality_intelligence_reports(operator_decision, operator_updated_at DESC);

CREATE TABLE quality_corpus_analyses (
  fingerprint TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  sample_count INTEGER NOT NULL CHECK (sample_count >= 0),
  summary TEXT NOT NULL,
  suggestions_json TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  error TEXT
);

CREATE INDEX idx_quality_corpus_generated
  ON quality_corpus_analyses(generated_at DESC);
