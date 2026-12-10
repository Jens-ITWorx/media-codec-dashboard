import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import type { QualityAuditItem } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

const READY_DECISION = { code: "ready-for-av1", label: "Klaar", summary: "Geslaagd", nextAction: "Pilot", tone: "ready" } as const;
const ACCEPTED_SOURCE = { code: "accepted", label: "Bron aanvaard", summary: "Geen alarm", tone: "calm" } as const;
const READY_CODEC = { code: "ready-for-av1", label: "Klaar", summary: "Analyseren", tone: "ready" } as const;

function auditItem(index: number): QualityAuditItem {
  return {
    id: `item${String(index).padStart(16, "0")}`, auditVersion: "1.2.0", path: `/movies/film-${index}.mkv`,
    name: `Film ${index}`, collectionId: `film-${index}`, collectionKind: "movie", collectionTitle: `Film ${index}`,
    collectionSubtitle: "Film", sizeBytes: 1_000, durationSeconds: 100, codec: "h264", profile: "High",
    mtimeNs: String(1_700_000_000_000_000_000 + index), sourceFingerprint: `generation-${index}`,
    width: 1920, height: 1080, fps: 24, bitDepth: 8, hdrType: "SDR", videoBitrateBps: 8_000_000,
    equivalentH264Bppf: 0.1, sourceTier: "Blu-ray", audioCodecs: "aac", maxAudioChannels: 6, subtitleStreams: 2,
    deepAnalyzed: true, blockMean: 0.1, blurMean: 0.1, qualityScore: 90, redownloadPriority: 2,
    priorityLabel: "GEEN", sourceConfidence: "high", recommendation: "Keep", reasons: "Trusted", probeError: "",
    workflowLane: "convert", decision: READY_DECISION, sourceDisposition: ACCEPTED_SOURCE, codecDisposition: READY_CODEC,
    av1Health: { status: "not-av1", mode: "not-applicable", label: "N.v.t.", summary: "Alleen AV1", confidence: "none", risk: 0, reasons: [], cohort: null, cohortSize: 0, densityPercentile: null, metric: null, metricScore: null, evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null },
    evidence: { kind: "other", label: "Bronbeoordeling", summary: "Testbewijs" },
  } as QualityAuditItem;
}

function fixture(count: number) {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany(Array.from({ length: count }, (_, index) => ({
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title: `Film ${index}`,
    secondaryTitle: null, codecRaw: "H264", codecNormalized: "h264" as const, status: "non-av1" as const,
    resolution: "1080p", sizeBytes: 1_000, path: `/movies/film-${index}.mkv`, qualityProfile: "HD-1080p",
    externalMediaId: `movie-${index}`, updatedAt: "2026-08-30T08:00:00.000Z", lastImportedAt: "2026-08-30T08:00:00.000Z",
  })));
  const repository = createQualityControlRepository(database);
  cleanup.push(() => database.close());
  return { database, repository };
}

