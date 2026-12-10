-- SVT-AV1 passes of revision 1 searched from CRF 10. On grainy Blu-ray remuxes
-- that floor stopped below the quality target at a fraction of the source size.
-- Revision 2 searches from CRF 1; a source kept by a revision-1 SVT-AV1 pass may
-- get one revision-2 pass. Everything else stays one pass per kind and generation.
ALTER TABLE encoder_passes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
DROP INDEX idx_encoder_passes_generation;
CREATE UNIQUE INDEX idx_encoder_passes_generation
  ON encoder_passes (source_path, kind, revision, source_size_bytes, COALESCE(source_imported_at, ''));
-- Pending SVT-AV1 passes have not run yet; they run under the CRF 1 floor.
UPDATE encoder_passes SET revision = 2 WHERE kind = 'svt-av1' AND status = 'pending';
