import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createQualityReportStore } from "../services/qualityReportStore";

const PATH = "/movies/source.mkv";

/** Two Arr records (two Radarr instances) for one file; id 1 is the record updated last, id 2 the highest id. */
function aliasLibrary() {
  const dir = mkdtempSync(join(tmpdir(), "alias-"));
  const reportPath = join(dir, "quality.json");
  writeFileSync(reportPath, JSON.stringify([{ audit_version: "1.2.0", path: PATH, name: "Source.mkv", codec: "hevc", width: 3840, height: 2160,
    hdr_type: "HDR10", source_tier: "REMUX", quality_score: 68, redownload_priority: 20, priority_label: "GEEN", source_confidence: "high",
    recommendation: "x", reasons: "y" }]));
  const db = createDatabaseConnection(":memory:");
  runMigrations(db);
  const base = { mediaType: "movie", title: "Source", secondaryTitle: null, codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1",
    resolution: "2160p", sizeBytes: 42_000_000_000, path: PATH, qualityProfile: "Remux-2160p", lastImportedAt: "2026-08-25T12:00:00.000Z" };
  const media = createMediaRepository(db);
  type Upsert = Parameters<typeof media.upsertMany>[0][number];
  media.upsertMany([{ ...base, source: "radarr", externalMediaId: "42", updatedAt: "2026-08-27T12:00:00.000Z" } as unknown as Upsert]);
  media.upsertMany([{ ...base, source: "radarr", instanceId: "secondary", externalMediaId: "43", updatedAt: "2026-08-25T12:00:00.000Z" } as unknown as Upsert]);
  const repository = createQualityControlRepository(db);
  const snapshot = createQualityReportStore(reportPath).readSnapshot()!;
  repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
  return { db, repository };
}

describe("operator reassessment eligibility for shared-path aliases", () => {
  it("answers for every Arr record of the file, as the whole-library projection did", () => {
    const { db, repository } = aliasLibrary();
    repository.recordTranscodeResult({ externalRunId: "kept", sourcePath: PATH, state: "failed", sourceSizeBytes: 42_000_000_000,
      preservationReason: "quality-size-tradeoff", preservationDetail: "kept" } as Parameters<typeof repository.recordTranscodeResult>[0]);
    const ids = (db.prepare("SELECT id FROM media_items ORDER BY id").all() as Array<{ id: number }>).map((row) => row.id);
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      expect(repository.getConversionEligibility(id).state, `media ${id}`).toBe("preserved");
      expect(repository.getOperatorReassessmentEligibility(id, "kept"), `media ${id}`).toBe(true);
    }
    expect(repository.getOperatorReassessmentEligibility(ids[0]!, "another-run")).toBe(false);
  });
});

describe("operator recovery eligibility for shared-path aliases", () => {
  it("admits a failed, unpreserved run for every Arr record of the file, and still refuses a different run", () => {
    const { db, repository } = aliasLibrary();
    repository.recordTranscodeResult({ externalRunId: "failed-job", sourcePath: PATH, state: "failed", sourceSizeBytes: 42_000_000_000,
      error: "Tdarr: worker crashed" } as Parameters<typeof repository.recordTranscodeResult>[0]);
    const ids = (db.prepare("SELECT id FROM media_items ORDER BY id").all() as Array<{ id: number }>).map((row) => row.id);
    const results = ids.map((id) => repository.getOperatorRecoveryEligibility(id, "failed-job"));
    expect(results).toEqual(ids.map(() => results[0]));
    expect(results[0]).toBe(true);
    expect(repository.getOperatorRecoveryEligibility(ids[0]!, "another-run")).toBe(false);
  });
});

describe("processing outcome of one run", () => {
  it("is exactly the entry the full list holds, and absent for a superseded or unknown run", () => {
    const { repository } = aliasLibrary();
    const record = (externalRunId: string, state: "processing" | "failed" | "completed", at: string) =>
      repository.recordTranscodeResult({ externalRunId, sourcePath: PATH, state, sourceSizeBytes: 42_000_000_000, startedAt: at,
        ...(state === "failed" ? { error: "Tdarr: failed" } : {}) } as Parameters<typeof repository.recordTranscodeResult>[0]);
    record("first", "failed", "2026-08-26T10:00:00.000Z");
    record("second", "processing", "2026-08-27T10:00:00.000Z");
    expect(repository.listProcessingOutcomes().map((outcome) => outcome.externalRunId)).toContain("second");
    for (const outcome of repository.listProcessingOutcomes()) {
      expect(repository.getProcessingOutcome(outcome.externalRunId)).toEqual(outcome);
    }
    expect(repository.listProcessingOutcomes().some((outcome) => outcome.externalRunId === "first")).toBe(false);
    expect(repository.getProcessingOutcome("first")).toBeUndefined();
    expect(repository.getProcessingOutcome("unknown")).toBeUndefined();
  });
});
