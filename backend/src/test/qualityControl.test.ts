import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../app";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { mapMediaPath } from "../domain/pathMappings";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createQualityControlRouter, createTdarrPreservationHistoryHandler, createTdarrQualityResultHandler } from "../routes/qualityControl";
import { mediaDecision, sourceDisposition } from "../services/qualityReportDecisionModel";
import { createQualityReportStore, type Av1Health } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];
const READY_DECISION = {
  code: "ready-for-av1",
  label: "Klaar voor automatische Tdarr-analyse",
  summary: "Broncontrole geslaagd",
  nextAction: "Opnemen in een gecontroleerde pilot",
  tone: "ready",
} as const;
const ACCEPTED_SOURCE = { code: "accepted", label: "Bron aanvaard", summary: "Geen bronalarm", tone: "calm" } as const;
const READY_CODEC = { code: "ready-for-av1", label: "Klaar voor AV1-analyse", summary: "Tdarr mag analyseren", tone: "ready" } as const;
const NOT_AV1_HEALTH: Av1Health = { status: "not-av1", mode: "not-applicable", label: "Niet van toepassing", summary: "Alleen voor AV1", confidence: "none", risk: 0, reasons: [], cohort: null, cohortSize: 0, densityPercentile: null, metric: null, metricScore: null, evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null };

afterEach(() => {
  vi.useRealTimers();
  while (cleanup.length > 0) cleanup.pop()?.();
});

function createFixture(redownloadPriority = 62) {
  const directory = mkdtempSync(join(tmpdir(), "media-quality-control-"));
  const reportPath = join(directory, "quality.json");
  writeFileSync(reportPath, JSON.stringify([{
    audit_version: "1.2.0",
    path: "/movies/source.mkv",
    name: "Source.mkv",
    codec: "hevc",
    width: 3840,
    height: 2160,
    hdr_type: "HDR10",
    source_tier: "REMUX",
    quality_score: 68,
    redownload_priority: redownloadPriority,
    priority_label: redownloadPriority >= 60 ? "HOOG" : "GEEN",
    source_confidence: redownloadPriority >= 60 ? "low" : "high",
    recommendation: "Compare a better source",
    reasons: "Suspicious density",
  }]), "utf8");
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany([{
    source: "radarr",
    mediaType: "movie",
    title: "Source",
    secondaryTitle: null,
    codecRaw: "HEVC",
    codecNormalized: "h265",
    status: "non-av1",
    resolution: "2160p",
    sizeBytes: 42_000_000_000,
    path: "/movies/source.mkv",
    qualityProfile: "Remux-2160p",
    externalMediaId: "42",
    updatedAt: "2026-08-25T12:00:00.000Z",
    lastImportedAt: "2026-08-25T12:00:00.000Z",
  }]);
  const repository = createQualityControlRepository(database);
  const store = createQualityReportStore(reportPath);
  const app = createApp({
    health: { status: "ready" },
    qualityControlRepository: repository,
    qualityReportStore: store,
    handleTdarrQualityResult: createTdarrQualityResultHandler(repository),
    handleTdarrPreservationHistory: createTdarrPreservationHistoryHandler(repository),
    security: { webhookSharedSecret: "quality-secret" },
  });
  cleanup.push(() => database.close(), () => rmSync(directory, { recursive: true, force: true }));
  return { app, database, repository, store, reportPath };
}

