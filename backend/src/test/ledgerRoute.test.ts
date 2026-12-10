import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createLedgerRouter } from "../routes/ledger";
import { createStatisticsService } from "../services/statisticsService";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

function app() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany(["Alpha", "Beta", "Gamma"].map((title, index) => ({
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title,
    secondaryTitle: null, codecRaw: "H264", codecNormalized: index === 2 ? ("av1" as const) : ("h264" as const),
    status: index === 2 ? ("av1" as const) : ("non-av1" as const), resolution: "1080p", sizeBytes: 1_000,
    path: `/movies/${title}.mkv`, qualityProfile: "HD-1080p", externalMediaId: `movie-${index}`,
    updatedAt: "2026-08-30T08:00:00.000Z", lastImportedAt: "2026-08-30T08:00:00.000Z",
  })));
  const quality = createQualityControlRepository(database);
  const server = express();
  server.use("/api/platform/ledger", createLedgerRouter({ repository: createConversionLedgerRepository(database) }));
  cleanup.push(() => database.close());
  return { database, quality, server };
}

describe("GET /api/platform/ledger", () => {
  it("drills UTC statistics days into the same historical attempts, including orphaned runs", async () => {
    const { server, database, quality } = app();
    const day = new Date().toISOString().slice(0, 10);
    const from = `${day}T00:00:00.000Z`;
    const before = new Date(Date.parse(from) + 86400000).toISOString();
    for (let index = 0; index < 55; index++) {
      quality.recordTranscodeResult({ externalRunId: `attempt-${index.toString().padStart(2, "0")}`, sourcePath: "/movies/Alpha.mkv", sourceSizeBytes: index + 1,
        state: index === 0 ? "completed" : "failed", failureCode: index > 1 ? "encode-command-failed" : undefined,
        preservationReason: index === 1 ? "quality-size-tradeoff" : undefined, completedAt: `${day}T12:00:00Z` });
    }
    quality.recordTranscodeResult({ externalRunId: "outside", sourcePath: "/movies/Alpha.mkv", state: "failed", completedAt: before });
    database.prepare("UPDATE transcode_runs SET media_id=NULL WHERE external_run_id='attempt-54'").run();
    const trend = createStatisticsService(database).get().trend.find(row => row.day === day)!;
    const query = { completedFrom: from, completedBefore: before };
    const list = await request(server).get("/api/platform/ledger/attempts").query(query).expect(200);
    expect(list.body.page).toMatchObject({ total: trend.runs, limit: 50, hasMore: true });
    expect(list.body.page.total).toBe(55);
    expect(list.body.items).toHaveLength(50);
    const next = await request(server).get("/api/platform/ledger/attempts").query({ ...query, offset: 50 }).expect(200);
    expect(next.body.items).toHaveLength(5);
    expect(new Set([...list.body.items, ...next.body.items].map(row => row.id)).size).toBe(55);
    for (const outcome of ["completed", "retained", "failed"] as const) {
      const selected = await request(server).get("/api/platform/ledger/attempts").query({ ...query, outcome }).expect(200);
      expect(selected.body.page.total).toBe(trend[outcome]);
    }
    const failures = await request(server).get("/api/platform/ledger/attempts").query({ ...query, failureCode: "encode-command-failed" }).expect(200);
    expect(failures.body.page.total).toBe(53);
    expect(failures.body.failureCodes).toContain("encode-command-failed");
    const unspecified = await request(server).get("/api/platform/ledger/attempts").query({ ...query, failureCode: "unspecified" }).expect(200);
    expect(unspecified.body.page.total).toBe(0); // Completed/retained without a code are not uncategorized failures.
    await request(server).get("/api/platform/ledger/attempts?limit=51").expect(400);
    await request(server).get("/api/platform/ledger/attempts?outcome=converted").expect(400);
    await request(server).get("/api/platform/ledger/attempts").query({ completedFrom: before, completedBefore: from }).expect(400);
  });
  it("sorts attempt activity by instants, searches by run ID and keeps empty-page totals", async () => {
    const { server, quality } = app();
    quality.recordTranscodeResult({ externalRunId: "earlier", sourcePath: "/movies/Alpha.mkv", state: "failed", completedAt: "2026-10-11T13:00:00+02:00" });
    quality.recordTranscodeResult({ externalRunId: "later", sourcePath: "/movies/Alpha.mkv", state: "failed", completedAt: "2026-10-11T12:00:00Z" });
    const all = await request(server).get("/api/platform/ledger/attempts").expect(200);
    expect(all.body.items.map((row: { id: string }) => row.id)).toEqual(["later", "earlier"]);
    const empty = await request(server).get("/api/platform/ledger/attempts?offset=50").expect(200);
    expect(empty.body.page.total).toBe(2);
    const selected = await request(server).get("/api/platform/ledger/attempts?search=earlier").expect(200);
    expect(selected.body.page.total).toBe(1);
  });
  it("exports the complete filtered selection independently of page size", async () => {
    const { server } = app();
    const response = await request(server).get("/api/platform/ledger/export.csv?limit=1&offset=1&currentCodec=h264&sort=title&direction=asc").expect(200);
    expect(response.text).toContain("Alpha");
    expect(response.text).toContain("Beta");
    expect(response.text).not.toContain("Gamma");
    expect(response.headers["content-type"]).toContain("text/csv");
  });
  it("leaves unknown realized savings empty in CSV even for verified output", async () => {
    const { server, quality, database } = app();
    database.prepare("UPDATE media_items SET codec_normalized = 'av1' WHERE title = 'Alpha'").run();
    quality.recordTranscodeResult({ externalRunId: "missing-source-size", sourcePath: "/movies/Alpha.mkv", outputSizeBytes: 1000, outputCodec: "av1", state: "completed", completedAt: "2026-08-30T09:00:00Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } });
    const list = await request(server).get("/api/platform/ledger?origin=converted").expect(200);
    expect(list.body.items).toHaveLength(1);
    const response = await request(server).get("/api/platform/ledger/export.csv?origin=converted").expect(200);
    expect(response.text.split("\r\n")[1].split(",")[7]).toBe("");
  });
  it("validates date bounds and filters instants before pagination", async () => {
    const { server, quality } = app();
    for (const [title, id, completedAt] of [["Alpha", "a", "2026-08-30T23:30:00Z"], ["Beta", "b", "2026-08-31T01:00:00+02:00"]]) {
      quality.recordTranscodeResult({ externalRunId: id, sourcePath: `/movies/${title}.mkv`, sourceSizeBytes: 1000, state: "failed", completedAt });
    }
    const response = await request(server).get("/api/platform/ledger").query({ completedFrom: "2026-08-30T23:15:00Z", completedBefore: "2026-08-31T00:00:00Z", limit: 1 }).expect(200);
    expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(["Alpha"]);
    expect(response.body.page.total).toBe(1);
    await request(server).get("/api/platform/ledger?completedFrom=banana").expect(400);
    await request(server).get("/api/platform/ledger").query({ completedFrom: "2026-08-31T00:00:00Z", completedBefore: "2026-08-30T00:00:00Z" }).expect(400);
  });
  it("keeps historical evidence distinct from the current generation and returns actual QC scope", async () => {
    const { server, quality, database } = app();
    quality.recordTranscodeResult({ externalRunId: "old-failure", sourcePath: "/movies/Alpha.mkv", sourceSizeBytes: 999, state: "failed", completedAt: "2026-08-29T09:00:00Z" });
    quality.recordTranscodeResult({ externalRunId: "current-run", sourcePath: "/movies/Alpha.mkv", sourceSizeBytes: 2000, outputSizeBytes: 1000, sourceCodec: "h264", outputCodec: "av1", state: "completed", completedAt: "2026-08-30T09:00:00Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } });
    database.prepare("UPDATE media_items SET codec_normalized = 'av1' WHERE title = 'Alpha'").run();
    const list = await request(server).get("/api/platform/ledger?search=Alpha").expect(200);
    const response = await request(server).get(`/api/platform/ledger/${list.body.items[0].mediaId}/evidence`).expect(200);
    expect(response.body.currentRunId).toBe("current-run");
    expect(response.body.attempts.find((run: { id: string }) => run.id === "old-failure").current).toBe(false);
    expect(response.body.attempts.find((run: { id: string }) => run.id === "current-run")).toMatchObject({ current: true, comparisons: [{ meanScore: 97, passed: true, scope: "sampled-aggregate", sampleCount: 5 }], validation: { hdr: 1, audio: 1, subtitles: 1, container: 1 } });
    await request(server).get("/api/platform/ledger/999999/evidence").expect(404);
    await request(server).get("/api/platform/ledger/no/evidence").expect(400);
  });
  it("validates sort options and applies descending title order across pages", async () => {
    const { server } = app();
    const response = await request(server).get("/api/platform/ledger?sort=title&direction=desc&limit=1&offset=1").expect(200);
    expect(response.body.items[0].title).toBe("Beta");
    await request(server).get("/api/platform/ledger?sort=unsafe").expect(400);
    await request(server).get("/api/platform/ledger?direction=sideways").expect(400);
  });
  it("returns a bounded page with the total behind it", async () => {
    const response = await request(app().server).get("/api/platform/ledger?limit=2").expect(200);

    expect(response.body.items).toHaveLength(2);
    expect(response.body.page).toMatchObject({ limit: 2, offset: 0, total: 3, hasMore: true });
  });

  it("filters on origin so the native AV1 files can be told apart", async () => {
    const response = await request(app().server).get("/api/platform/ledger?origin=native-av1").expect(200);

    expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(["Gamma"]);
  });

  it("reports the source codec a converted file came from", async () => {
    const { database, quality, server } = app();
    database.prepare("UPDATE media_items SET codec_normalized = 'av1', status = 'av1' WHERE path = '/movies/Alpha.mkv'").run();
    quality.recordTranscodeResult({
      externalRunId: "run-1", sourcePath: "/movies/Alpha.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 2_000, outputSizeBytes: 1_000,
      completedAt: "2026-08-30T09:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    const response = await request(server).get("/api/platform/ledger?origin=converted").expect(200);

    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0]).toMatchObject({ title: "Alpha", sourceCodec: "h264", outputCodec: "av1" });
    expect(response.body.summary).toMatchObject({ verifiedConversions: 1, savedBytes: 1000, sourceBytes: 2000, savingPercent: 50 });
    const later = await request(server).get("/api/platform/ledger?origin=converted&offset=50").expect(200);
    expect(later.body.items).toEqual([]);
    expect(later.body.page.total).toBe(1);
    expect(later.body.summary.savedBytes).toBe(1000);
    const filtered = await request(server).get("/api/platform/ledger?origin=native-av1").expect(200);
    expect(filtered.body.summary).toMatchObject({ verifiedConversions: 0, savedBytes: 0 });
  });

  it("rejects a nonsense filter instead of silently ignoring it", async () => {
    await request(app().server).get("/api/platform/ledger?origin=banana").expect(400);
  });

  it("filters the current codec even when no conversion source codec exists", async () => {
    const { server } = app();
    const response = await request(server).get("/api/platform/ledger?currentCodec=av1").expect(200);
    expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(["Gamma"]);
    expect(response.body.page.total).toBe(1);
    const source = await request(server).get("/api/platform/ledger?sourceCodec=av1").expect(200);
    expect(source.body.items).toHaveLength(0);
  });
});
