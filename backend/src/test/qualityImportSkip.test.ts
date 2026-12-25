import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { ASSESSMENT_WRITE_VERSION, qualitySnapshotContentIdentity, qualitySnapshotIdentitiesAsync, qualitySnapshotIdentity } from "../domain/qualitySnapshotIdentity";
import type { Config } from "../config";
import { createQualityImportController } from "../qualityImportController";
import { createRuntimeIntegrations } from "../runtimeIntegrations";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createMediaTimelineReader } from "../repositories/mediaTimeline";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { pruneQualityHistory } from "../services/qualityRetentionService";
import { createStatisticsService } from "../services/statisticsService";
import { createStatisticsSnapshotService } from "../services/statisticsSnapshotService";
import type { QualityAuditItem, QualityReportStore } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanup.length > 0) cleanup.pop()?.();
});

const READY_DECISION = { code: "ready-for-av1", label: "Klaar", summary: "Geslaagd", nextAction: "Pilot", tone: "ready" } as const;
const ACCEPTED_SOURCE = { code: "accepted", label: "Bron aanvaard", summary: "Geen alarm", tone: "calm" } as const;
const READY_CODEC = { code: "ready-for-av1", label: "Klaar", summary: "Analyseren", tone: "ready" } as const;

const G1 = "2026-08-30T09:00:00.000Z";
const G2 = "2026-08-30T10:00:00.000Z";
const G3 = "2026-08-30T11:00:00.000Z";