describe("streaming quality report import", () => {
  it("keeps the previous report visible until the new one is complete", async () => {
    const { repository } = fixture(6);
    const assessed = () => repository.listWorkflow().filter((item) => item.reportItemId !== null).length;
    repository.importSnapshot([auditItem(0)], "2026-08-30T09:00:00.000Z", "1.2.0");
    expect(assessed()).toBe(1);

    const seenDuringImport: number[] = [];
    await repository.importSnapshotStreaming(
      [1, 2, 3, 4, 5].map(auditItem),
      "2026-08-30T10:00:00.000Z",
      "1.2.0",
      { chunkSize: 2, onChunk: () => { seenDuringImport.push(assessed()); } },
    );

    // Every observation taken while the import was running still saw the old report.
    expect(seenDuringImport.length).toBeGreaterThan(1);
    expect(new Set(seenDuringImport)).toEqual(new Set([1]));
    expect(assessed()).toBe(5);
  });

  it("lets the event loop run between chunks", async () => {
    const { repository } = fixture(40);
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 0);

    await repository.importSnapshotStreaming(
      Array.from({ length: 40 }, (_, index) => auditItem(index)),
      "2026-08-30T11:00:00.000Z",
      "1.2.0",
      { chunkSize: 5 },
    );
    clearInterval(timer);

    expect(ticks).toBeGreaterThan(0);
    expect(repository.listWorkflow().filter((item) => item.reportItemId !== null).length).toBe(40);
  });

  it("bounds the default batch even when each assessment write is slow", async () => {
    const { database, repository } = fixture(80);
    database.function("slow_storage", () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); return 0; });
    database.exec("CREATE TRIGGER slow_storage BEFORE INSERT ON quality_assessments BEGIN SELECT slow_storage(); END");
    let importedDuringRequest: number | undefined;
    const request = new Promise<void>((resolve) => setImmediate(() => {
      importedDuringRequest = (database.prepare("SELECT COUNT(*) AS count FROM quality_assessments").get() as { count: number }).count;
      resolve();
    }));

    await repository.importSnapshotStreaming(Array.from({ length: 80 }, (_, index) => auditItem(index)), "2026-08-30T11:00:00.000Z", "1.2.0");
    await request;

    expect(importedDuringRequest).toBeGreaterThan(0);
    expect(importedDuringRequest).toBeLessThan(80);
    expect(repository.listWorkflow()).toHaveLength(80);
  });

  it("finishes an import that a previous run left incomplete", async () => {
    const { database, repository } = fixture(4);
    const items = [0, 1, 2, 3].map(auditItem);
    const assessed = () => repository.listWorkflow().filter((item) => item.reportItemId !== null).length;

    // Simulate a process that died after writing the scan row and one chunk.
    let aborted = false;
    await expect(repository.importSnapshotStreaming(items, "2026-08-30T12:00:00.000Z", "1.2.0", {
      chunkSize: 2,
      onChunk: () => { if (!aborted) { aborted = true; throw new Error("process died"); } },
    })).rejects.toThrow("process died");
    expect(assessed()).toBe(0);
    expect(database.prepare("SELECT COUNT(*) AS count FROM quality_scan_runs WHERE completed_at IS NULL").get()).toEqual({ count: 1 });

    await repository.importSnapshotStreaming(items, "2026-08-30T12:00:00.000Z", "1.2.0", { chunkSize: 2 });

    expect(assessed()).toBe(4);
  });

  it("keeps the scanner generation and rejects a source replaced before import", () => {
    const { database, repository } = fixture(1);
    const scanned = auditItem(0);
    scanned.sizeBytes = 750;

    repository.importSnapshot([scanned], "2026-08-30T12:00:00.000Z", "1.2.0");

    expect(database.prepare(`
      SELECT source_size_bytes AS sizeBytes, source_mtime_ns AS mtimeNs,
        source_fingerprint AS fingerprint
      FROM quality_assessments
    `).get()).toEqual({ sizeBytes: 750, mtimeNs: scanned.mtimeNs, fingerprint: "generation-0" });
    expect(repository.listWorkflow()[0]?.workflowState).toBe("assessment-pending");
  });

  it("backfills migrated playback status on the exact completed scan without changing scan freshness", async () => {
    const { database, repository } = fixture(1);
    const item = {
      ...auditItem(0),
      playbackCompatibility: {
        status: "dolby-vision-only" as const,
        label: "DV only",
        summary: "No HDR10 base layer",
        profile: 5,
        compatibilityId: 0,
        baseLayerPresent: 1,
      },
    };
    const generatedAt = "2026-08-30T12:30:00.000Z";
    repository.importSnapshot([item], generatedAt, "1.2.0");
    const scanBefore = database.prepare(`SELECT id, generated_at AS generatedAt, imported_at AS importedAt,
      completed_at AS completedAt, item_count AS itemCount FROM quality_scan_runs`).get();
    const assessmentBefore = database.prepare(`SELECT created_at AS createdAt, source_size_bytes AS sourceSizeBytes,
      source_mtime_ns AS mtimeNs, source_fingerprint AS fingerprint, path FROM quality_assessments`).get();

    // Simulate migration 032's conservative default on a scan created before
    // playback_status was persisted.
    database.prepare("UPDATE quality_assessments SET playback_status = 'not-assessed'").run();
    const refreshed = await repository.importSnapshotStreaming([item], generatedAt, "1.2.0");

    expect(refreshed.imported).toBe(false);
    expect(database.prepare("SELECT playback_status AS status FROM quality_assessments").get()).toEqual({ status: "dolby-vision-only" });
    expect(database.prepare(`SELECT id, generated_at AS generatedAt, imported_at AS importedAt,
      completed_at AS completedAt, item_count AS itemCount FROM quality_scan_runs`).get()).toEqual(scanBefore);
    expect(database.prepare(`SELECT created_at AS createdAt, source_size_bytes AS sourceSizeBytes,
      source_mtime_ns AS mtimeNs, source_fingerprint AS fingerprint, path FROM quality_assessments`).get()).toEqual(assessmentBefore);

    const changesBeforeRepeat = (database.prepare("SELECT total_changes() AS totalChanges").get() as { totalChanges: number }).totalChanges;
    expect((await repository.importSnapshotStreaming([item], generatedAt, "1.2.0")).imported).toBe(false);
    expect((database.prepare("SELECT total_changes() AS totalChanges").get() as { totalChanges: number }).totalChanges).toBe(changesBeforeRepeat);

    database.prepare("UPDATE quality_assessments SET playback_status = 'not-assessed', source_size_bytes = 777").run();
    await repository.importSnapshotStreaming([item], generatedAt, "1.2.0");
    expect(database.prepare("SELECT playback_status AS status FROM quality_assessments").get()).toEqual({ status: "not-assessed" });
  });

  it("keeps API previews bounded while preserving full workspace counts", () => {
    const { repository } = fixture(180);
    const items = Array.from({ length: 180 }, (_, index) => auditItem(index));
    for (const item of items.slice(0, 60)) item.redownloadPriority = 80;
    repository.importSnapshot(items, "2026-08-30T12:00:00.000Z", "1.2.0");
    for (let index = 120; index < 180; index += 1) {
      repository.recordTranscodeResult({ externalRunId: `run-${index}`, sourcePath: `/movies/film-${index}.mkv`, state: "queued" });
    }

    const workspace = repository.getWorkspace();
    expect(workspace.summary.total).toBe(180);
    expect(workspace.review).toHaveLength(50);
    expect(workspace.ready).toHaveLength(50);
    expect(workspace.processing).toHaveLength(25);
    expect(workspace.automationReady).toHaveLength(60);
  });
});
