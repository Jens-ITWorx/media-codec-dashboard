-- Second passes for sources that were deliberately kept because no GPU setting
-- reached the quality target below the source size. A pass either measures the
-- GPU again without the size cap (gpu-measure) or searches and encodes with
-- SVT-AV1 on the CPU (svt-av1). Each kind runs at most once per source
-- generation; every quality, size and replacement gate stays unchanged.
CREATE TABLE encoder_pass_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  max_gpu_percent INTEGER NOT NULL CHECK (max_gpu_percent BETWEEN 100 AND 200),
  night_start_hour INTEGER NOT NULL CHECK (night_start_hour BETWEEN 0 AND 23),
  night_end_hour INTEGER NOT NULL CHECK (night_end_hour BETWEEN 0 AND 23)
);
INSERT INTO encoder_pass_settings VALUES (1, 0, 130, 1, 7);

CREATE TABLE encoder_passes (
  external_run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('gpu-measure', 'svt-av1')),
  media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  source_path TEXT NOT NULL COLLATE NOCASE,
  source_size_bytes INTEGER NOT NULL,
  source_imported_at TEXT,
  basis_run_id TEXT NOT NULL,
  gpu_percent REAL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'dispatching', 'submitted', 'indeterminate', 'finished', 'superseded')),
  result_run_id TEXT,
  outcome TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_encoder_passes_generation
  ON encoder_passes (source_path, kind, source_size_bytes, COALESCE(source_imported_at, ''));
CREATE INDEX idx_encoder_passes_status ON encoder_passes (status, kind, created_at);