function auditItem(index: number, path = `/movies/film-${index}.mkv`): QualityAuditItem {
  return {
    id: `item${String(index).padStart(16, "0")}`, auditVersion: "1.2.0", path,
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

function media(index: number, path = `/movies/film-${index}.mkv`, lastImportedAt = "2026-08-30T08:00:00.000Z") {
  return {
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title: `Film ${index}`,
    secondaryTitle: null, codecRaw: "H264", codecNormalized: "h264" as const, status: "non-av1" as const,
    resolution: "1080p", sizeBytes: 1_000, path, qualityProfile: "HD-1080p",
    externalMediaId: `movie-${index}`, updatedAt: "2026-08-30T08:00:00.000Z", lastImportedAt,
  };
}

// Three linked films plus one report item the library does not know yet.
const REPORT = [auditItem(0), auditItem(1), auditItem(2), auditItem(3, "/movies/orphan.mkv")];

function fixture() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany([media(0), media(1), media(2)]);
  const repository = createQualityControlRepository(database);
  cleanup.push(() => database.close());
  return { database, repository, mediaRepository: createMediaRepository(database) };
}

const contentKey = qualitySnapshotContentIdentity(REPORT, "1.2.0");

async function importFull(repository: ReturnType<typeof createQualityControlRepository>, generatedAt: string) {
  return repository.importSnapshotStreaming(REPORT, generatedAt, "1.2.0", {
    scanId: qualitySnapshotIdentity(REPORT, generatedAt, "1.2.0"),
    contentKey,
  });
}

const count = (database: DatabaseConnection, table: string) =>
  (database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;

function observable(repository: ReturnType<typeof createQualityControlRepository>, database: DatabaseConnection) {
  const mediaIds = (database.prepare("SELECT id FROM media_items ORDER BY id").all() as Array<{ id: number }>).map((row) => row.id);
  const workspace = repository.getWorkspace();
  return {
    workflow: repository.listWorkflow(),
    byMedia: repository.getItemsByMediaIds(mediaIds),
    evidence: repository.getLibraryFilterEvidence(),
    evidenceGeneratedAt: workspace.summary.evidenceGeneratedAt,
    states: workspace.summary.states,
  };
}

describe("content identity of a quality report", () => {
  it("ignores the generation time but not the content", async () => {
    expect(qualitySnapshotContentIdentity(REPORT, "1.2.0")).toBe(contentKey);
    expect(qualitySnapshotContentIdentity([...REPORT.slice(0, 3), { ...REPORT[3]!, codec: "hevc" }], "1.2.0")).not.toBe(contentKey);
    expect(qualitySnapshotContentIdentity(REPORT, "1.3.0")).not.toBe(contentKey);
    // A change to how assessments are written must not confirm rows written the old way.
    expect(qualitySnapshotContentIdentity(REPORT, "1.2.0", { writeVersion: ASSESSMENT_WRITE_VERSION + 1 })).not.toBe(contentKey);
    const both = await qualitySnapshotIdentitiesAsync(REPORT, G2, "1.2.0", { chunkSize: 1 });
    expect(both).toEqual({ scanId: qualitySnapshotIdentity(REPORT, G2, "1.2.0"), contentKey });
  });
});

describe("confirming an unchanged quality report", () => {
  it("records a verification instead of writing a new generation", async () => {
    const { database, repository } = fixture();
    await importFull(repository, G1);
    const assessmentIds = database.prepare("SELECT id FROM quality_assessments ORDER BY id").all();

    expect(await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey)).toMatchObject({ confirmed: true });

    expect(count(database, "quality_scan_runs")).toBe(1);
    expect(database.prepare("SELECT id FROM quality_assessments ORDER BY id").all()).toEqual(assessmentIds);
    const scan = database.prepare("SELECT generated_at, first_generated_at, imported_at, verified_count FROM quality_scan_runs").get() as Record<string, unknown>;
    expect(scan).toMatchObject({ generated_at: G2, first_generated_at: G1, verified_count: 1 });
    expect(scan.imported_at).not.toBe("2026-08-30T09:01:00.000Z");
  });

  it("is observably identical to importing the same report again", async () => {
    const written = fixture();
    const confirmed = fixture();
    await importFull(written.repository, G1);
    await importFull(confirmed.repository, G1);

    await importFull(written.repository, G2);
    expect(await confirmed.repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey)).toMatchObject({ confirmed: true });
    expect(observable(confirmed.repository, confirmed.database)).toEqual(observable(written.repository, written.database));

    // A library import that lands later, dated between both report times, must
    // judge the orphan assessment exactly as a freshly written copy would.
    for (const fx of [written, confirmed]) {
      fx.mediaRepository.upsertMany([media(3, "/movies/orphan.mkv", "2026-08-30T09:30:00.000Z")]);
      fx.repository.invalidateWorkflowCache();
    }
    expect(observable(confirmed.repository, confirmed.database)).toEqual(observable(written.repository, written.database));
    expect(observable(confirmed.repository, confirmed.database).evidenceGeneratedAt).toBe(G2);
  });

  it("keeps the confirmed report latest when a later write carries an older file time", async () => {
    const written = fixture();
    const confirmed = fixture();
    await importFull(written.repository, G1);
    await importFull(confirmed.repository, G1);
    await importFull(written.repository, G3);
    expect(await confirmed.repository.confirmUnchangedSnapshot(REPORT, G3, "1.2.0", contentKey)).toMatchObject({ confirmed: true });

    // A restored file or corrected clock: different content, time between both.
    const restored = [auditItem(0), { ...auditItem(1), codec: "hevc", sourceFingerprint: "restored-1" }];
    for (const fx of [written, confirmed]) {
      await fx.repository.importSnapshotStreaming(restored, G2, "1.2.0", {
        scanId: qualitySnapshotIdentity(restored, G2, "1.2.0"),
        contentKey: qualitySnapshotContentIdentity(restored, "1.2.0"),
      });
      fx.repository.invalidateWorkflowCache();
    }
    expect(observable(confirmed.repository, confirmed.database)).toEqual(observable(written.repository, written.database));
    expect(observable(confirmed.repository, confirmed.database).evidenceGeneratedAt).toBe(G3);
  });

  it("refuses when a fresh import would capture different library evidence", async () => {
    const { database, repository } = fixture();
    await importFull(repository, G1);
    database.prepare("UPDATE media_items SET last_imported_at = '2026-08-30T09:30:00.000Z' WHERE path = '/movies/film-1.mkv'").run();

    expect(await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey)).toMatchObject({ confirmed: false });
    expect(database.prepare("SELECT verified_count FROM quality_scan_runs").get()).toEqual({ verified_count: 0 });
  });

  it("dates the statistics snapshot like a written copy", async () => {
    const written = fixture();
    const confirmed = fixture();
    // Only linked items: no row has its created_at moved by the confirmation.
    const linked = REPORT.slice(0, 3);
    const linkedKey = qualitySnapshotContentIdentity(linked, "1.2.0");
    const write = (fx: ReturnType<typeof fixture>, at: string) => fx.repository.importSnapshotStreaming(linked, at, "1.2.0", {
      scanId: qualitySnapshotIdentity(linked, at, "1.2.0"), contentKey: linkedKey,
    });
    for (const fx of [written, confirmed]) await write(fx, G1);
    await write(written, G2);
    expect(await confirmed.repository.confirmUnchangedSnapshot(linked, G2, "1.2.0", linkedKey)).toMatchObject({ confirmed: true });

    const assessment = (fx: ReturnType<typeof fixture>) => createStatisticsService(fx.database).get().assessment;
    expect(assessment(confirmed)).toEqual(assessment(written));
    expect(assessment(confirmed).generatedAt).toBe(G2);
  });

  it("picks the same source-upgrade assessment as written copies after an out-of-order report", async () => {
    const written = fixture();
    const confirmed = fixture();
    for (const fx of [written, confirmed]) await importFull(fx.repository, G1);
    await importFull(written.repository, G3);
    await confirmed.repository.confirmUnchangedSnapshot(REPORT, G3, "1.2.0", contentKey);
    // Different content written later with a file time between both reports.
    const restored = [{ ...auditItem(0), sourceFingerprint: "restored-0" }, auditItem(1)];
    for (const fx of [written, confirmed]) {
      await fx.repository.importSnapshotStreaming(restored, G2, "1.2.0", {
        scanId: qualitySnapshotIdentity(restored, G2, "1.2.0"),
        contentKey: qualitySnapshotContentIdentity(restored, "1.2.0"),
      });
    }
    const pick = (fx: ReturnType<typeof fixture>) => {
      const mediaId = (fx.database.prepare("SELECT id FROM media_items WHERE path = '/movies/film-0.mkv'").get() as { id: number }).id;
      // completedAt is the wall-clock time each import finished.
      const { completedAt, ...assessment } = createOperationsRepository(fx.database).getSourceUpgradeAssessment(mediaId)!;
      expect(typeof completedAt).toBe("string");
      return assessment;
    };
    expect(pick(confirmed)?.fingerprint).toBe("generation-0");
    expect(pick(confirmed)).toEqual(pick(written));
  });

  it("shows the same first audit time in the media timeline as written copies", async () => {
    const written = fixture();
    const confirmed = fixture();
    for (const fx of [written, confirmed]) await importFull(fx.repository, G1);
    await importFull(written.repository, G2);
    await importFull(written.repository, G3);
    await confirmed.repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey);
    await confirmed.repository.confirmUnchangedSnapshot(REPORT, G3, "1.2.0", contentKey);
    const auditEvents = (fx: ReturnType<typeof fixture>, path: string) => {
      const mediaId = (fx.database.prepare("SELECT id FROM media_items WHERE path = ?").get(path) as { id: number }).id;
      return createMediaTimelineReader(fx.database).timeline(mediaId)!.events.filter((event) => event.stage === "audit");
    };
    for (const fx of [written, confirmed]) fx.mediaRepository.upsertMany([media(3, "/movies/orphan.mkv", "2026-08-30T12:00:00.000Z")]);

    for (const path of ["/movies/orphan.mkv", "/movies/film-0.mkv"]) {
      expect(auditEvents(confirmed, path)).toEqual(auditEvents(written, path));
    }
    expect(auditEvents(confirmed, "/movies/orphan.mkv")[0]?.at).toBe(G1);
  });

  it("refuses when the library changes while the check yields", async () => {
    const { database, repository } = fixture();
    await importFull(repository, G1);
    let yields = 0;
    const result = await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey, {
      chunkSize: 1,
      onYield: () => {
        yields += 1;
        // An item the check has already passed gets a new library import.
        if (yields === 2) database.prepare("UPDATE media_items SET last_imported_at = '2026-08-30T09:30:00.000Z' WHERE path = '/movies/film-0.mkv'").run();
      },
    });

    expect(result).toMatchObject({ confirmed: false });
    expect(database.prepare("SELECT verified_count FROM quality_scan_runs").get()).toEqual({ verified_count: 0 });
  });

  it("refuses when an unlinked report item gained a library match", async () => {
    const { repository, mediaRepository } = fixture();
    await importFull(repository, G1);
    mediaRepository.upsertMany([media(3, "/movies/orphan.mkv")]);

    expect(await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey)).toMatchObject({ confirmed: false });
  });

  it("refuses for different content, an older report time or a scan without content identity", async () => {
    const { database, repository } = fixture();
    repository.importSnapshot(REPORT, G1, "1.2.0");
    database.prepare("UPDATE quality_scan_runs SET content_key = NULL").run();
    expect(await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey)).toMatchObject({ confirmed: false });

    await importFull(repository, G2);
    expect(await repository.confirmUnchangedSnapshot(REPORT, G3, "1.2.0", "other-content")).toMatchObject({ confirmed: false });
    expect(await repository.confirmUnchangedSnapshot(REPORT, G1, "1.2.0", contentKey)).toMatchObject({ confirmed: false });
    expect(await repository.confirmUnchangedSnapshot(REPORT, G3, "1.2.0", contentKey)).toMatchObject({ confirmed: true });
  });

  it("keeps the audit card and source follow-up times as current as a written copy", async () => {
    const { database, repository } = fixture();
    await importFull(repository, G1);
    database.prepare("UPDATE quality_scan_runs SET imported_at = '2026-08-30T09:01:00.000Z', completed_at = '2026-08-30T09:02:00.000Z'").run();
    const integrations = createRuntimeIntegrations({
      database, config: { sonarrInstances: [], radarrInstances: [], tdarrUrl: null, gpuTelemetryWsUrl: null, qualityRuntimeDir: "." } as unknown as Config,
      readSecret: () => "", tdarrClient: null,
    });
    const operations = createOperationsRepository(database);
    const mediaId = (database.prepare("SELECT id FROM media_items WHERE path = '/movies/film-0.mkv'").get() as { id: number }).id;

    await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey);
    const verifiedAt = (database.prepare("SELECT imported_at AS at FROM quality_scan_runs").get() as { at: string }).at;
    expect(verifiedAt).not.toBe("2026-08-30T09:01:00.000Z");

    expect(integrations.list().find((card) => card.id === "quality-audit")?.lastSuccessAt).toBe(verifiedAt);
    expect(operations.getSourceUpgradeAssessment(mediaId)?.completedAt).toBe(verifiedAt);
  });

  it("lets retention count confirmed copies as the generations they replace", async () => {
    const { database, repository } = fixture();
    const older = [auditItem(0)];
    await repository.importSnapshotStreaming(older, "2026-08-30T08:00:00.000Z", "1.2.0", {
      scanId: qualitySnapshotIdentity(older, "2026-08-30T08:00:00.000Z", "1.2.0"),
      contentKey: qualitySnapshotContentIdentity(older, "1.2.0"),
    });
    await importFull(repository, G1);
    await pruneQualityHistory(database, 2);
    expect(count(database, "quality_scan_runs")).toBe(2);

    // With copies written, retention would now keep the latest report and its copy only.
    await repository.confirmUnchangedSnapshot(REPORT, G2, "1.2.0", contentKey);
    await pruneQualityHistory(database, 2);
    expect(database.prepare("SELECT generated_at, first_generated_at FROM quality_scan_runs").all()).toEqual([{ generated_at: G2, first_generated_at: G1 }]);
  });
});

