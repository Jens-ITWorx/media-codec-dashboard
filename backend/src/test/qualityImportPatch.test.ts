import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { qualitySnapshotContentIdentity, qualitySnapshotIdentity } from "../domain/qualitySnapshotIdentity";
import { normalizeVolatileProbeText } from "../domain/volatileProbeText";
import { createQualityImportController } from "../qualityImportController";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createMediaTimelineReader } from "../repositories/mediaTimeline";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { normalizeItem } from "../services/qualityReportDecisionModel";
import { pruneQualityHistory } from "../services/qualityRetentionService";
import { createStatisticsService } from "../services/statisticsService";
import type { QualityAuditItem, QualityReportStore } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanup.length > 0) cleanup.pop()?.();
});

const READY_DECISION = { code: "ready-for-av1", label: "Klaar", summary: "Geslaagd", nextAction: "Pilot", tone: "ready" } as const;
const PRESENT_DECISION = { code: "av1-present", label: "AV1", summary: "Al AV1", nextAction: "Niets", tone: "calm" } as const;
const ACCEPTED_SOURCE = { code: "accepted", label: "Bron aanvaard", summary: "Geen alarm", tone: "calm" } as const;
const READY_CODEC = { code: "ready-for-av1", label: "Klaar", summary: "Analyseren", tone: "ready" } as const;

const G0 = "2026-08-30T08:30:00.000Z";
const G1 = "2026-08-30T09:00:00.000Z";
const G2 = "2026-08-30T10:00:00.000Z";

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

// Five linked films plus one report item the library does not know yet.
const REPORT = [auditItem(0), auditItem(1), auditItem(2), auditItem(3), auditItem(4), auditItem(5, "/movies/orphan.mkv")];
// Tdarr converted film 1; film 4 left the library; film 6 is new.
const CHANGED = [
  auditItem(0),
  { ...auditItem(1), codec: "av1", sourceFingerprint: "converted-1", decision: PRESENT_DECISION, recommendation: "Klaar" },
  auditItem(2), auditItem(3), auditItem(5, "/movies/orphan.mkv"), auditItem(6),
] as QualityAuditItem[];

function fixture() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany([0, 1, 2, 3, 4, 6].map((index) => media(index)));
  const repository = createQualityControlRepository(database);
  cleanup.push(() => database.close());
  return { database, repository, mediaRepository: createMediaRepository(database) };
}
type Fixture = ReturnType<typeof fixture>;

async function importFull(fx: Fixture, items: QualityAuditItem[], generatedAt: string) {
  return fx.repository.importSnapshotStreaming(items, generatedAt, "1.2.0", {
    scanId: qualitySnapshotIdentity(items, generatedAt, "1.2.0"),
    contentKey: qualitySnapshotContentIdentity(items, "1.2.0"),
  });
}

async function patch(fx: Fixture, items: QualityAuditItem[], generatedAt: string, options?: { maxChangedRows?: number; chunkSize?: number; onYield?: () => void }) {
  return fx.repository.patchLatestSnapshot(items, generatedAt, "1.2.0", qualitySnapshotContentIdentity(items, "1.2.0"), options);
}

