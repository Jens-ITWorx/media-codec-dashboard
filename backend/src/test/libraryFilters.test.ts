import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { filterItems, hdrGroup, resolutionGroup } from "../domain/filters";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createSyncStateRepository } from "../repositories/syncStateRepository";
import { createWebhookEventRepository } from "../repositories/webhookEventRepository";
import { createPlatformReadModel } from "../services/platformReadModel";
import { createQualityReportStore } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).forEach(fn => fn()); });
async function fixture(withPlaybackEvidence = false, aliasBeforeAssessment = false) {
  const db = createDatabaseConnection(":memory:"); runMigrations(db); cleanup.push(() => db.close());
  const media = createMediaRepository(db);
  const records = [
    { title: "A boundary", resolution: "2160p", lastImportedAt: "2026-10-01T00:00:00Z", sizeBytes: 1000 },
    { title: "B end", resolution: "4K", lastImportedAt: "2026-10-02T23:59:59.999Z", sizeBytes: 2000 },
    { title: "C outside", resolution: "2160p", lastImportedAt: "2026-10-03T00:00:00Z", sizeBytes: 3000 },
    { title: "D unknown", resolution: null, lastImportedAt: null, sizeBytes: 4000 },
    { title: "E SDR", resolution: "1080p", lastImportedAt: "2026-10-02T11:00:00Z", sizeBytes: 5000 },
    { title: "F invalid date", resolution: "576p", lastImportedAt: "unknown", sizeBytes: 6000 },
  ].map((row, index) => ({ ...row, externalMediaId: String(index), source: "radarr" as const, mediaType: "movie" as const,
    path: `/Films/${row.title}.mkv`, secondaryTitle: null, qualityProfile: "BluRay", codecRaw: "HEVC", codecNormalized: "h265" as const,
    status: "non-av1" as const, updatedAt: "2026-10-11T00:00:00Z" }));
  media.upsertMany(records);
  if (aliasBeforeAssessment) media.upsertMany([{ ...records[1]!, instanceId: "secondary", externalMediaId: "b-end-alias",
    title: "B end older alias", updatedAt: "2026-10-12T00:00:00Z", lastImportedAt: records[1]!.lastImportedAt }]);
  const directory = mkdtempSync(join(tmpdir(), "mcd-library-filters-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "audit.json");
  writeFileSync(file, JSON.stringify(records.slice(0, 3).concat([records[4]!]).map(row => ({
    path: row.path, name: row.title, size_bytes: row.sizeBytes, codec: "hevc", hdr_type: row.title === "E SDR" ? "SDR" : "HDR10",
    source_tier: "BluRay", source_confidence: "high", redownload_priority: 0, width: 3840, height: 2160,
    ...(withPlaybackEvidence && row.title === "B end" ? { playback_metadata_version: 1, dolby_vision: true, dovi_profile: 5,
      dovi_bl_signal_compatibility_id: 0, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, codec: "hevc", bit_depth: 10,
      color_transfer: "smpte2084", color_primaries: "bt2020" } : {}),
  }))));
  const store = createQualityReportStore(file); await store.warm();
  const quality = createQualityControlRepository(db);
  quality.importSnapshot(store.readSnapshot()!.items, "2026-10-11T00:10:00Z", "1.2.0");
  const readModel = createPlatformReadModel({ frontendPollMs: 15000, fullResyncIntervalMs: 60000, mediaRepository: media,
    qualityControlRepository: quality, syncStateRepository: createSyncStateRepository(db), webhookEventRepository: createWebhookEventRepository(db) });
  const app = createApp({ health: { status: "ok" }, platformReadModel: readModel });
  return { db, media, quality, app, records, readModel };
}

it("combines whole-library filters before count, sorting, pagination and CSV export", async () => {
  const { app } = await fixture();
  const filter = { resolution: "2160p", hdr: "hdr10", workflow: "ready-to-encode", imported: "known", importedFrom: "2026-10-01", importedTo: "2026-10-02", sort: "size", direction: "desc", limit: 1 };
  const first = await request(app).get("/api/platform/films").query(filter).expect(200);
  expect(first.body.visibleCount).toBe(2);
  expect(first.body.items.map((row: { title: string }) => row.title)).toEqual(["B end"]);
  const second = await request(app).get("/api/platform/films").query({ ...filter, offset: 1 }).expect(200);
  expect(second.body.items.map((row: { title: string }) => row.title)).toEqual(["A boundary"]);
  const csv = await request(app).get("/api/platform/films/export.csv").query({ ...filter, offset: 1 }).expect(200);
  expect(csv.text).toContain("A boundary"); expect(csv.text).toContain("B end");
  expect(csv.text).not.toContain("C outside"); expect(csv.text).not.toContain("E SDR");
  expect(csv.text.indexOf("B end")).toBeLessThan(csv.text.indexOf("A boundary"));
});

it("distinguishes unknown resolution, HDR and import dates and rejects invalid ranges", async () => {
  const { app } = await fixture();
  const unknown = await request(app).get("/api/platform/films").query({ resolution: "unknown", hdr: "unknown", imported: "unknown", workflow: "assessment-pending" }).expect(200);
  expect(unknown.body.items.map((row: { title: string }) => row.title)).toEqual(["D unknown"]);
  const sdr = await request(app).get("/api/platform/films").query({ hdr: "sdr" }).expect(200);
  expect(sdr.body.items.map((row: { title: string }) => row.title)).toEqual(["E SDR"]);
  const unknownImport = await request(app).get("/api/platform/films").query({ imported: "unknown" }).expect(200);
  expect(unknownImport.body.visibleCount).toBe(2);
  for (const query of [{ importedFrom: "2026-02-30" }, { importedFrom: "2026-10-03", importedTo: "2026-10-01" }, { imported: "unknown", importedFrom: "2026-10-01" }]) {
    await request(app).get("/api/platform/films").query(query).expect(400);
  }
});

it("invalidates cached HDR evidence after a source generation changes and keeps the default path bounded", async () => {
  const { app, media, quality, records } = await fixture();
  const evidence = vi.spyOn(quality, "getLibraryFilterEvidence");
  await request(app).get("/api/platform/films").query({ limit: 1 }).expect(200);
  expect(evidence).not.toHaveBeenCalled();
  const initial = await request(app).get("/api/platform/films").query({ hdr: "hdr10" }).expect(200);
  expect(initial.body.visibleCount).toBe(3);
  media.upsertMany([{ ...records[0]!, sizeBytes: 1200, updatedAt: "2026-10-11T00:20:00Z", lastImportedAt: "2026-10-11T00:20:00Z" }]);
  const changed = await request(app).get("/api/platform/films").query({ hdr: "hdr10" }).expect(200);
  expect(changed.body.items.map((row: { title: string }) => row.title)).not.toContain("A boundary");
  const unknown = await request(app).get("/api/platform/films").query({ hdr: "unknown", search: "A boundary" }).expect(200);
  expect(unknown.body.visibleCount).toBe(1);
});

it("uses the same resolution buckets and date semantics in the in-memory fallback", () => {
  expect(resolutionGroup("4K")).toBe("2160p"); expect(resolutionGroup("576p")).toBe("sd");
  expect(hdrGroup("HDR10+")).toBe("hdr10_plus"); expect(hdrGroup("Dolby Vision")).toBe("dolby_vision");
  const items = [{ id: 1, title: "match", source: "radarr" as const, mediaType: "movie" as const, codecNormalized: "h265" as const, status: "non-av1" as const,
    resolution: "4K", hdrType: "HDR10+", workflowState: "ready-to-encode", lastImportedAt: "2026-10-02T23:59:59Z" }];
  const base = { codec: "all" as const, source: "all" as const, status: "all" as const, mediaType: "all" as const, search: "" };
  expect(filterItems(items, { ...base, resolution: "2160p", hdr: "hdr10_plus", workflow: "ready-to-encode", importedTo: "2026-10-02" })).toHaveLength(1);
  expect(filterItems(items, { ...base, importedTo: "2026-10-01" })).toHaveLength(0);
  expect(filterItems(items, { ...base, hdr: "unknown" })).toHaveLength(0);
});

it("refreshes workflow filters when only the quality workflow revision changes", async () => {
  const { app, media, quality, records } = await fixture();
  const initial = await request(app).get("/api/platform/films").query({ workflow: "processing", hdr: "hdr10" }).expect(200);
  expect(initial.body.visibleCount).toBe(0);
  const revision = media.getRevision();
  quality.recordTranscodeResult({ externalRunId: "filter-proof-run", sourcePath: records[0]!.path, state: "processing",
    sourceSizeBytes: records[0]!.sizeBytes, sourceImportedAt: records[0]!.lastImportedAt, sourceCodec: "hevc" });
  expect(media.getRevision()).toEqual(revision);
  const changed = await request(app).get("/api/platform/films").query({ workflow: "processing", hdr: "hdr10" }).expect(200);
  expect(changed.body.items.map((row: { title: string }) => row.title)).toEqual(["A boundary"]);
});

it("filters playback and source decisions from current-generation evidence before counts, pages and CSV", async () => {
  const { app } = await fixture(true);
  const filter = { playback: "dolby-vision-only", sourceDecision: "replace-source", resolution: "2160p", limit: 1 };
  const page = await request(app).get("/api/platform/films").query(filter).expect(200);
  expect(page.body.visibleCount).toBe(1);
  expect(page.body.page.total).toBe(1);
  expect(page.body.items.map((row: { title: string }) => row.title)).toEqual(["B end"]);
  const csv = await request(app).get("/api/platform/films/export.csv").query(filter).expect(200);
  expect(csv.text).toContain("B end");
  expect(csv.text).not.toContain("A boundary");
  const otherPlayback = await request(app).get("/api/platform/films").query({ playback: "not-assessed" }).expect(200);
  expect(otherPlayback.body.items.map((row: { title: string }) => row.title)).toContain("E SDR");
});

it("treats replaced-file evidence as unknown instead of carrying the old playback verdict by path", async () => {
  const { app, media, records } = await fixture(true);
  media.upsertMany([{ ...records[0]!, sizeBytes: 1500, updatedAt: "2026-10-12T00:00:00Z", lastImportedAt: "2026-10-12T00:00:00Z" }]);
  const stale = await request(app).get("/api/platform/films").query({ playback: "unknown", search: "A boundary" }).expect(200);
  expect(stale.body.items.map((row: { title: string }) => row.title)).toEqual(["A boundary"]);
  const currentOnly = await request(app).get("/api/platform/films").query({ playback: "not-dolby-vision", search: "A boundary" }).expect(200);
  expect(currentOnly.body.visibleCount).toBe(0);
});

it("keeps current-generation facets scoped to the media ID that owned the quality evidence", async () => {
  const { app, media, quality, records } = await fixture(true);
  const assessed = records[1]!;
  const assessedId = (media.queryItems({ search: "B end" })[0]!).id;
  media.upsertMany([{ ...assessed, instanceId: "secondary", externalMediaId: "b-end-alias", title: "B end older alias",
    updatedAt: "2026-10-12T00:00:00Z", lastImportedAt: "2026-10-01T00:00:00Z" }]);
  const aliasId = (media.queryItems({ search: "B end older alias" })[0]!).id;

  const knownPlayback = await request(app).get("/api/platform/films").query({ playback: "dolby-vision-only", search: "B end older alias" }).expect(200);
  expect(knownPlayback.body.visibleCount).toBe(0);
  const knownPlaybackExport = await request(app).get("/api/platform/films/export.csv").query({ playback: "dolby-vision-only", search: "B end older alias" }).expect(200);
  expect(knownPlaybackExport.text).not.toContain("B end older alias");
  const unknownPlayback = await request(app).get("/api/platform/films").query({ playback: "unknown", search: "B end older alias" }).expect(200);
  expect(unknownPlayback.body.items.map((row: { title: string }) => row.title)).toEqual(["B end older alias"]);

  const knownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "replace-source", search: "B end older alias" }).expect(200);
  expect(knownDecision.body.visibleCount).toBe(0);
  const unknownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "unknown", search: "B end older alias" }).expect(200);
  expect(unknownDecision.body.items.map((row: { title: string }) => row.title)).toEqual(["B end older alias"]);

  const evidence = quality.getLibraryFilterEvidence().find(row => row.path === assessed.path)!;
  expect(evidence.playbackMediaId).toBe(assessedId);
  expect(evidence.sourceDecisionMediaId).toBe(assessedId);
  expect(evidence.playbackMediaId).not.toBe(aliasId);
});

