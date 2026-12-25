import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createStatisticsService } from "../services/statisticsService";

const databases: ReturnType<typeof createDatabaseConnection>[] = [];
afterEach(() => { while (databases.length > 0) databases.pop()?.close(); });

describe("statistics service", () => {
  it("separates physical files from logical episode references", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    createMediaRepository(database).upsertMany([
      {
        source: "sonarr", mediaType: "episode", title: "Dubbele aflevering", secondaryTitle: "S01E01",
        codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 1_000,
        path: "/series/show/shared.mkv", qualityProfile: "WEB-DL", externalMediaId: "episode-1",
        updatedAt: "2026-08-26T10:00:00.000Z", lastImportedAt: "2026-08-26T10:00:00.000Z",
      },
      {
        source: "sonarr", mediaType: "episode", title: "Dubbele aflevering", secondaryTitle: "S01E02",
        codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 1_000,
        path: "/series/show/shared.mkv", qualityProfile: "WEB-DL", externalMediaId: "episode-2",
        updatedAt: "2026-08-26T10:01:00.000Z", lastImportedAt: "2026-08-26T10:01:00.000Z",
      },
      {
        source: "radarr", mediaType: "movie", title: "Film", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p", sizeBytes: 3_000,
        path: "/movies/film.mkv", qualityProfile: "Remux", externalMediaId: "movie-1",
        updatedAt: "2026-08-26T10:00:00.000Z", lastImportedAt: "2026-08-26T10:00:00.000Z",
      },
    ]);

    const result = createStatisticsService(database).get();

    expect(result.library).toMatchObject({
      logicalRecords: 3,
      physicalFiles: 2,
      av1Files: 1,
      nonAv1Files: 1,
      multiEpisodeFiles: 1,
      sharedReferences: 1,
      totalBytes: 4_000,
    });
    expect(result.distributions.codecs).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "AV1", files: 1 }),
      expect.objectContaining({ key: "H265", files: 1 }),
    ]));
  });

  it("returns numeric zeroes for an empty library", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);

    const result = createStatisticsService(database).get();

    expect(result.library).toMatchObject({ physicalFiles: 0, av1Files: 0, nonAv1Files: 0, multiEpisodeFiles: 0 });
    expect(result.assessment.assessedPercent).toBe(0);
  });

  it("counts only real VMAF evidence as measured and avoids multiplying QC failures", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    const quality = createQualityControlRepository(database);
    quality.recordTranscodeResult({
      externalRunId: "without-evidence", sourcePath: "/media/one.mkv", state: "completed",
    });
    quality.recordTranscodeResult({
      externalRunId: "measured-failed", sourcePath: "/media/two.mkv", state: "completed",
      comparisons: [
        { metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 93, threshold: 92, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 },
        { metric: "xpsnr", model: "xpsnr", modelVersion: "1", meanScore: 40, threshold: 42, passed: false },
      ],
      validation: { hdrMetadataPassed: true, audioPassed: false, subtitlesPassed: true, containerPassed: true },
    });
    quality.recordTranscodeResult({
      externalRunId: "measured-passed", sourcePath: "/media/three.mkv", state: "completed",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 95, threshold: 92, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    expect(createStatisticsService(database).get().quality).toMatchObject({
      measuredRuns: 2,
      comparisonFailures: 1,
      averageVmaf: 94,
      sampledRuns: 2,
      fullFileRuns: 0,
      validatedRuns: 2,
      validationFailures: 1,
      calibrationState: "cold-start",
    });
  });

  it("reports an adaptive preservation separately from a real failure", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    const quality = createQualityControlRepository(database);
    quality.recordTranscodeResult({
      externalRunId: "preserved", sourcePath: "/media/preserved.mkv", state: "failed",
      error: "Bewust behouden: kwaliteitsdoel en kleinere output waren niet tegelijk haalbaar.",
    });
    quality.recordTranscodeResult({
      externalRunId: "real-failure", sourcePath: "/media/failed.mkv", state: "failed", error: "Encoder crashed",
    });

    const result = createStatisticsService(database).get();
    expect(result.processing).toMatchObject({ runs: 2, preserved: 1, failed: 1 });
    expect(result.trend.reduce((sum, day) => sum + day.failed, 0)).toBe(1);
  });

  it("does not count a handoff run whose queue item closed as an open run", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    database.pragma("foreign_keys = OFF");
    const quality = createQualityControlRepository(database);
    for (const id of ["tdarr:b:1", "tdarr:b:2", "tdarr-flow:open"]) quality.recordTranscodeResult({ externalRunId: id, sourcePath: `/media/${id}.mkv`, state: "queued" });
    const queueItem = database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id,
      tdarr_library_name, status, submitted_at, terminal_outcome) VALUES ('b', ?, ?, '/m', '/m', 'tv', 'TV', ?, '2026-12-01T00:00:00Z', ?)`);
    // Closed through the reporter's proof: the reporter run holds the end state, the handoff row stays as it was.
    queueItem.run(1, "tdarr:b:1", "completed", "completed");
    // Still in Tdarr's queue: open.
    queueItem.run(2, "tdarr:b:2", "queued", null);
    expect(createStatisticsService(database).get().processing).toMatchObject({ runs: 3, active: 2 });
  });

  it("uses only current fully verified physical conversions for realized savings", () => {
    const completedAt = new Date().toISOString();
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", mediaType: "movie", title: "Verified", secondaryTitle: null,
      codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 1_000,
      path: "/movies/verified.mkv", qualityProfile: "WEB-DL", externalMediaId: "verified",
      updatedAt: completedAt, lastImportedAt: completedAt,
    }]);
    const quality = createQualityControlRepository(database);
    quality.recordTranscodeResult({
      externalRunId: "verified", sourcePath: "/movies/verified.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4_000, outputSizeBytes: 1_000,
      completedAt: completedAt,
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });
    quality.recordTranscodeResult({
      externalRunId: "unverified-history", sourcePath: "/movies/missing.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 10_000, outputSizeBytes: 1_000,
      completedAt: completedAt,
    });

    const statistics = createStatisticsService(database).get();
    expect(statistics.trend).toHaveLength(60);
    expect(statistics.trend.reduce((sum, day) => sum + day.savedBytes, 0)).toBe(3_000);
    expect(statistics.processing).toMatchObject({
      verifiedConversions: 1,
      sourceBytes: 4_000,
      outputBytes: 1_000,
      savedBytes: 3_000,
      averageSavingPercent: 75,
    });
  });

  it("separates current VMAF evidence from historical AV1 generations", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", mediaType: "movie", title: "Verified film", secondaryTitle: null,
      codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 1_000,
      path: "/movies/verified.mkv", qualityProfile: "WEB-DL", externalMediaId: "verified-1",
      updatedAt: "2026-08-27T10:00:00.000Z", lastImportedAt: "2026-08-27T10:00:00.000Z",
    }]);
    createQualityControlRepository(database).recordTranscodeResult({
      externalRunId: "verified-generation", sourcePath: "/movies/verified.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 2_000, outputSizeBytes: 1_000,
      completedAt: "2026-08-27T10:00:00.000Z", outputGenerationKey: "generation-1",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97.2, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    const result = createStatisticsService(database).get();

    expect(result.quality.evidence).toMatchObject({ currentAv1: 1, platformManaged: 1, platformVerified: 1, legacyUnverified: 0 });
    expect(result.recentQualityRuns[0]).toMatchObject({ externalRunId: "verified-generation", currentGeneration: true, meanScore: 97.2, savingPercent: 50 });
  });

  it("keeps source replacement separate from manual review in the operational funnel", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);

    const result = createStatisticsService(database, {
      getQualitySummary: () => ({
        total: 10,
        needsAttention: 7,
        states: { "assessment-pending": 0, "source-review": 7, exception: 0 },
        decisions: {
          "replace-source": 3,
          "manual-review": 4,
          "ready-for-av1": 2,
          processing: 1,
          "verification-pending": 0,
          "av1-verified": 0,
          retained: 0,
          "av1-present": 0,
          "source-upgrade-optional": 0,
        },
      }),
    }).get();

    expect(result.workflow).toMatchObject({
      needsAttention: 7,
      replaceSource: 3,
      manualReview: 4,
      ready: 2,
      processing: 1,
    });
  });

  it("never exposes a newer partial quality import", () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    const insertScan = database.prepare(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES (?, ?, 'test', ?, ?, ?)
    `);
    const insertAssessment = database.prepare(`
      INSERT INTO quality_assessments (
        scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier,
        source_confidence, action_priority, heuristic_score, deep_analyzed,
        recommendation, reasons, probe_error, created_at
      ) VALUES (?, ?, ?, ?, ?, '1080p', 'SDR', 'WEB-DL', 'high', 0, 90, 0, '', '', '', ?)
    `);
    insertScan.run("complete", "2026-08-30T10:00:00.000Z", "2026-08-30T10:01:00.000Z", 1, "2026-08-30T10:02:00.000Z");
    insertAssessment.run("complete", "old", "/old.mkv", "Old", "h264", "2026-08-30T10:00:00.000Z");
    insertScan.run("partial", "2026-08-30T11:00:00.000Z", "2026-08-30T11:01:00.000Z", 2, null);
    insertAssessment.run("partial", "new-1", "/new-1.mkv", "New 1", "av1", "2026-08-30T11:00:00.000Z");
    insertAssessment.run("partial", "new-2", "/new-2.mkv", "New 2", "av1", "2026-08-30T11:00:00.000Z");

    expect(createStatisticsService(database).get().assessment).toMatchObject({ assessed: 1 });
    expect(createStatisticsService(database).get().distributions.sourceTiers).toEqual([
      expect.objectContaining({ key: "WEB-DL", files: 1 }),
    ]);
  });
});