describe("quality import controller", () => {
  it("checkpoints the WAL after a written import but not after a confirmation", async () => {
    const { database, repository } = fixture();
    let generatedAt = G1;
    const afterImportWrite = vi.fn();
    const onImported = vi.fn();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const controller = createQualityImportController({
      database,
      qualityReportStore: { warm: async () => true, readSnapshot: () => ({ items: REPORT, generatedAt, auditVersion: "1.2.0" }) } as unknown as QualityReportStore,
      qualityControlRepository: repository,
      retentionCount: 8,
      startupTimings: {},
      onImported,
      isShuttingDown: () => false,
      afterImportWrite,
    });

    expect(await controller.importQualityReport()).toBe(true);
    expect(afterImportWrite).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenLastCalledWith("changed");

    generatedAt = G2;
    expect(await controller.importQualityReport()).toBe(false);
    expect(afterImportWrite).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenLastCalledWith("confirmed");
  });

  it("keeps the statistics snapshot after a confirmation, with the confirmed report time", async () => {
    const { database, repository } = fixture();
    let generatedAt = G1;
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    // maxAge 0: every read finds the snapshot stale, as the forecast reads do after a minute.
    const statistics = createStatisticsSnapshotService(database, {
      getContext: () => ({ qualitySummary: null, sourceUpgradeCounts: {} }), maxAgeMs: 0,
    });
    cleanup.push(() => { void statistics.close(); });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    let runs = 0;
    database.function("count_statistics_run", () => { runs += 1; return 0; });
    database.exec(`CREATE TEMP TRIGGER count_statistics_updates AFTER UPDATE ON statistics_cache BEGIN SELECT count_statistics_run(); END;
      CREATE TEMP TRIGGER count_statistics_inserts AFTER INSERT ON statistics_cache BEGIN SELECT count_statistics_run(); END;`);
    const controller = createQualityImportController({
      database,
      qualityReportStore: { warm: async () => true, readSnapshot: () => ({ items: REPORT, generatedAt, auditVersion: "1.2.0" }) } as unknown as QualityReportStore,
      qualityControlRepository: repository,
      retentionCount: 8,
      startupTimings: {},
      onImported: (kind) => { if (kind === "confirmed") statistics.refreshIfChanged(); else statistics.refresh(); },
      isShuttingDown: () => false,
    });

    await settle();
    expect(await controller.importQualityReport()).toBe(true);
    await settle();
    const afterImport = runs;
    expect(statistics.get().assessment.generatedAt).toBe(G1);
    await settle();
    expect(runs).toBe(afterImport);

    // The report includes an unlinked item, so the confirmation also moves an assessment's created_at.
    generatedAt = G2;
    expect(await controller.importQualityReport()).toBe(false);
    await settle();
    statistics.get();
    await settle();
    expect(runs).toBe(afterImport);

    const { generatedAt: _shown, cache: _cache, ...shown } = statistics.get();
    const { generatedAt: _fresh, ...fresh } = createStatisticsService(database).get();
    expect(shown).toEqual(fresh);
    expect(shown.assessment.generatedAt).toBe(G2);
  });
});