it("binds facet evidence to the media ID selected when aliases existed before assessment", async () => {
  const { app, media, quality, records } = await fixture(true, true);
  const originalId = media.queryItems({ search: "B end" }).find(item => item.instanceId !== "secondary")!.id;
  const assessedAliasId = media.queryItems({ search: "B end older alias" })[0]!.id;
  const evidence = quality.getLibraryFilterEvidence().find(row => row.path === records[1]!.path)!;
  expect(evidence.playbackMediaId).toBe(assessedAliasId);
  expect(evidence.sourceDecisionMediaId).toBe(assessedAliasId);

  const knownPlayback = await request(app).get("/api/platform/films").query({ playback: "dolby-vision-only" }).expect(200);
  expect(knownPlayback.body.items.map((row: { id: number }) => row.id)).toContain(assessedAliasId);
  expect(knownPlayback.body.items.map((row: { id: number }) => row.id)).not.toContain(originalId);
  const unknownPlayback = await request(app).get("/api/platform/films").query({ playback: "unknown" }).expect(200);
  expect(unknownPlayback.body.items.map((row: { id: number }) => row.id)).toContain(originalId);
  expect(unknownPlayback.body.items.map((row: { id: number }) => row.id)).not.toContain(assessedAliasId);

  const knownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "replace-source" }).expect(200);
  expect(knownDecision.body.items.map((row: { id: number }) => row.id)).toContain(assessedAliasId);
  expect(knownDecision.body.items.map((row: { id: number }) => row.id)).not.toContain(originalId);
  const unknownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "unknown" }).expect(200);
  expect(unknownDecision.body.items.map((row: { id: number }) => row.id)).toContain(originalId);
  expect(unknownDecision.body.items.map((row: { id: number }) => row.id)).not.toContain(assessedAliasId);
});