describe("quality-control lifecycle", () => {
  it("limits processing outcomes to current paths while retaining aliases, recency ties, and orphans", () => {
    const { repository, database } = createFixture();
    const media = createMediaRepository(database);
    media.upsertMany([
      {
        source: "sonarr", mediaType: "episode", title: "Earlier alias", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 43_000_000_000, path: "/Movies/source.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "alias-earlier", updatedAt: "2026-08-26T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
      },
      {
        source: "sonarr", mediaType: "episode", title: "Current alias by id tie-break", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 44_000_000_000, path: "/MOVIES/source.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "alias-current", updatedAt: "2026-08-26T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
      },
      {
        source: "radarr", mediaType: "movie", title: "Unrelated newer media", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 44_000_000_000, path: "/unrelated/newer.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "unrelated-newer", updatedAt: "2099-01-01T00:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
      },
    ]);

    expect(repository.listProcessingOutcomes()).toEqual([]);
    repository.recordTranscodeResult({
      externalRunId: "alias-current-run", sourcePath: "/movies/source.mkv", state: "completed",
      sourceSizeBytes: 44_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z", outputSizeBytes: 20_000_000_000,
    });
    repository.recordTranscodeResult({
      externalRunId: "orphan-run", sourcePath: "/missing/orphan.mkv", state: "failed", error: "No media row",
    });

    expect(repository.listProcessingOutcomes()
      .map(({ sourcePath, externalRunId }) => ({ sourcePath, externalRunId }))
      .sort((left, right) => left.sourcePath.localeCompare(right.sourcePath))).toEqual([
      { sourcePath: "/missing/orphan.mkv", externalRunId: "orphan-run" },
      { sourcePath: "/movies/source.mkv", externalRunId: "alias-current-run" },
    ]);
  });

  it("does not borrow older processing outcomes after current size or import-generation changes", () => {
    const { repository, database } = createFixture();
    createMediaRepository(database).upsertMany([
      {
        source: "radarr", mediaType: "movie", title: "Output generation", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 42_000_000_000, path: "/movies/output-generation.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "output-generation", updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
      },
      {
        source: "radarr", mediaType: "movie", title: "Import generation", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 77_000_000_000, path: "/movies/import-generation.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "import-generation", updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
      },
    ]);
    repository.recordTranscodeResult({
      externalRunId: "stale-source-old-valid", sourcePath: "/movies/source.mkv", state: "completed",
      sourceSizeBytes: 55_000_000_000, sourceImportedAt: "2026-08-26T12:00:00.000Z",
    });
    repository.recordTranscodeResult({
      externalRunId: "stale-source-current", sourcePath: "/movies/source.mkv", state: "completed",
      sourceSizeBytes: 42_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
    });
    repository.recordTranscodeResult({
      externalRunId: "stale-output-old-valid", sourcePath: "/movies/output-generation.mkv", state: "completed",
      outputSizeBytes: 55_000_000_000, sourceImportedAt: "2026-08-26T12:00:00.000Z",
    });
    repository.recordTranscodeResult({
      externalRunId: "stale-output-current", sourcePath: "/movies/output-generation.mkv", state: "completed",
      outputSizeBytes: 12_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
    });
    repository.recordTranscodeResult({
      externalRunId: "stale-import-old-valid", sourcePath: "/movies/import-generation.mkv", state: "completed",
      sourceImportedAt: "2026-08-26T12:00:00.000Z",
    });
    repository.recordTranscodeResult({
      externalRunId: "stale-import-current", sourcePath: "/movies/import-generation.mkv", state: "completed",
      sourceImportedAt: "2026-08-25T12:00:00.000Z",
    });
    database.exec(`
      UPDATE transcode_runs SET created_at = '2026-10-18T00:00:00.000Z', updated_at = '2026-10-18T00:00:00.000Z'
      WHERE external_run_id IN ('stale-source-old-valid', 'stale-output-old-valid', 'stale-import-old-valid');
      UPDATE transcode_runs SET created_at = '2026-10-18T00:00:01.000Z', updated_at = '2026-10-18T00:00:01.000Z'
      WHERE external_run_id IN ('stale-source-current', 'stale-output-current', 'stale-import-current');
      UPDATE media_items SET size_bytes = 55_000_000_000, last_imported_at = '2026-08-26T12:00:00.000Z'
      WHERE path = '/movies/source.mkv';
      UPDATE media_items SET size_bytes = 55_000_000_000, last_imported_at = '2026-08-26T12:00:00.000Z'
      WHERE path = '/movies/output-generation.mkv';
      UPDATE media_items SET last_imported_at = '2026-08-26T12:00:00.000Z'
      WHERE path = '/movies/import-generation.mkv';
    `);

    expect(repository.listProcessingOutcomes()).toEqual([]);
  });

  it("requires the exact latest failed run and fresh approved evidence for explicit recovery", () => {
    const { repository, database, store } = createFixture(0);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    const id = (database.prepare("SELECT id FROM media_items LIMIT 1").get() as { id: number }).id;
    repository.recordTranscodeResult({ externalRunId: "technical-failure", sourcePath: "/movies/source.mkv", state: "failed", sourceSizeBytes: 42_000_000_000 });
    expect(repository.getOperatorRecoveryEligibility(id, "technical-failure")).toBe(true);
    expect(repository.getConversionEligibility(id).eligible).toBe(false);
    expect(repository.getOperatorRecoveryEligibility(id, "other-run")).toBe(false);
    database.prepare("UPDATE transcode_runs SET preservation_reason='dynamic-hdr-protected'").run();
    expect(repository.getOperatorRecoveryEligibility(id, "technical-failure")).toBe(false);
    database.prepare("UPDATE transcode_runs SET preservation_reason=NULL").run();
    repository.recordTranscodeResult({ externalRunId: "active", sourcePath: "/movies/source.mkv", state: "queued", sourceSizeBytes: 42_000_000_000 });
    // An active job may not be hidden by a same-timestamp lexical tie.
    database.prepare("UPDATE transcode_runs SET created_at='2026-10-03',updated_at='2026-10-03'").run();
    expect(repository.getOperatorRecoveryEligibility(id, "technical-failure")).toBe(false);
    database.prepare("DELETE FROM transcode_runs WHERE external_run_id='active'").run();
    database.prepare("UPDATE media_items SET last_imported_at='new-generation'").run();
    expect(repository.getOperatorRecoveryEligibility(id, "technical-failure")).toBe(false);
  });
  it("projects library quality evidence only for the requested current assessment and run owner", () => {
    const { repository, database, reportPath, store } = createFixture(0);
    writeFileSync(reportPath, JSON.stringify([{
      audit_version: "1.2.0", path: "/movies/source.mkv", name: "Source.mkv", codec: "hevc",
      width: 3840, height: 2160, hdr_type: "HDR10", source_tier: "REMUX", size_bytes: 42_000_000_000,
      quality_score: 68, redownload_priority: 0, priority_label: "GEEN", source_confidence: "high",
      recommendation: "Keep", reasons: "Trusted source",
    }]), "utf8");
    const media = createMediaRepository(database);
    const assessedId = (database.prepare("SELECT id FROM media_items LIMIT 1").get() as { id: number }).id;
    media.upsertMany([{
      source: "radarr", mediaType: "movie", title: "Source alias", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
      sizeBytes: 42_000_000_000, path: "/Movies/Source.mkv", qualityProfile: "Remux-2160p",
      externalMediaId: "alias", updatedAt: "2026-08-25T12:01:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const ownerId = (database.prepare("SELECT id FROM media_items WHERE external_media_id = 'alias'").get() as { id: number }).id;
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({
      externalRunId: "owner-queued-run", mediaId: ownerId, sourcePath: "/movies/source.mkv", state: "queued",
      sourceSizeBytes: 42_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
    });

    const exact = repository.getLibraryQualityEvidence([assessedId, ownerId]);
    expect(exact).toHaveLength(2);
    expect(exact.find((item) => item.mediaId === assessedId)?.qualityEvidence).toMatchObject({
      reportItemId: null, source: { codec: null, hdr: null }, decision: { label: null }, playbackStatus: null, attempt: null,
    });
    expect(exact.find((item) => item.mediaId === ownerId)?.qualityEvidence).toMatchObject({
      reportItemId: expect.any(String), source: { codec: "hevc", hdr: "HDR10", sizeBytes: 42_000_000_000 },
      decision: { label: "Klaar voor automatische Tdarr-analyse", reason: "Keep", evidenceLevel: "gemeten" },
      attempt: { id: "owner-queued-run", current: true, state: "queued" },
    });

    database.prepare("UPDATE media_items SET size_bytes = 43_000_000_000 WHERE id = ?").run(ownerId);
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      reportItemId: null, source: { codec: null }, attempt: null,
    });
    database.prepare("UPDATE media_items SET size_bytes = 42_000_000_000 WHERE id = ?").run(ownerId);

    repository.recordTranscodeResult({
      externalRunId: "current-completed-output", mediaId: ownerId, sourcePath: "/movies/source.mkv", state: "completed",
      sourceSizeBytes: 42_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
      outputPath: "/Movies/Source.mkv", outputSizeBytes: 42_000_000_000,
      outputGenerationKey: "verified-output-generation", completedAt: "2026-08-25T12:05:00.000Z",
    });
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence.attempt).toMatchObject({
      id: "current-completed-output", current: true, state: "completed",
    });
    database.prepare("UPDATE quality_assessments SET source_reason_code = 'source-risk-40-59', deep_analyzed = 1").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence.decision.evidenceLevel).toBe("heuristisch");
    database.prepare("UPDATE quality_assessments SET source_reason_code = 'playback-dolby-vision-only', playback_status = 'dolby-vision-only', hdr_type = 'unknown'").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      source: { hdr: "Dolby Vision" }, playbackStatus: "dolby-vision-only", decision: { evidenceLevel: "profiel" },
    });
    repository.recordTranscodeResult({
      externalRunId: "wrong-output-path", mediaId: ownerId, sourcePath: "/movies/source.mkv", state: "completed",
      sourceSizeBytes: 42_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
      outputPath: "/other/source.mkv", outputSizeBytes: 42_000_000_000,
      outputGenerationKey: "different-output-generation", completedAt: "2026-08-25T12:06:00.000Z",
    });
    database.prepare("UPDATE transcode_runs SET created_at = '2099-01-01T00:00:00.000Z', updated_at = '2099-01-01T00:00:00.000Z' WHERE external_run_id = 'wrong-output-path'").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence.attempt).toBeNull();

    database.prepare("UPDATE media_items SET last_imported_at = '2099-08-25T12:00:00.000Z' WHERE id = ?").run(ownerId);
    database.prepare("UPDATE quality_assessments SET source_imported_at = '2099-08-25T12:00:00.000Z'").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      reportItemId: null, source: { codec: null, hdr: null }, decision: { label: null }, playbackStatus: null, attempt: null,
    });

    database.prepare("UPDATE media_items SET last_imported_at = 'invalid-timestamp' WHERE id = ?").run(ownerId);
    database.prepare("UPDATE quality_assessments SET source_imported_at = 'invalid-timestamp'").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      reportItemId: null, source: { codec: null }, attempt: null,
    });
    database.prepare("UPDATE media_items SET size_bytes = 0, last_imported_at = '2026-08-25T12:00:00.000Z' WHERE id = ?").run(ownerId);
    database.prepare("UPDATE quality_assessments SET source_size_bytes = 0, source_imported_at = '2026-08-25T12:00:00.000Z'").run();
    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      reportItemId: null, source: { codec: null }, decision: { evidenceLevel: "onbekend" },
    });
    expect(repository.getLibraryQualityEvidence([assessedId])).toHaveLength(1);
    expect(() => repository.getLibraryQualityEvidence(Array.from({ length: 251 }, (_, index) => index + 10_000))).toThrow(/limited to 250/);
  });
  it("invalidates exact-owner evidence when another alias reports a later import of the same path", () => {
    const { repository, database, store } = createFixture(0);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    const ownerId = (database.prepare("SELECT id FROM media_items LIMIT 1").get() as { id: number }).id;
    repository.recordTranscodeResult({
      externalRunId: "old-owner-run", mediaId: ownerId, sourcePath: "/movies/source.mkv", state: "queued",
      sourceSizeBytes: 42_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z",
    });
    createMediaRepository(database).upsertMany([{
      source: "sonarr", mediaType: "episode", title: "Later alias import", secondaryTitle: "S01E01",
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
      sizeBytes: 42_000_000_000, path: "/MOVIES/source.mkv", qualityProfile: "WEB-DL",
      externalMediaId: "later-alias", updatedAt: "2099-01-02T00:00:00.000Z", lastImportedAt: "2099-01-02T00:00:00.000Z",
    }]);

    expect(repository.getLibraryQualityEvidence([ownerId])[0]?.qualityEvidence).toMatchObject({
      reportItemId: null,
      source: { codec: null, hdr: null },
      decision: { label: null },
      playbackStatus: null,
      attempt: null,
    });
  });
  it("keeps measured playback blocks through report import, SQL workspace and retry admission", () => {
    for (const [profile, compatibilityId, expectedDecision, expectedSource] of [[5, 0, "replace-source", "replace-required"], [8, 6, "manual-review", "invalid"]] as const) {
      const { repository, reportPath } = createFixture(0);
      writeFileSync(reportPath, JSON.stringify([{ path: "/movies/source.mkv", codec: "hevc", bit_depth: 10, size_bytes: 42_000_000_000, source_confidence: "high", redownload_priority: 0, playback_metadata_version: 1, dolby_vision: true, dovi_profile: profile, dovi_bl_signal_compatibility_id: compatibilityId, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, color_transfer: "smpte2084", color_primaries: "bt2020" }]));
      const snapshot = createQualityReportStore(reportPath).readSnapshot()!;
      repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
      const item = repository.listWorkflow()[0];
      expect(item.workflowState).toBe("source-review");
      expect(repository.getItemsByMediaIds([item.mediaId!])).toMatchObject([{
        mediaId: item.mediaId,
        workflowState: "source-review",
      }]);
      expect(repository.getConversionEligibility(item.mediaId!)).toMatchObject({ eligible: false, state: "source-review" });
      const workspace = repository.getWorkspace();
      expect(workspace.summary.decisions[expectedDecision]).toBe(1);
      expect(workspace.summary.sourceDispositions[expectedSource]).toBe(1);
      expect(workspace.automationReady).toHaveLength(0);
      repository.recordTranscodeResult({ externalRunId: "playback-test", sourcePath: item.path, state: "failed", error: "Quality below target" });
      expect(repository.getQualityRetryEligibility(item.mediaId!)).toBe(false);
      expect(repository.getWorkspace().summary.decisions[expectedDecision]).toBe(1);
      repository.recordTranscodeResult({ externalRunId: "playback-test", sourcePath: item.path, state: "failed", preservationReason: "dynamic-hdr-protected", policyVersion: "adaptive-av1-v2", error: "Bewust behouden: HDR" });
      expect(repository.getConversionEligibility(item.mediaId!).eligible).toBe(false);
      expect(repository.getOperatorReassessmentEligibility(item.mediaId!, "playback-test")).toBe(false);
      expect(repository.getWorkspace().automationReady).toHaveLength(0);
    }
  });

  it("gives every file the same decision in the workspace as in the quality report", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-one-decision-rule-"));
    const database = createDatabaseConnection(":memory:");
    cleanup.push(() => database.close(), () => rmSync(directory, { recursive: true, force: true }));
    runMigrations(database);
    const deepSamples = (block: number, blur: number) => ({ deep_analyzed: true, block_mean: block, blur_mean: blur });
    const cases = [
      { name: "av1-quiet", codec: "av1", priority: 10, expected: ["av1-present", "accepted"] },
      { name: "av1-optional-zone", codec: "av1", priority: 45, expected: ["source-upgrade-optional", "upgrade-optional"] },
      { name: "av1-suspect-samples", codec: "av1", priority: 10, extra: deepSamples(1.2, 5), expected: ["source-upgrade-optional", "upgrade-optional"] },
      { name: "av1-suspect-samples-high-risk", codec: "av1", priority: 72, extra: deepSamples(1.2, 5), expected: ["replace-source", "replace-required"] },
      { name: "av1-high-risk", codec: "av1", priority: 72, expected: ["replace-source", "replace-required"] },
      { name: "hevc-ready", codec: "hevc", priority: 10, expected: ["ready-for-av1", "accepted"] },
      { name: "hevc-between", codec: "hevc", priority: 55, expected: ["manual-review", "upgrade-optional"] },
      { name: "hevc-high-risk", codec: "hevc", priority: 72, expected: ["replace-source", "replace-required"] },
      { name: "hevc-low-confidence", codec: "hevc", priority: 10, extra: { source_confidence: "low" }, expected: ["manual-review", "invalid"] },
      { name: "hevc-kept-weak-tier", codec: "hevc", priority: 10, extra: { source_tier: "HDTV" }, kept: true, expected: ["source-upgrade-optional", "upgrade-optional"] },
      { name: "hevc-kept", codec: "hevc", priority: 10, kept: true, expected: ["retained", "accepted"] },
      // The conversion was measured against its own source; thin metadata of the output no longer decides.
      { name: "av1-verified-low-confidence", codec: "av1", priority: 10, extra: { source_confidence: "low" }, verified: true, expected: ["av1-verified", "accepted"] },
    ];
    const pathOf = (name: string) => `/movies/${name}.mkv`;
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify(cases.map(({ name, codec, priority, extra }) => ({
      audit_version: "1.2.0", path: pathOf(name), name: `${name}.mkv`, codec, width: 1920, height: 1080, hdr_type: "SDR", size_bytes: 5_000_000_000,
      source_tier: "BluRay", quality_score: 80, redownload_priority: priority, priority_label: "GEEN", source_confidence: "high", recommendation: "", reasons: "", ...extra,
    }))));
    createMediaRepository(database).upsertMany(cases.map(({ name, codec }) => ({
      source: "radarr" as const, mediaType: "movie" as const, title: name, secondaryTitle: null, codecRaw: codec, codecNormalized: codec === "av1" ? "av1" as const : "h265" as const,
      status: codec === "av1" ? "av1" as const : "non-av1" as const, resolution: "1080p", sizeBytes: 5_000_000_000, path: pathOf(name), qualityProfile: "HD", externalMediaId: name,
      updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    })));
    const repository = createQualityControlRepository(database);
    const store = createQualityReportStore(reportPath, { getProcessingOutcomes: () => repository.listProcessingOutcomes() });
    for (const { name, kept } of cases) if (kept) repository.recordTranscodeResult({
      externalRunId: `kept-${name}`, sourcePath: pathOf(name), state: "failed", preservationReason: "quality-size-tradeoff", policyVersion: "adaptive-av1-v2",
      sourceSizeBytes: 5_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z", completedAt: "2026-08-26T12:00:00.000Z", error: "Bewust behouden: geen winst",
    });
    for (const { name, verified } of cases) if (verified) repository.recordTranscodeResult({
      externalRunId: `verified-${name}`, sourcePath: pathOf(name), state: "completed", policyVersion: "adaptive-av1-v2", outputCodec: "av1",
      sourceSizeBytes: 9_000_000_000, outputSizeBytes: 5_000_000_000, sourceImportedAt: "2026-08-25T12:00:00.000Z", completedAt: "2026-08-26T12:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf_v0.6.1", modelVersion: "v0.6.1", meanScore: 96, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);

    const reported = new Map(store.list({ limit: 100 }).items.map((item) => [item.path, [item.decision.code, item.sourceDisposition.code]]));
    const inWorkspace = new Map(repository.getLibraryFilterEvidence().map((row) => [row.path, row.sourceDecision]));
    const expectedDecisions: Record<string, number> = {};
    const expectedDispositions: Record<string, number> = {};
    for (const { name, expected } of cases) {
      expect.soft([name, ...reported.get(pathOf(name))!]).toEqual([name, ...expected]);
      expect.soft([name, inWorkspace.get(pathOf(name))]).toEqual([name, expected[0]]);
      expectedDecisions[expected[0]!] = (expectedDecisions[expected[0]!] ?? 0) + 1;
      expectedDispositions[expected[1]!] = (expectedDispositions[expected[1]!] ?? 0) + 1;
    }
    const { decisions, sourceDispositions } = repository.getWorkspace().summary;
    expect.soft(Object.fromEntries(Object.entries(decisions).filter(([, count]) => count > 0))).toEqual(expectedDecisions);
    expect(Object.fromEntries(Object.entries(sourceDispositions).filter(([, count]) => count > 0))).toEqual(expectedDispositions);
  });

  it("does not ask for a better source for a conversion that was measured against its own source", () => {
    const av1 = { playbackCompatibility: undefined, av1Health: { ...NOT_AV1_HEALTH, status: "inspect" as const }, codec: "av1", probeError: null, redownloadPriority: 75,
      recommendation: "", sourceTier: "WEB-DL", sourceConfidence: "high" as const } as unknown as Parameters<typeof mediaDecision>[0] & Parameters<typeof sourceDisposition>[0];
    const verified = { status: "verified" } as Parameters<typeof mediaDecision>[1];
    const decision = mediaDecision(av1, verified);
    expect(decision.code).toBe("av1-verified");
    expect(sourceDisposition(av1, decision, verified)).toMatchObject({ code: "accepted", reasonCode: "conversion-verified" });
    // The same file without that proof keeps its alarm, and suspect samples alone are named as the reason.
    expect(sourceDisposition(av1, mediaDecision(av1, null), null)).toMatchObject({ code: "replace-required", reasonCode: "source-risk-60-plus" });
    const quiet = { ...av1, redownloadPriority: 10 };
    const optional = sourceDisposition(quiet, mediaDecision(quiet, null), null);
    expect(optional).toMatchObject({ code: "upgrade-optional", reasonCode: "av1-samples-suspect" });
    expect(optional.reasonLabel).not.toContain("40–59");
  });

  it("counts a shared multi-episode path once and shares its assessment", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany(["101", "102"].map((externalMediaId, index) => ({
      source: "sonarr" as const, mediaType: "episode" as const, title: "Shared episode file", secondaryTitle: `S01E0${index + 1}`,
      codecRaw: "HEVC", codecNormalized: "h265" as const, status: "non-av1" as const, resolution: "1080p",
      sizeBytes: 2_000_000_000, path: "/series/shared.mkv", qualityProfile: "WEB-DL", externalMediaId,
      updatedAt: `2026-08-25T12:0${index}:00.000Z`, lastImportedAt: `2026-08-25T12:0${index}:00.000Z`,
    })));
    const repository = createQualityControlRepository(database);
    repository.importSnapshot([{
      id: "shared", auditVersion: "1.2.0", path: "/series/shared.mkv", name: "Shared",
      collectionId: "shared", collectionKind: "series", collectionTitle: "Shared", collectionSubtitle: "Serie",
      sizeBytes: 2_000_000_000, durationSeconds: 3600, codec: "hevc", profile: "Main 10",
      width: 1920, height: 1080, fps: 24, bitDepth: 10, hdrType: "SDR", videoBitrateBps: 8_000_000,
      equivalentH264Bppf: 0.1, sourceTier: "WEB-DL", audioCodecs: "aac", maxAudioChannels: 6,
      subtitleStreams: 2, deepAnalyzed: true, blockMean: 0.1, blurMean: 0.1, qualityScore: 90,
      redownloadPriority: 2, priorityLabel: "GEEN", sourceConfidence: "high", recommendation: "Keep",
      reasons: "Trusted", probeError: "", workflowLane: "convert",
      decision: READY_DECISION, sourceDisposition: ACCEPTED_SOURCE, codecDisposition: READY_CODEC,
      av1Health: NOT_AV1_HEALTH,
      evidence: { kind: "other", label: "Bronbeoordeling", summary: "Testbewijs" },
    }], "2026-08-25T12:05:00.000Z", "1.2.0");
    cleanup.push(() => database.close());

    const mediaIds = (database.prepare("SELECT id FROM media_items ORDER BY id").all() as Array<{ id: number }>).map((row) => row.id);
    expect(repository.getWorkspace().summary).toMatchObject({ total: 1, states: { "ready-to-encode": 1 } });
    expect(repository.listWorkflow()).toHaveLength(1);
    expect(mediaIds.every((mediaId) => repository.getConversionEligibility(mediaId).eligible)).toBe(true);
  });

  it("bounds recent-import workflow reads before projecting latest evidence and preserves full-workflow results", () => {
    const { repository, database, reportPath, store } = createFixture(20);
    createMediaRepository(database).upsertMany([
      {
        source: "sonarr", mediaType: "episode", title: "Shared source", secondaryTitle: "S01E01",
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 42_000_000_000, path: "/movies/source.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "shared-episode-1", updatedAt: "2026-08-25T12:01:00.000Z", lastImportedAt: "2026-08-25T12:01:00.000Z",
      },
      {
        source: "sonarr", mediaType: "episode", title: "Shared source", secondaryTitle: "S01E02",
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
        sizeBytes: 42_000_000_000, path: "/Movies/Source.mkv", qualityProfile: "WEB-DL",
        externalMediaId: "shared-episode-2", updatedAt: "2026-08-25T12:02:00.000Z", lastImportedAt: "2026-08-25T12:02:00.000Z",
      },
      {
        source: "radarr", mediaType: "movie", title: "Completed source", secondaryTitle: null,
        codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p",
        sizeBytes: 1_000, path: "/movies/completed.mkv", qualityProfile: "HD-1080p",
        externalMediaId: "completed-source", updatedAt: "2026-08-25T12:03:00.000Z", lastImportedAt: "2026-08-25T12:03:00.000Z",
      },
    ]);
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Array<Record<string, unknown>>;
    report.push({
      audit_version: "1.2.0", path: "/missing/orphan-assessment.mkv", name: "Orphan assessment",
      codec: "hevc", width: 1920, height: 1080, hdr_type: "SDR", source_tier: "WEB-DL",
      quality_score: 80, redownload_priority: 0, priority_label: "GEEN", source_confidence: "high",
      recommendation: "Keep", reasons: "No source issue",
    });
    writeFileSync(reportPath, JSON.stringify(report), "utf8");
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    const newerGeneratedAt = new Date(Date.parse(snapshot.generatedAt) + 1_000).toISOString();
    repository.importSnapshot(snapshot.items.map((item) => ({
      ...item, id: `newest-${item.id}`, redownloadPriority: 21, sourceConfidence: "medium", recommendation: "Newest assessment",
    })), newerGeneratedAt, snapshot.auditVersion);

    const mediaRows = database.prepare("SELECT id, path FROM media_items ORDER BY id").all() as Array<{ id: number; path: string }>;
    const sharedIds = mediaRows.filter((row) => row.path.toLowerCase() === "/movies/source.mkv").map((row) => row.id);
    const representativeId = Math.max(...sharedIds);
    const completedId = mediaRows.find((row) => row.path === "/movies/completed.mkv")!.id;
    database.prepare("UPDATE media_items SET last_imported_at = ? WHERE id = ?")
      .run("2026-09-01T00:00:00.000Z", representativeId);
    repository.recordTranscodeResult({
      externalRunId: "bounded-preserved-old-run", sourcePath: "/movies/source.mkv", state: "failed", error: "Older result",
    });
    database.prepare("UPDATE transcode_runs SET created_at = ?, updated_at = ? WHERE external_run_id = ?")
      .run("2026-08-01T00:00:00.000Z", "2026-08-01T00:00:00.000Z", "bounded-preserved-old-run");
    repository.recordTranscodeResult({
      externalRunId: "bounded-preserved-run", sourcePath: "/movies/source.mkv", state: "failed",
      sourceSizeBytes: 42_000_000_000, preservationReason: "dynamic-hdr-protected",
      policyVersion: "adaptive-av1-v2", error: "Bewust behouden: HDR blijft beschermd.",
    });
    repository.recordTranscodeResult({
      externalRunId: "bounded-completed-run", sourcePath: "/movies/completed.mkv", state: "completed",
      sourceSizeBytes: 1_000, outputSizeBytes: 600, completedAt: "2026-08-25T13:00:00.000Z",
      comparisons: [{ metric: "xpsnr", model: "ffmpeg-xpsnr", modelVersion: "8.0", meanScore: 44.2, threshold: 42, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });
    repository.recordTranscodeResult({
      externalRunId: "untracked-orphan-run", sourcePath: "/missing/orphan-run.mkv", state: "failed", error: "No media link",
    });

    const fullWorkflow = repository.listWorkflow();
    const requestedIds = [sharedIds[0]!, representativeId, completedId];
    const expected = fullWorkflow
      .filter((item) => item.mediaId !== null && requestedIds.includes(item.mediaId))
      .sort((left, right) => left.mediaId! - right.mediaId!);
    const prepareSpy = vi.spyOn(database, "prepare");
    const actual = repository.getItemsByMediaIds(requestedIds).sort((left, right) => left.mediaId! - right.mediaId!);
    const boundedQuery = prepareSpy.mock.calls
      .map(([statement]) => String(statement))
      .find((statement) => statement.includes("requested_media_ids"));
    prepareSpy.mockRestore();

    expect(actual.map(({ assessmentRecordedAt, ...item }) => { expect(assessmentRecordedAt).toBeNull(); return item; })).toEqual(expected);
    expect(actual.map((item) => item.mediaId)).toEqual([representativeId, completedId].sort((a, b) => a - b));
    expect(actual.find((item) => item.mediaId === representativeId)).toMatchObject({
      mediaId: representativeId,
      workflowState: "assessment-pending",
      actionPriority: 21,
      recommendation: "Newest assessment",
      latestRun: { externalRunId: "bounded-preserved-run", terminalOutcome: "retained", preservationReason: "dynamic-hdr-protected" },
    });
    expect(actual.find((item) => item.mediaId === completedId)).toMatchObject({
      workflowState: "verified",
      latestRun: { externalRunId: "bounded-completed-run", terminalOutcome: "completed", comparisonScore: 44.2, streamValidationPassed: true },
    });
    expect(repository.getItemsByMediaIds([sharedIds[0]!])).toEqual([]);

    expect(boundedQuery).toBeDefined();
    expect(boundedQuery).toMatch(/requested_media_ids[\s\S]*INNER JOIN media_items m ON m\.id = requested\.id/);
    expect(boundedQuery).toMatch(/latest_assessments[\s\S]*candidate_paths/);
    expect(boundedQuery).toMatch(/latest_runs[\s\S]*FROM candidate_paths cp\s+CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_recency/);
    expect(boundedQuery).toMatch(/comparison_stats[\s\S]*FROM latest_runs/);
    const queryPlan = database.prepare(`EXPLAIN QUERY PLAN ${boundedQuery}`).all(JSON.stringify(requestedIds)) as Array<{ detail: string }>;
    expect(queryPlan.some((row) => row.detail.includes("SEARCH m USING INTEGER PRIMARY KEY"))).toBe(true);
    expect(queryPlan.some((row) => row.detail.includes("idx_media_items_path_imported"))).toBe(true);
    expect(queryPlan.some((row) => row.detail.includes("idx_quality_assessments_scan_path"))).toBe(true);
    expect(queryPlan.some((row) => row.detail.includes("SEARCH tr USING INDEX idx_transcode_runs_source_recency (source_path=?)"))).toBe(true);
    expect(queryPlan.some((row) => row.detail.includes("idx_quality_comparisons_run_passed"))).toBe(true);
    expect(queryPlan.some((row) => row.detail === "SCAN qa" || row.detail === "SCAN qc")).toBe(false);
  });

  it("keeps the internal automation candidate list narrow enough to persist cheaply", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", instanceId: "default", mediaType: "movie", title: "Ready", secondaryTitle: null,
      codecRaw: "H264", codecNormalized: "h264", status: "non-av1", resolution: "1080p", sizeBytes: 1_000,
      path: "/movies/ready.mkv", qualityProfile: "HD-1080p", externalMediaId: "1",
      updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const repository = createQualityControlRepository(database);
    repository.importSnapshot([{
      id: "ready0000000000000001", auditVersion: "1.2.0", path: "/movies/ready.mkv", name: "Ready",
      collectionId: "ready", collectionKind: "movie", collectionTitle: "Ready", collectionSubtitle: "Film",
      sizeBytes: 1_000, durationSeconds: 100, codec: "h264", profile: "High",
      width: 1920, height: 1080, fps: 24, bitDepth: 8, hdrType: "SDR", videoBitrateBps: 8_000_000,
      equivalentH264Bppf: 0.1, sourceTier: "Blu-ray", audioCodecs: "aac", maxAudioChannels: 6,
      subtitleStreams: 2, deepAnalyzed: true, blockMean: 0.1, blurMean: 0.1, qualityScore: 90,
      redownloadPriority: 2, priorityLabel: "GEEN", sourceConfidence: "high", recommendation: "Keep",
      reasons: "Trusted", probeError: "", workflowLane: "convert",
      decision: READY_DECISION, sourceDisposition: ACCEPTED_SOURCE, codecDisposition: READY_CODEC,
      av1Health: NOT_AV1_HEALTH,
      evidence: { kind: "other", label: "Bronbeoordeling", summary: "Testbewijs" },
    }], "2026-08-25T12:05:00.000Z", "1.2.0");
    cleanup.push(() => database.close());

    const [candidate] = repository.getWorkspace().automationReady!;

    expect(candidate).toBeDefined();
    expect(Object.keys(candidate!).sort()).toEqual(["mediaId", "sourceTier"]);
    expect(candidate).toMatchObject({ mediaId: expect.any(Number), sourceTier: "Blu-ray" });
  });

  it("keeps an unaudited non-AV1 file pending instead of treating codec status as approval", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr",
      mediaType: "movie",
      title: "Unaudited source",
      secondaryTitle: null,
      codecRaw: "HEVC",
      codecNormalized: "h265",
      status: "non-av1",
      resolution: "2160p",
      sizeBytes: 42_000_000_000,
      path: "/movies/unaudited.mkv",
      qualityProfile: "Remux-2160p",
      externalMediaId: "99",
      updatedAt: "2026-08-25T12:00:00.000Z",
      lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const repository = createQualityControlRepository(database);
    cleanup.push(() => database.close());

    const workspace = repository.getWorkspace();
    const [item] = repository.listWorkflow();

    expect(item.workflowState).toBe("assessment-pending");
    expect(workspace.summary).toMatchObject({
      assessedPercent: 0,
      states: { "assessment-pending": 1, "ready-to-encode": 0 },
    });
    expect(repository.getConversionEligibility(item.mediaId ?? 0)).toMatchObject({
      eligible: false,
      state: "assessment-pending",
    });
  });

  it("keeps the expensive workflow projection cached until source evidence changes", () => {
    vi.useFakeTimers();
    const { repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);

    const initial = repository.listWorkflow();
    vi.advanceTimersByTime(60_000);

    expect(repository.listWorkflow()).toBe(initial);

    repository.invalidateWorkflowCache();
    expect(repository.listWorkflow()).not.toBe(initial);
  });

  it("keeps the workflow cache warm when a Tdarr poll repeats an unchanged result", () => {
    vi.useFakeTimers();
    const { repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    const input = {
      externalRunId: "tdarr:stable-poll",
      sourcePath: "/movies/source.mkv",
      state: "queued" as const,
      startedAt: "2026-08-28T00:00:00.000Z",
    };

    repository.recordTranscodeResult(input);
    const afterFirstPoll = repository.listWorkflow();
    const workspaceAfterFirstPoll = repository.getWorkspace();
    vi.advanceTimersByTime(5_000);
    repository.recordTranscodeResult(input);

    expect(repository.listWorkflow()).toBe(afterFirstPoll);
    expect(repository.getWorkspace()).toBe(workspaceAfterFirstPoll);

    repository.recordTranscodeResult({ ...input, state: "processing" });
    expect(repository.listWorkflow()).not.toBe(afterFirstPoll);
    expect(repository.getWorkspace()).not.toBe(workspaceAfterFirstPoll);
  });

  it("makes an assessed, trusted non-AV1 source eligible for controlled processing", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", mediaType: "movie", title: "Trusted source", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
      sizeBytes: 42_000_000_000, path: "/movies/trusted.mkv", qualityProfile: "Remux-2160p",
      externalMediaId: "100", updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const repository = createQualityControlRepository(database);
    repository.importSnapshot([{
      id: "trusted-source", auditVersion: "1.2.0", path: "/movies/trusted.mkv", name: "Trusted source",
      collectionId: "trusted", collectionKind: "movie", collectionTitle: "Trusted source", collectionSubtitle: "Film",
      sizeBytes: 42_000_000_000, durationSeconds: 7_200, codec: "hevc", profile: "Main 10",
      width: 3840, height: 2160, fps: 24, bitDepth: 10, hdrType: "HDR10", videoBitrateBps: 50_000_000,
      equivalentH264Bppf: 0.2, sourceTier: "REMUX", audioCodecs: "truehd", maxAudioChannels: 8,
      subtitleStreams: 4, deepAnalyzed: true, blockMean: 0.1, blurMean: 0.1, qualityScore: 96,
      redownloadPriority: 4, priorityLabel: "GEEN", sourceConfidence: "high",
      recommendation: "Keep source", reasons: "Strong source evidence", probeError: "", workflowLane: "convert",
      decision: READY_DECISION, sourceDisposition: ACCEPTED_SOURCE, codecDisposition: READY_CODEC,
      av1Health: NOT_AV1_HEALTH,
      evidence: { kind: "other", label: "Bronbeoordeling", summary: "Testbewijs" },
    }], "2026-08-25T12:05:00.000Z", "1.2.0");
    cleanup.push(() => database.close());

    const [item] = repository.listWorkflow();
    expect(item.workflowState).toBe("ready-to-encode");
    expect(repository.getConversionEligibility(item.mediaId ?? 0)).toMatchObject({ eligible: true, state: "ready-to-encode" });
  });

  it("routes unlinked audit evidence to exceptions without inflating library readiness", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    repository.importSnapshot([{
      id: "orphan-source", auditVersion: "1.2.0", path: "/missing/orphan.mkv", name: "Orphan source",
      collectionId: "orphan", collectionKind: "folder", collectionTitle: "Missing", collectionSubtitle: "Map",
      sizeBytes: 1_000, durationSeconds: 60, codec: "hevc", profile: "Main 10", width: 1920, height: 1080,
      fps: 24, bitDepth: 10, hdrType: "SDR", videoBitrateBps: 1_000_000, equivalentH264Bppf: 0.1,
      sourceTier: "WEB-DL", audioCodecs: "aac", maxAudioChannels: 2, subtitleStreams: 0,
      deepAnalyzed: false, blockMean: null, blurMean: null, qualityScore: 95, redownloadPriority: 0,
      priorityLabel: "GEEN", sourceConfidence: "high", recommendation: "Keep", reasons: "", probeError: "", workflowLane: "convert",
      decision: READY_DECISION, sourceDisposition: ACCEPTED_SOURCE, codecDisposition: READY_CODEC,
      av1Health: NOT_AV1_HEALTH,
      evidence: { kind: "other", label: "Bronbeoordeling", summary: "Testbewijs" },
    }], "2026-08-25T12:05:00.000Z", "1.2.0");
    cleanup.push(() => database.close());

    expect(repository.listWorkflow()[0].workflowState).toBe("exception");
    expect(repository.getWorkspace().summary).toMatchObject({
      total: 0,
      needsAttention: 1,
      unlinkedEvidence: 1,
      assessedPercent: 0,
      states: { exception: 0, "ready-to-encode": 0 },
    });
  });

  it("links the latest source audit to stable media identity", async () => {
    const { app, repository } = createFixture();
    const response = await request(app).get("/api/platform/quality-control").expect(200);
    expect(response.body.summary.states["source-review"]).toBe(1);
    expect(response.body.review[0]).toMatchObject({ mediaId: expect.any(Number), sourceConfidence: "low", actionPriority: 62 });
    expect(response.body).not.toHaveProperty("automationReady");
  });

  it("does not turn generic optional-upgrade wording into source evidence", () => {
    const { repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-preserved-42",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      sourceSizeBytes: 42_000_000_000,
      error: "Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.",
    });

    const workspace = repository.getWorkspace();
    const [item] = repository.listWorkflow();

    expect(item.workflowState).toBe("preserved");
    expect(item.preservationDisposition).toMatchObject({ code: "optimal-retain", label: "Optimaal behouden", reasonCode: "no-source-alarm", reasonLabel: expect.stringContaining("Bronrisico 20/100") });
    expect(workspace.summary).toMatchObject({
      needsAttention: 0,
      states: { "source-review": 0, preserved: 1, "qc-failed": 0 },
    });
    expect(repository.getConversionEligibility(item.mediaId ?? 0)).toMatchObject({
      eligible: false,
      state: "preserved",
    });
    expect(repository.listProcessingOutcomes()).toEqual([
      expect.objectContaining({ sourcePath: "/movies/source.mkv", status: "preserved", externalRunId: "tdarr-preserved-42" }),
    ]);
  });

  it.each(["queued", "processing"] as const)("blocks same-timestamp %s work despite lexical latest-run ties in operator reassessment", (activeState) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-10T00:00:00.000Z"));
    const { repository, store, database } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({ externalRunId: "old-search", sourcePath: "/movies/source.mkv", state: "failed",
      sourceSizeBytes: 42_000_000_000, preservationReason: "quality-size-tradeoff", preservationDetail: "Old search bounds" });
    const id = repository.listWorkflow()[0]!.mediaId!;
    expect(repository.getOperatorReassessmentEligibility(id, "old-search")).toBe(true);
    expect(repository.getOperatorReassessmentEligibility(id, "other-run")).toBe(false);
    expect(repository.getConversionEligibility(id).eligible).toBe(false);
    expect(repository.getWorkspace().automationReady).toHaveLength(0);
    repository.recordTranscodeResult({ externalRunId: "new-processing", sourcePath: "/movies/source.mkv", state: activeState });
    const timestamps = database.prepare("SELECT created_at, updated_at FROM transcode_runs ORDER BY external_run_id").all();
    expect(timestamps[0]).toEqual(timestamps[1]);
    expect(repository.getOperatorReassessmentEligibility(id, "old-search")).toBe(false);
    expect(repository.getOperatorReassessmentEligibility(id, "new-processing")).toBe(false);
    database.prepare("UPDATE media_items SET last_imported_at='changed'").run();
    expect(repository.getOperatorReassessmentEligibility(id, "old-search")).toBe(false);
  });

  it("keeps an actual weak source tier as an independent upgrade signal", () => {
    const { repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items.map((item) => ({ ...item, sourceTier: "HDTV" })), snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-preserved-hdtv",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      error: "Bewust behouden: geen verantwoorde AV1-omzetting.",
    });
    const [item] = repository.listWorkflow();
    expect(item).toMatchObject({ workflowState: "source-review", preservationDisposition: { code: "upgrade-recommended", reasonCode: "source-tier-hdtv", reasonLabel: expect.stringContaining("HDTV") } });
  });

  it("keeps protected dynamic HDR as an optimal retained outcome", () => {
    const { repository } = createFixture(20);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-preserved-dynamic-hdr",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      policyVersion: "adaptive-av1-hdr10-protection-v2",
      preservationReason: "dynamic-hdr-protected",
      preservationDetail: "Dolby Vision metadata could not be guaranteed in the AV1 route",
      error: "Bewust behouden: dynamische HDR is beschermd.",
    });

    const [item] = repository.listWorkflow();
    expect(item.workflowState).toBe("preserved");
    expect(item.preservationDisposition).toMatchObject({ code: "optimal-retain", label: "Optimaal behouden" });
    expect(item.latestRun).toMatchObject({
      preservationReason: "dynamic-hdr-protected",
      preservationDetail: expect.stringMatching(/Dolby Vision/),
    });
  });

  it("reopens historical dynamic-HDR protection for manual HDR10 reassessment only", () => {
    const { repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-preserved-dynamic-hdr-legacy",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      policyVersion: "adaptive-av1-v1",
      preservationReason: "dynamic-hdr-protected",
      preservationDetail: "Dolby Vision metadata was protected by the previous policy",
      error: "Bewust behouden: dynamische HDR is beschermd.",
    });

    const workspace = repository.getWorkspace();
    const [item] = repository.listWorkflow();
    expect(item).toMatchObject({
      workflowState: "ready-to-encode",
      policyReevaluation: "dynamic-hdr-to-hdr10",
      preservationDisposition: null,
    });
    expect(repository.getConversionEligibility(item.mediaId ?? 0)).toMatchObject({
      eligible: true,
      state: "ready-to-encode",
    });
    expect(workspace.automationReady).toEqual([]);
    expect(repository.listProcessingOutcomes()).toEqual([]);
  });

  it("keeps a better-source warning visible after an adaptive no-encode result", async () => {
    const { app, repository } = createFixture(72);
    await request(app).get("/api/platform/quality-control").expect(200);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-retained-risky-source",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      error: "Bewust behouden: vanuit de huidige bron was geen verantwoorde AV1-omzetting mogelijk.",
    });

    const workspace = repository.getWorkspace();
    const [item] = repository.listWorkflow();

    expect(item.workflowState).toBe("source-review");
    expect(workspace.summary).toMatchObject({ needsAttention: 1, states: { "source-review": 1, preserved: 0 } });
  });

  it("invalidates old assessment and Tdarr evidence when Arr replaces the source in place", async () => {
    const { app, database, repository } = createFixture(20);
    await request(app).get("/api/platform/quality-control").expect(200);
    repository.recordTranscodeResult({
      externalRunId: "tdarr-old-source",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      sourceSizeBytes: 42_000_000_000,
      preservationReason: "quality-size-tradeoff",
      preservationDetail: "The prior file did not produce a worthwhile AV1 candidate.",
      error: "Bewust behouden: oude brongeneratie.",
    });

    database.prepare("UPDATE media_items SET size_bytes = ?, updated_at = ? WHERE path = ?")
      .run(55_000_000_000, "2026-08-26T12:00:00.000Z", "/movies/source.mkv");

    const refreshedRepository = createQualityControlRepository(database);
    const [item] = refreshedRepository.listWorkflow();
    expect(item).toMatchObject({ workflowState: "assessment-pending", latestRun: null });
    expect(refreshedRepository.getConversionEligibility(item.mediaId ?? 0)).toMatchObject({
      eligible: false,
      state: "assessment-pending",
    });
  });

  it("resolves an explicit quality-studio pilot without bypassing readiness", async () => {
    const { app, store } = createFixture(20);
    const reportItemId = store.list().items[0]!.id;
    const response = await request(app)
      .get("/api/platform/quality-control/selection")
      .query({ reportItemId })
      .expect(200);

    expect(response.body).toMatchObject({ requested: [reportItemId], blocked: [], missing: [] });
    expect(response.body.ready).toHaveLength(1);
    expect(response.body.ready[0]).toMatchObject({ reportItemId, workflowState: "ready-to-encode", mediaId: expect.any(Number) });
  });

  it("updates one Tdarr run idempotently from processing to HDR-safe verified output", async () => {
    const { app, repository } = createFixture();
    const headers = { "X-Media-Codec-Webhook-Secret": "quality-secret" };
    await request(app).post("/api/webhooks/tdarr-quality").set(headers).send({
      externalRunId: "tdarr-42",
      sourcePath: "/movies/source.mkv",
      state: "processing",
      encoder: "av1_nvenc",
      cq: 23,
      preset: "p7",
      sourceSizeBytes: 42_000_000_000,
    }).expect(200);
    await request(app).post("/api/webhooks/tdarr-quality").set(headers).send({
      externalRunId: "tdarr-42",
      sourcePath: "/movies/source.mkv",
      outputPath: "/temp/source-av1.mkv",
      state: "completed",
      encoder: "av1_nvenc",
      cq: 23,
      preset: "p7",
      sourceSizeBytes: 42_000_000_000,
      outputSizeBytes: 12_600_000_000,
      completedAt: "2026-08-25T13:00:00Z",
      comparisons: [{ metric: "xpsnr", model: "ffmpeg-xpsnr", modelVersion: "8.0", meanScore: 44.2, threshold: 42, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true, details: "HDR10 intact" },
    }).expect(200);
    const response = await request(app).get("/api/platform/quality-control").expect(200);
    expect(response.body.summary.states.verified).toBe(1);
    expect(response.body.processing).toHaveLength(1);
    expect(response.body.processing[0]).toMatchObject({ workflowState: "verified", latestRun: { externalRunId: "tdarr-42", savingPercent: 70, streamValidationPassed: true, comparisonMetric: "xpsnr", comparisonScore: 44.2, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 } });
    expect(repository.listProcessingOutcomes()).toEqual([
      expect.objectContaining({ sourcePath: "/movies/source.mkv", status: "verified", externalRunId: "tdarr-42" }),
    ]);
  });

  it("links a Tdarr-mounted quality result through its canonical Arr path", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", mediaType: "movie", title: "Mapped source", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
      sizeBytes: 42_000_000_000, path: "/Films/Mapped/source.mkv", qualityProfile: "Remux-2160p",
      externalMediaId: "101", updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const repository = createQualityControlRepository(database);
    const app = createApp({
      health: { status: "ready" },
      qualityControlRepository: repository,
      handleTdarrQualityResult: createTdarrQualityResultHandler(repository, {
        mapSourcePath: (path) => mapMediaPath(path, [{ from: "/mnt/media/Films", to: "/Films" }]) ?? path,
      }),
      security: { webhookSharedSecret: "quality-secret" },
    });
    cleanup.push(() => database.close());

    await request(app).post("/api/webhooks/tdarr-quality")
      .set("X-Media-Codec-Webhook-Secret", "quality-secret")
      .send({
        externalRunId: "tdarr-mapped-101",
        sourcePath: "/mnt/media/Films/Mapped/source.mkv",
        state: "processing",
      })
      .expect(200);

    const response = await request(app).get("/api/platform/quality-control").expect(200);
    expect(response.body.summary.unlinkedEvidence).toBe(0);
    expect(response.body.processing).toHaveLength(1);
    expect(response.body.processing[0]).toMatchObject({
      mediaId: expect.any(Number),
      path: "/Films/Mapped/source.mkv",
      workflowState: "processing",
      latestRun: { externalRunId: "tdarr-mapped-101" },
    });
  });

  it("does not let a later monitor update hide quality evidence from the newer Tdarr Flow run", () => {
    vi.useFakeTimers();
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    createMediaRepository(database).upsertMany([{
      source: "radarr", mediaType: "movie", title: "Correlated source", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p",
      sizeBytes: 42_000_000_000, path: "/Films/Correlated/source.mkv", qualityProfile: "Remux-2160p",
      externalMediaId: "102", updatedAt: "2026-08-25T12:00:00.000Z", lastImportedAt: "2026-08-25T12:00:00.000Z",
    }]);
    const repository = createQualityControlRepository(database);
    cleanup.push(() => database.close());

    vi.setSystemTime(new Date("2026-08-25T12:00:00Z"));
    repository.recordTranscodeResult({
      externalRunId: "tdarr:dashboard-batch:102",
      sourcePath: "/Films/Correlated/source.mkv",
      state: "queued",
    });
    vi.setSystemTime(new Date("2026-08-25T12:01:00Z"));
    repository.recordTranscodeResult({
      externalRunId: "tdarr-flow-102",
      sourcePath: "/Films/Correlated/source.mkv",
      state: "completed",
      comparisons: [{ metric: "vmaf", model: "vmaf_v0.6.1", modelVersion: "v0.6.1", meanScore: 96, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });
    vi.setSystemTime(new Date("2026-08-25T12:02:00Z"));
    repository.recordTranscodeResult({
      externalRunId: "tdarr:dashboard-batch:102",
      sourcePath: "/Films/Correlated/source.mkv",
      state: "completed",
    });

    const [item] = repository.listWorkflow();
    expect(item).toMatchObject({
      workflowState: "verified",
      latestRun: { externalRunId: "tdarr-flow-102", comparisonCount: 1, streamValidationPassed: true },
    });
  });

  it("rejects unauthenticated or malformed Tdarr quality results", async () => {
    const { app } = createFixture();
    await request(app).post("/api/webhooks/tdarr-quality").send({ externalRunId: "x" }).expect(401);
    await request(app).post("/api/webhooks/tdarr-quality").set("X-Media-Codec-Webhook-Secret", "quality-secret").send({ externalRunId: "x" }).expect(400);
  });

  it("preserves actionable Tdarr failure diagnostics", async () => {
    const { app } = createFixture();
    await request(app).post("/api/webhooks/tdarr-quality")
      .set({ "X-Media-Codec-Webhook-Secret": "quality-secret" })
      .send({
        externalRunId: "tdarr-failure-diagnostic",
        sourcePath: "/movies/source.mkv",
        state: "failed",
        error: "Adaptieve kwaliteitssteekproef: ffmpeg kon de bron niet decoderen",
        failureCode: "quality-sample-failed",
        failureStage: "Adaptieve kwaliteitssteekproef",
        failureDetail: "ffmpeg kon de bron niet decoderen",
        failureRetryable: true,
      })
      .expect(200);
    const response = await request(app).get("/api/platform/quality-control").expect(200);
    expect(response.body.processing[0].latestRun).toMatchObject({
      failureCode: "quality-sample-failed",
      failureStage: "Adaptieve kwaliteitssteekproef",
      failureDetail: "ffmpeg kon de bron niet decoderen",
      failureRetryable: true,
    });
  });

  it("safely replaces a legacy preservation label with exact historical Tdarr evidence", async () => {
    const { app, repository, store } = createFixture(20);
    const snapshot = store.readSnapshot()!;
    repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    repository.recordTranscodeResult({
      externalRunId: "legacy-run-42",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      preservationReason: "legacy-unspecified",
      preservationDetail: "Historische reden ontbreekt",
      error: "Bewust behouden: historische reden ontbreekt.",
    });
    const payload = [{
      externalRunId: "legacy-run-42",
      sourcePath: "/movies/source.mkv",
      preservationReason: "quality-size-tradeoff",
      preservationDetail: "CQ 33 haalde VMAF 97.67 maar voorspelde 216% van de bronvideo.",
      error: "Bewust behouden: CQ 33 haalde VMAF 97.67 maar voorspelde 216% van de bronvideo. Het originele bestand is niet vervangen.",
      preservationEvidence: {
        provenance: "tdarr-job-report",
        quality: "exact",
        tdarrJobId: "job-42",
        metric: "vmaf",
        threshold: 97,
        cqMin: 24,
        cqMax: 42,
        maximumSourcePercent: 85,
        sampleCount: 5,
        sampleDurationSeconds: 8,
        observations: [{ cq: 33, score: 97.67, predictedSourcePercent: 216 }],
      },
    }];
    const headers = { "X-Media-Codec-Webhook-Secret": "quality-secret" };
    const firstResponse = await request(app).post("/api/webhooks/tdarr-quality/history").set(headers).send(payload).expect(200);
    expect(firstResponse.body).toMatchObject({ accepted: true, updated: 1, skipped: 0 });
    const retryResponse = await request(app).post("/api/webhooks/tdarr-quality/history").set(headers).send(payload).expect(200);
    expect(retryResponse.body).toMatchObject({ accepted: true, updated: 0, skipped: 1 });

    const [item] = repository.listWorkflow();
    expect(item).toMatchObject({
      workflowState: "preserved",
      preservationDisposition: { code: "optimal-retain" },
      latestRun: {
        preservationReason: "quality-size-tradeoff",
        preservationEvidence: {
          provenance: "tdarr-job-report",
          quality: "exact",
          metric: "vmaf",
          observations: [{ cq: 33, score: 97.67, predictedSourcePercent: 216 }],
        },
      },
    });
  });

  it("adds JobReport evidence to a transition run that already has the exact reason", () => {
    const { database, repository } = createFixture(20);
    repository.recordTranscodeResult({
      externalRunId: "transition-run-42",
      sourcePath: "/movies/source.mkv",
      state: "failed",
      preservationReason: "quality-size-tradeoff",
      preservationDetail: "Juiste reden, proefpunten nog niet beschikbaar",
      error: "Bewust behouden: juiste reden, proefpunten nog niet beschikbaar.",
    });
    expect(repository.backfillPreservationHistory([{
      externalRunId: "transition-run-42",
      sourcePath: "/movies/source.mkv",
      preservationReason: "quality-size-tradeoff",
      preservationDetail: "Exact JobReport-bewijs toegevoegd",
      error: "Bewust behouden: exact JobReport-bewijs toegevoegd.",
      preservationEvidence: { provenance: "tdarr-job-report", quality: "exact", tdarrJobId: "transition-job" },
    }])).toEqual({ updated: 1, skipped: 0 });
    const row = database.prepare("SELECT preservation_evidence_json FROM transcode_runs WHERE external_run_id = ?").get("transition-run-42") as { preservation_evidence_json: string };
    expect(JSON.parse(row.preservation_evidence_json)).toMatchObject({ quality: "exact", tdarrJobId: "transition-job" });
  });

  it("leaves the report import to the runtime instead of paying for it inside a request", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createQualityControlRepository(database);
    const importSnapshot = vi.spyOn(repository, "importSnapshot");
    const syncReport = vi.fn();
    const readSnapshot = vi.fn(() => null);
    const app = express();
    app.use("/api/platform/quality-control", createQualityControlRouter({
      repository,
      qualityReportStore: { readSnapshot } as unknown as Parameters<typeof createQualityControlRouter>[0]["qualityReportStore"],
      syncReport,
    }));

    await request(app).get("/api/platform/quality-control").expect(200);

    expect(syncReport).toHaveBeenCalledTimes(1);
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(importSnapshot).not.toHaveBeenCalled();
  });
});

it('only retries failed quality with a current approved source assessment', async () => {
  const { app, repository, database } = createFixture(5);
  await request(app).get('/api/platform/quality-control').expect(200);
  const id = (database.prepare('SELECT id FROM media_items LIMIT 1').get() as { id: number }).id;
  repository.recordTranscodeResult({ externalRunId: 'retry-source', sourcePath: '/movies/source.mkv', state: 'failed', sourceSizeBytes: 42_000_000_000 });
  expect(repository.getQualityRetryEligibility(id)).toBe(true);
  database.prepare("UPDATE quality_assessments SET source_confidence='low'").run();
  expect(repository.getQualityRetryEligibility(id)).toBe(false);
  database.prepare("UPDATE quality_assessments SET source_confidence='high'").run();
  database.prepare("UPDATE media_items SET last_imported_at='2026-09-10T00:00:00Z'").run();
  expect(repository.getQualityRetryEligibility(id)).toBe(false);
});