const count = (database: DatabaseConnection, table: string) =>
  (database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;

function mediaId(fx: Fixture, path: string): number {
  return (fx.database.prepare("SELECT id FROM media_items WHERE path = ?").get(path) as { id: number }).id;
}

function observable(fx: Fixture) {
  fx.repository.invalidateWorkflowCache();
  const mediaIds = (fx.database.prepare("SELECT id FROM media_items ORDER BY id").all() as Array<{ id: number }>).map((row) => row.id);
  // A file that left the report keeps an assessment only in older written
  // scans. The source-upgrade follow-up never uses it without a current
  // report item, so only files in the current report are compared here.
  const reportedMediaIds = (fx.database.prepare(`SELECT m.id FROM media_items m WHERE EXISTS (
    SELECT 1 FROM quality_assessments qa WHERE qa.path = m.path COLLATE NOCASE AND qa.scan_run_id = (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1))
    ORDER BY m.id`).all() as Array<{ id: number }>).map((row) => row.id);
  const workspace = fx.repository.getWorkspace();
  const sourceUpgrade = reportedMediaIds.map((id) => {
    const assessment = createOperationsRepository(fx.database).getSourceUpgradeAssessment(id);
    if (!assessment) return null;
    // completedAt is the wall-clock time each import finished.
    const { completedAt: _completedAt, ...rest } = assessment;
    return rest;
  });
  const latestRows = fx.database.prepare(`
    SELECT report_item_id, media_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
      action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, source_size_bytes,
      source_mtime_ns, source_fingerprint, decision_code, source_disposition_code, source_reason_code,
      source_imported_at, playback_status
    FROM quality_assessments
    WHERE scan_run_id = (SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1)
    ORDER BY report_item_id
  `).all();
  return {
    workflow: fx.repository.listWorkflow(),
    byMedia: fx.repository.getItemsByMediaIds(mediaIds),
    evidence: fx.repository.getLibraryFilterEvidence(),
    evidenceGeneratedAt: workspace.summary.evidenceGeneratedAt,
    states: workspace.summary.states,
    statistics: createStatisticsService(fx.database).get().assessment,
    sourceUpgrade,
    latestRows,
  };
}

describe("volatile ffmpeg text", () => {
  it("replaces context pointers with a stable token and keeps the message", () => {
    const first = "[matroska,webm @ 0x55beb916f8c0] Invalid EBML number, size 0x1a45";
    const second = "[matroska,webm @ 0x7f12aa000c40] Invalid EBML number, size 0x1a45";
    expect(normalizeVolatileProbeText(first)).toBe("[matroska,webm @ 0x…] Invalid EBML number, size 0x1a45");
    expect(normalizeVolatileProbeText(second)).toBe(normalizeVolatileProbeText(first));
    expect(normalizeVolatileProbeText("buffer at 0x55beb916f8c0 freed")).toBe("buffer at 0x… freed");
    // Stable short hex values such as codec tags stay as they are.
    expect(normalizeVolatileProbeText("codec tag 0x31637661")).toBe("codec tag 0x31637661");
    expect(normalizeVolatileProbeText(normalizeVolatileProbeText(first))).toBe(normalizeVolatileProbeText(first));
  });

  it("gives reports that differ only in pointers the same identity and stored text", async () => {
    const raw = (pointer: string) => normalizeItem({
      path: "/movies/broken.mkv", codec: "unknown", probe_error: `[h264 @ ${pointer}] error while decoding`,
      reasons: `[mov,mp4 @ ${pointer}] moov atom not found`,
    })!;
    const a = raw("0x55beb916f8c0");
    const b = raw("0x5600aabbccdd");
    expect(a.probeError).toBe("[h264 @ 0x…] error while decoding");
    expect(a.reasons).toBe("[mov,mp4 @ 0x…] moov atom not found");
    expect(qualitySnapshotContentIdentity([a], "1.2.0")).toBe(qualitySnapshotContentIdentity([b], "1.2.0"));
    // Items built elsewhere are normalised at the identity and the write too.
    const direct = (pointer: string) => ({ ...auditItem(0), probeError: `[aac @ ${pointer}] bad frame` });
    expect(qualitySnapshotContentIdentity([direct("0x55beb916f8c0")], "1.2.0")).toBe(qualitySnapshotContentIdentity([direct("0x7f0011223344")], "1.2.0"));
    const fx = fixture();
    await importFull(fx, [direct("0x55beb916f8c0")], G1);
    expect(fx.database.prepare("SELECT probe_error FROM quality_assessments").get()).toEqual({ probe_error: "[aac @ 0x…] bad frame" });
  });
});

describe("patching the latest quality scan in place", () => {
  it("writes only the changed rows into the latest scan", async () => {
    const fx = fixture();
    await importFull(fx, REPORT, G1);
    const before = fx.database.prepare("SELECT id, report_item_id FROM quality_assessments ORDER BY id").all() as Array<{ id: number; report_item_id: string }>;

    const result = await patch(fx, CHANGED, G2, { maxChangedRows: 10 });

    // film 1 replaced (delete + insert), film 4 removed, film 6 added.
    expect(result).toMatchObject({ patched: true, changedRows: 4 });
    expect(count(fx.database, "quality_scan_runs")).toBe(1);
    expect(count(fx.database, "quality_assessments")).toBe(CHANGED.length);
    const after = new Map((fx.database.prepare("SELECT id, report_item_id FROM quality_assessments").all() as Array<{ id: number; report_item_id: string }>).map((row) => [row.report_item_id, row.id]));
    for (const row of before.filter((candidate) => [0, 2, 3, 5].some((index) => candidate.report_item_id === auditItem(index).id))) {
      expect(after.get(row.report_item_id)).toBe(row.id);
    }
    const scan = fx.database.prepare("SELECT generated_at, first_generated_at, item_count, verified_count, content_key, completed_at FROM quality_scan_runs").get() as Record<string, unknown>;
    expect(scan).toMatchObject({
      generated_at: G2, first_generated_at: G1, item_count: CHANGED.length, verified_count: 1,
      content_key: qualitySnapshotContentIdentity(CHANGED, "1.2.0"),
    });
    expect(scan.completed_at).not.toBeNull();
    expect(fx.database.prepare("SELECT recorded_at FROM quality_assessments WHERE report_item_id = ?").get(auditItem(1).id)).toEqual({ recorded_at: G2 });
    expect(fx.database.prepare("SELECT recorded_at FROM quality_assessments WHERE report_item_id = ?").get(auditItem(0).id)).toEqual({ recorded_at: null });
  });

  it("is observably identical to importing the changed report in full", async () => {
    const written = fixture();
    const patched = fixture();
    for (const fx of [written, patched]) await importFull(fx, REPORT, G1);
    await importFull(written, CHANGED, G2);
    expect(await patch(patched, CHANGED, G2, { maxChangedRows: 10 })).toMatchObject({ patched: true });
    expect(observable(patched)).toEqual(observable(written));
    expect(observable(patched).evidenceGeneratedAt).toBe(G2);

    // A later library import dated between both report times must judge the
    // kept rows exactly as freshly written copies.
    for (const fx of [written, patched]) {
      fx.mediaRepository.upsertMany([media(5, "/movies/orphan.mkv", "2026-08-30T09:30:00.000Z"), media(2, "/movies/film-2.mkv", "2026-08-30T10:30:00.000Z")]);
    }
    expect(observable(patched)).toEqual(observable(written));
  });

  it("keeps the media timeline of a changed file like written copies while older scans are retained", async () => {
    const written = fixture();
    const patched = fixture();
    for (const fx of [written, patched]) {
      await importFull(fx, REPORT, G0);
      await importFull(fx, REPORT, G1);
    }
    await importFull(written, CHANGED, G2);
    await patch(patched, CHANGED, G2, { maxChangedRows: 10 });
    const auditEvents = (fx: Fixture, path: string) => createMediaTimelineReader(fx.database).timeline(mediaId(fx, path))!.events.filter((event) => event.stage === "audit");
    for (const path of ["/movies/film-0.mkv", "/movies/film-1.mkv", "/movies/film-6.mkv"]) {
      expect(auditEvents(patched, path)).toEqual(auditEvents(written, path));
    }
    expect(auditEvents(patched, "/movies/film-1.mkv").map((event) => event.at)).toEqual([G0, G2]);
  });

  it("lets retention count the patched scan as the generation it replaces", async () => {
    const fx = fixture();
    await importFull(fx, REPORT, G0);
    await importFull(fx, REPORT.slice(0, 5), G1);
    await pruneQualityHistory(fx.database, 2);
    expect(count(fx.database, "quality_scan_runs")).toBe(2);
    await patch(fx, CHANGED.slice(0, 5), G2, { maxChangedRows: 10 });
    await pruneQualityHistory(fx.database, 2);
    expect(fx.database.prepare("SELECT generated_at, first_generated_at FROM quality_scan_runs").all()).toEqual([{ generated_at: G2, first_generated_at: G1 }]);
  });

  it("refuses too many changes, an older report, another audit version or a library change", async () => {
    const fx = fixture();
    await importFull(fx, REPORT, G1);
    const unchanged = () => fx.database.prepare("SELECT generated_at, verified_count FROM quality_scan_runs").get();

    expect(await patch(fx, CHANGED, G2, { maxChangedRows: 3 })).toMatchObject({ patched: false });
    expect(await patch(fx, CHANGED, G0, { maxChangedRows: 10 })).toMatchObject({ patched: false });
    expect(await fx.repository.patchLatestSnapshot(CHANGED, G2, "1.3.0", qualitySnapshotContentIdentity(CHANGED, "1.3.0"), { maxChangedRows: 10 })).toMatchObject({ patched: false });
    let yields = 0;
    expect(await patch(fx, CHANGED, G2, {
      maxChangedRows: 10,
      chunkSize: 1,
      onYield: () => {
        yields += 1;
        if (yields === 2) fx.database.prepare("UPDATE media_items SET last_imported_at = '2026-08-30T09:30:00.000Z' WHERE path = '/movies/film-0.mkv'").run();
      },
    })).toMatchObject({ patched: false });
    expect(unchanged()).toEqual({ generated_at: G1, verified_count: 0 });
    expect(count(fx.database, "quality_assessments")).toBe(REPORT.length);
  });

  it("rewrites a kept row the staleness rule would judge differently", async () => {
    const written = fixture();
    const patched = fixture();
    for (const fx of [written, patched]) {
      await importFull(fx, REPORT, G1);
      // A library import between both report times: a fresh copy is current, the stored row is not.
      fx.database.prepare("UPDATE media_items SET last_imported_at = '2026-08-30T09:30:00.000Z' WHERE path = '/movies/film-2.mkv'").run();
    }
    await importFull(written, CHANGED, G2);
    expect(await patch(patched, CHANGED, G2, { maxChangedRows: 10 })).toMatchObject({ patched: true, changedRows: 6 });
    expect(observable(patched)).toEqual(observable(written));
  });
});

describe("quality import controller with patches", () => {
  it("patches a small change, signals new work and checkpoints", async () => {
    const fx = fixture();
    let items = REPORT;
    let generatedAt = G1;
    const afterImportWrite = vi.fn();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const controller = createQualityImportController({
      database: fx.database,
      qualityReportStore: { warm: async () => true, readSnapshot: () => ({ items, generatedAt, auditVersion: "1.2.0" }) } as unknown as QualityReportStore,
      qualityControlRepository: fx.repository,
      retentionCount: 8,
      startupTimings: {},
      onImported: () => undefined,
      isShuttingDown: () => false,
      afterImportWrite,
    });

    // 100 items: one changed row stays within the 2% bound.
    items = Array.from({ length: 100 }, (_, index) => auditItem(index));
    expect(await controller.importQualityReport()).toBe(true);
    items = items.map((item, index) => index === 7 ? { ...item, codec: "av1", sourceFingerprint: "converted-7" } : item);
    generatedAt = G2;
    expect(await controller.importQualityReport()).toBe(true);
    expect(afterImportWrite).toHaveBeenCalledTimes(2);
    expect(count(fx.database, "quality_scan_runs")).toBe(1);
    expect(fx.database.prepare("SELECT generated_at, verified_count FROM quality_scan_runs").get()).toEqual({ generated_at: G2, verified_count: 1 });
    expect(fx.database.prepare("SELECT codec FROM quality_assessments WHERE report_item_id = ?").get(auditItem(7).id)).toEqual({ codec: "av1" });
  });
});