it("keeps stale path evidence unknown for a newly imported alias generation", async () => {
  const { app, media, records } = await fixture(true);
  const assessed = records[1]!;
  const oldId = media.queryItems({ search: "B end" })[0]!.id;
  media.upsertMany([{ ...assessed, instanceId: "secondary", externalMediaId: "b-end-new-generation",
    title: "B end newly imported", sizeBytes: 2500, lastImportedAt: "2026-10-12T00:00:00Z", updatedAt: "2026-10-12T00:00:00Z" }]);
  const newId = media.queryItems({ search: "B end newly imported" })[0]!.id;

  const knownPlayback = await request(app).get("/api/platform/films").query({ playback: "dolby-vision-only", search: "B end" }).expect(200);
  expect(knownPlayback.body.items.map((row: { id: number }) => row.id)).not.toContain(oldId);
  expect(knownPlayback.body.items.map((row: { id: number }) => row.id)).not.toContain(newId);
  const unknownPlayback = await request(app).get("/api/platform/films").query({ playback: "unknown", search: "B end" }).expect(200);
  expect(unknownPlayback.body.items.map((row: { id: number }) => row.id)).toEqual(expect.arrayContaining([oldId, newId]));

  const knownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "replace-source", search: "B end" }).expect(200);
  expect(knownDecision.body.items.map((row: { id: number }) => row.id)).not.toContain(oldId);
  expect(knownDecision.body.items.map((row: { id: number }) => row.id)).not.toContain(newId);
  const unknownDecision = await request(app).get("/api/platform/films").query({ sourceDecision: "unknown", search: "B end" }).expect(200);
  expect(unknownDecision.body.items.map((row: { id: number }) => row.id)).toEqual(expect.arrayContaining([oldId, newId]));
});

