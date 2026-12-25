import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityLibraryIdentity } from "../services/qualityLibraryIdentity";
import { createQualityReportStore } from "../services/qualityReportStore";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createSourceUpgradeFollowupService, projectSourceUpgradeFollowup } from "../services/sourceUpgradeFollowup";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });
const source = (externalMediaId: string, path: string): MediaRecordInput => ({
  source: "radarr", instanceId: "default", mediaType: "movie", title: "Same title", secondaryTitle: null,
  codecRaw: "hevc", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 123,
  path, qualityProfile: null, posterUrl: "https://image.tmdb.org/t/p/w500/example.jpg", externalMediaId,
  updatedAt: "2026-10-11T00:00:00.000Z", lastImportedAt: "2026-10-10T00:00:00.000Z",
});
function fixture() {
  const database = createDatabaseConnection(":memory:");
  cleanup.push(() => database.close());
  runMigrations(database);
  const media = createMediaRepository(database);
  const operations = createOperationsRepository(database);
  return { database, media, operations, resolve: createQualityLibraryIdentity(media, operations) };
}

describe("read-only quality library identity", () => {
  it("projects durable replacement followup only after matching the new import, audit and physical generation", async () => {
    const { database, media, operations } = fixture();
    media.upsertMany([source("1", "/media/old.mkv")]);
    const original = media.listAll()[0]!;
    operations.createSourceUpgradeRequest({ mediaId: original.id, source: original.source, instanceId: original.instanceId, externalMediaId: original.externalMediaId, title: original.title, baselinePath: original.path, baselineSizeBytes: original.sizeBytes, baselineImportedAt: original.lastImportedAt, requestedAt: "2026-10-11T00:00:00.000Z" });
    const request = operations.getLatestSourceUpgradeForMedia(original.id)!;
    const directory = mkdtempSync(join(tmpdir(), "quality-followup-proof-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const reportPath = join(directory, "quality.json");
    const fingerprint = createHash("sha256").update("123:1000000000000000000").digest("hex");
    writeFileSync(reportPath, JSON.stringify([{ path: "/media/new.mkv", name: "new", size_bytes: 123, mtime_ns: "1000000000000000000", source_fingerprint: fingerprint, codec: "hevc", source_confidence: "high", source_tier: "Blu-ray", hdr_type: "HDR10", bit_depth: 10, playback_metadata_version: 1, dolby_vision: false }]));
    const reportStore = createQualityReportStore(reportPath);
    await reportStore.warm();
    const audit = reportStore.readSnapshot()!.items[0]!;
    expect(projectSourceUpgradeFollowup({ request, media: original, audit: null, assessment: null, currentFingerprint: null }).state).toBe("following");
    media.upsertMany([{ ...source("1", "/media/new.mkv"), lastImportedAt: "2026-10-11T00:10:00.000Z" }]);
    const replacement = media.getById(original.id)!;
    expect(projectSourceUpgradeFollowup({ request, media: replacement, audit, assessment: null, currentFingerprint: fingerprint }).state).toBe("new-source");
    createQualityControlRepository(database).importSnapshot([audit], "2026-10-11T00:20:00.000Z", "1.2.0");
    const assessment = operations.getSourceUpgradeAssessment(original.id)!;
    const input = { request, media: replacement, audit, assessment, currentFingerprint: fingerprint };
    expect(projectSourceUpgradeFollowup({ ...input, currentFingerprint: null }).state).toBe("checked");
    expect(projectSourceUpgradeFollowup(input).state).toBe("resolved");
    expect(projectSourceUpgradeFollowup({ ...input, currentFingerprint: "a".repeat(64) }).state).toBe("checked");
    expect(projectSourceUpgradeFollowup({ ...input, assessment: { ...assessment, importedAt: original.lastImportedAt } }).state).toBe("new-source");
    expect(projectSourceUpgradeFollowup({ ...input, audit: { ...audit, playbackCompatibility: { ...audit.playbackCompatibility!, status: "review" } } }).state).toBe("checked");
    expect(projectSourceUpgradeFollowup({ ...input, audit: { ...audit, bitDepth: 8 } }).state).toBe("checked");
    expect(projectSourceUpgradeFollowup({ ...input, audit: { ...audit, name: "HDR10.DolbyVision.mkv", playbackCompatibility: undefined } }).state).toBe("checked");
    expect(projectSourceUpgradeFollowup({ ...input, audit: { ...audit, playbackCompatibility: { ...audit.playbackCompatibility!, status: "dolby-vision-only" } } }).state).toBe("blocked");
    expect(projectSourceUpgradeFollowup({ ...input, audit: { ...audit, sourceFingerprint: null } }).state).toBe("new-source");
    expect(projectSourceUpgradeFollowup({ ...input, request: { ...request, status: "detected" }, media: original }).state).toBe("unknown");
    expect(projectSourceUpgradeFollowup({ ...input, request: { ...request, status: "cancelled" } }).state).toBe("blocked");
    const readCurrentFingerprint = vi.fn(async () => fingerprint);
    const service = createSourceUpgradeFollowupService({ operationsRepository: operations, mediaRepository: media, reportStore, readCurrentFingerprint });
    const before = database.prepare("SELECT total_changes() AS changes").get();
    const page = await service.list({ limit: 1, offset: 0 });
    expect(page.items[0]?.followup.state).toBe("resolved");
    expect(readCurrentFingerprint).toHaveBeenCalledExactlyOnceWith("/media/new.mkv");
    expect(database.prepare("SELECT total_changes() AS changes").get()).toEqual(before);
    expect((await service.list({ limit: 1, offset: 1 })).items).toHaveLength(0);
    expect(readCurrentFingerprint).toHaveBeenCalledTimes(1);
    readCurrentFingerprint.mockImplementationOnce(async () => {
      // Model a sync registering a conflicting identity during the awaited stat.
      media.upsertMany([{ ...source("alias", "/media/new.mkv"), lastImportedAt: replacement.lastImportedAt }]);
      return fingerprint;
    });
    const raced = await service.list({ limit: 1, offset: 0 });
    expect(raced.items[0]?.followup).toMatchObject({ state: "unknown", reportItemId: null });
  });

  it("matches normalized exact paths and refuses title-only and ambiguous matches", () => {
    const { media, resolve } = fixture();
    media.upsertMany([source("1", "\\media\\Films\\One.mkv"), source("2", "/media/Films/Two.mkv")]);
    const one = resolve(["/MEDIA/FILMS/ONE.MKV/"]);
    expect(one.get("/media/films/one.mkv")?.mediaId).toBe(media.listAll().find((item) => item.externalMediaId === "1")?.id);
    expect(resolve(["/media/Films/Same title.mkv"]).size).toBe(0);
    media.upsertMany([source("3", "/MEDIA/FILMS/ONE.MKV")]);
    expect(resolve(["/media/films/one.mkv"]).size).toBe(0);
  });

  it("returns original request evidence without resolving or mutating a changed source", () => {
    const { database, media, operations, resolve } = fixture();
    media.upsertMany([source("1", "/media/old.mkv")]);
    const item = media.listAll()[0]!;
    operations.createSourceUpgradeRequest({ mediaId: item.id, source: item.source, instanceId: item.instanceId, externalMediaId: item.externalMediaId, title: item.title, baselinePath: item.path, baselineSizeBytes: item.sizeBytes, baselineImportedAt: item.lastImportedAt, requestedAt: "2026-10-11T00:00:00.000Z" });
    media.upsertMany([{ ...source("1", "/media/new.mkv"), lastImportedAt: "2026-10-11T00:04:00.000Z" }]);
    const before = database.prepare("SELECT total_changes() AS changes").get();
    expect(resolve(["/media/new.mkv"]).get("/media/new.mkv")?.sourceUpgrade).toMatchObject({ status: "searching", baselinePath: "/media/old.mkv", baselineSizeBytes: 123 });
    expect(database.prepare("SELECT total_changes() AS changes").get()).toEqual(before);
    operations.reconcileSourceUpgradeRequests("2026-10-11T00:05:00.000Z");
    expect(resolve(["/media/new.mkv"]).get("/media/new.mkv")?.sourceUpgrade?.status).toBe("detected");
    expect(resolve(["/media/old.mkv"]).size).toBe(0);
    database.prepare("UPDATE source_upgrade_requests SET external_media_id = 'different-identity'").run();
    expect(resolve(["/media/new.mkv"]).get("/media/new.mkv")?.sourceUpgrade).toBeNull();
  });

  it("enriches visible report files, a selected file and collection representatives after path mapping", async () => {
    const { media, resolve } = fixture();
    media.upsertMany([source("1", "/Films/One/file.mkv"), source("2", "/Films/Two/file.mkv")]);
    const directory = mkdtempSync(join(tmpdir(), "quality-library-match-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify(["One", "Two"].map((name) => ({ name, path: `/audit/Films/${name}/file.mkv`, codec: "hevc", size_bytes: 123 }))));
    const store = createQualityReportStore(reportPath, { mapOutcomePath: (path) => path.replace("/audit", ""), getLibraryIdentities: resolve });
    await store.warm();
    const secondId = store.list({ sort: "name", direction: "asc" }).items[1]!.id;
    const result = store.list({ limit: 1, collectionLimit: 1, selectedId: secondId, sort: "name", direction: "asc" });
    expect(result.items[0]?.library?.posterUrl).toContain("image.tmdb.org");
    expect(result.selectedItem?.library?.mediaId).not.toBe(result.items[0]?.library?.mediaId);
    expect(result.collections[0]?.library?.mediaId).toBe(result.items[0]?.library?.mediaId);
    media.upsertMany([{ ...source("1", "/Films/One/file.mkv"), posterUrl: "https://image.tmdb.org/t/p/w500/new.jpg" }]);
    expect(store.list({ limit: 1, sort: "name", direction: "asc" }).items[0]?.library?.posterUrl).toContain("new.jpg");
  });
});