it("applies the same episode population to series summaries and selected series detail", async () => {
  const { app, media, records } = await fixture();
  media.upsertMany([0, 1].map(index => ({ ...records[index]!, externalMediaId: `episode-${index}`, title: "Filtered series",
    source: "sonarr" as const, mediaType: "episode" as const, seriesExternalId: "123", secondaryTitle: `S01E0${index + 1}`,
    path: `/TV/Filtered series/S01E0${index + 1}.mkv`, resolution: index === 0 ? "4K" : "1080p" })));
  const query = { resolution: "2160p", hdr: "unknown", workflow: "assessment-pending", importedFrom: "2026-10-01", importedTo: "2026-10-02" };
  const list = await request(app).get("/api/platform/series").query({ ...query, includeItems: false }).expect(200);
  expect(list.body.series).toHaveLength(1);
  expect(list.body.selectedSeries).not.toHaveProperty("items");
  const detail = await request(app).get("/api/platform/series/detail").query({ ...query, selectedId: list.body.activeSeriesId }).expect(200);
  expect(detail.body.selectedSeries.items.map((item: { secondaryTitle: string }) => item.secondaryTitle)).toEqual(["S01E01"]);
});

it("projects recent imports from current generation evidence without claiming a queued task has started", async () => {
  const { media, quality, records, readModel, db } = await fixture();
  const changes = () => (db.prepare("SELECT total_changes() AS count").get() as { count: number }).count;
  const before = changes();
  const imported = readModel.listSettings().recentImports!.find(item => item.title === "A boundary")!;
  expect(imported.importPipeline).toMatchObject({ stage: "analyzed", receipt: "unknown" });
  expect(imported.importPipeline?.evidenceAt).not.toBeNull();
  expect(changes()).toBe(before);
  quality.recordTranscodeResult({ externalRunId: "import-queue-proof", state: "queued", sourcePath: records[0]!.path,
    sourceSizeBytes: records[0]!.sizeBytes, sourceImportedAt: records[0]!.lastImportedAt });
  const queued = readModel.listSettings().recentImports!.find(item => item.title === "A boundary")!;
  expect(queued.importPipeline).toMatchObject({ stage: "admitted", label: "Aangeboden" });
  expect(queued.importPipeline?.reason).toContain("nog niet bewezen");
  media.upsertMany([{ ...records[0]!, sizeBytes: 1250, lastImportedAt: "2026-10-11T02:00:00Z", updatedAt: "2026-10-11T02:00:00Z" }]);
  const replaced = readModel.listSettings().recentImports!.find(item => item.title === "A boundary")!;
  expect(replaced.importPipeline).toMatchObject({ stage: "catalogued", reportItemId: null, evidenceAt: "2026-10-11T02:00:00Z" });
});

it("labels a native AV1 import as present without implying an operator retention decision", async () => {
  const { db, quality, readModel, records } = await fixture();
  db.prepare("UPDATE quality_assessments SET codec = 'av1' WHERE path = @path").run({ path: records[4]!.path });
  quality.invalidateWorkflowCache();

  const item = readModel.listSettings().recentImports!.find(row => row.title === "E SDR")!;
  expect(item.lifecycle).toMatchObject({ stage: "native-av1", label: "AV1 aanwezig" });
  expect(item.importPipeline).toMatchObject({ stage: "retained", label: "Al AV1" });
});

it("selects recent known imports before limiting even when many non-imported records were updated", async () => {
  const { media, records, readModel } = await fixture();
  media.upsertMany(Array.from({ length: 30 }, (_, index) => ({ ...records[0]!, externalMediaId: `noise-${index}`,
    title: `Not imported ${index}`, path: `/noise/${index}.mkv`, lastImportedAt: null, updatedAt: "2026-10-12T00:00:00Z" })));
  const recent = readModel.listSettings().recentImports!;
  expect(recent).toHaveLength(4);
  expect(recent.map(item => item.title)).toContain("A boundary");
  expect(recent.every(item => item.importPipeline?.receipt === "unknown")).toBe(true);
});
