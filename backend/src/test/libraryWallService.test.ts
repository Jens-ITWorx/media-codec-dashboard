import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { getSeriesIdFromGroupKey } from "../domain/seriesGrouping";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import { createLibraryWallService } from "../services/libraryWallService";
import { createStatisticsService } from "../services/statisticsService";

const databases: ReturnType<typeof createDatabaseConnection>[] = [];
afterEach(() => { while (databases.length > 0) databases.pop()?.close(); });

const GB = 1_000_000_000;

function setup() {
  const database = createDatabaseConnection(":memory:");
  databases.push(database);
  runMigrations(database);
  const media = createMediaRepository(database);
  const service = createLibraryWallService(database, { getRevision: () => media.getRevision() });
  return { database, media, service };
}

function film(over: Partial<MediaRecordInput> & { path: string; externalMediaId: string }): MediaRecordInput {
  return {
    source: "radarr", mediaType: "movie", title: "Film", secondaryTitle: "2012",
    codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "2160p", sizeBytes: 5 * GB,
    qualityProfile: "Remux", posterUrl: null,
    updatedAt: "2026-08-26T10:00:00.000Z", lastImportedAt: "2026-08-26T10:00:00.000Z",
    ...over,
  };
}

function episode(over: Partial<MediaRecordInput> & { path: string; externalMediaId: string }): MediaRecordInput {
  return {
    source: "sonarr", mediaType: "episode", title: "Serie", secondaryTitle: "S01E01", seriesExternalId: "132",
    codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 2 * GB,
    qualityProfile: "WEB-DL", posterUrl: null,
    updatedAt: "2026-08-26T10:00:00.000Z", lastImportedAt: "2026-08-26T10:00:00.000Z",
    ...over,
  };
}

describe("library wall service", () => {
  it("counts a shared multi-episode file once", () => {
    const { media, service } = setup();
    media.upsertMany([
      episode({ path: "/series/Show/Shared.mkv", externalMediaId: "e1", sizeBytes: 10 * GB }),
      episode({ path: "/series/show/shared.MKV", externalMediaId: "e2", secondaryTitle: "S01E02", sizeBytes: 10 * GB, updatedAt: "2026-08-26T10:01:00.000Z" }),
    ]);

    const wall = service.get();

    expect(wall.totals.series.bytes).toBe(10 * GB);
    expect(wall.totals.series.count).toBe(1);
    expect(wall.series).toHaveLength(1);
    expect(wall.series[0].bytes).toBe(10 * GB);
    expect(wall.series[0].episodes).toBe(2);
  });

  it("matches statistics totals", () => {
    const { database, media, service } = setup();
    media.upsertMany([
      film({ path: "/m/a.mkv", externalMediaId: "m1", title: "A", codecNormalized: "av1", status: "av1", sizeBytes: 4 * GB }),
      film({ path: "/m/b.mkv", externalMediaId: "m2", title: "B", codecNormalized: "h265", status: "non-av1", sizeBytes: 30 * GB }),
      film({ path: "/m/c.mkv", externalMediaId: "m3", title: "C", codecNormalized: "h264", status: "non-av1", sizeBytes: 7 * GB }),
      film({ path: "/m/d.mkv", externalMediaId: "m4", title: "D", codecNormalized: "unknown", status: "unknown", sizeBytes: 3 * GB }),
      episode({ path: "/s/1.mkv", externalMediaId: "e1", codecNormalized: "av1", status: "av1", sizeBytes: 1 * GB }),
      episode({ path: "/s/2.mkv", externalMediaId: "e2", codecNormalized: "h265", sizeBytes: 2 * GB }),
      episode({ path: "/s/3.mkv", externalMediaId: "e3", codecNormalized: "h264", sizeBytes: 3 * GB }),
      episode({ path: "/s/4.mkv", externalMediaId: "e4", codecNormalized: "unknown", status: "unknown", sizeBytes: 5 * GB }),
      film({ path: "/m/e.mkv", externalMediaId: "m5", title: "E", codecNormalized: "other", status: "non-av1", sizeBytes: 2 * GB }),
      episode({ path: "/s/o.mkv", externalMediaId: "e7", codecNormalized: "other", sizeBytes: 4 * GB }),
      episode({ path: "/s/shared.mkv", externalMediaId: "e5", sizeBytes: 6 * GB }),
      episode({ path: "/S/SHARED.mkv", externalMediaId: "e6", secondaryTitle: "S01E06", sizeBytes: 6 * GB, updatedAt: "2026-08-26T10:05:00.000Z" }),
    ]);

    const stats = createStatisticsService(database).get();
    const bytesOf = (key: string) => stats.distributions.codecs.find((row) => row.key === key)?.bytes ?? 0;
    const wall = service.get();

    expect(wall.totals.bytes).toBe(stats.library.totalBytes);
    expect(wall.totals.av1Bytes).toBe(bytesOf("AV1"));
    expect(wall.totals.hevcBytes).toBe(bytesOf("H265"));
    expect(wall.totals.h264Bytes).toBe(bytesOf("H264"));
    const rest = stats.distributions.codecs
      .filter((row) => !["AV1", "H265", "H264"].includes(row.key))
      .reduce((sum, row) => sum + row.bytes, 0);
    expect(wall.totals.otherBytes + wall.totals.unknownBytes).toBe(rest);
    expect(wall.totals.otherBytes).toBe(6 * GB);
    expect(wall.totals.unknownBytes).toBe(8 * GB);
    expect(wall.films.find((entry) => entry.title === "E")?.codec).toBe("other");
    expect(wall.totals.films).toEqual({ count: 5, bytes: 46 * GB });
    expect(wall.totals.series.bytes).toBe(stats.library.totalBytes - 46 * GB);
  });

  it("counts logical episodes like /series while bytes stay physical", () => {
    const { media, service } = setup();
    media.upsertMany([
      episode({ path: "/s/shared.mkv", externalMediaId: "e1", sizeBytes: 10 * GB }),
      episode({ path: "/s/shared.mkv", externalMediaId: "e2", secondaryTitle: "S01E02", sizeBytes: 10 * GB, updatedAt: "2026-08-26T10:01:00.000Z" }),
      episode({ path: "/s/three.mkv", externalMediaId: "e3", secondaryTitle: "S01E03", sizeBytes: null }),
    ]);

    const [series] = service.get().series;
    const [summary] = media.querySeriesSummaries({});

    expect(series.episodes).toBe(3);
    expect(series.episodes).toBe(summary.episodeCount);
    expect(series.bytes).toBe(10 * GB);
  });

  it("gives a path shared by two series to exactly one of them", () => {
    const { media, service } = setup();
    media.upsertMany([
      episode({ path: "/s/shared.mkv", externalMediaId: "e1", seriesExternalId: "1", title: "Een", sizeBytes: 10 * GB }),
      episode({ path: "/s/shared.mkv", externalMediaId: "e2", seriesExternalId: "2", title: "Twee", sizeBytes: 10 * GB, updatedAt: "2026-08-26T10:01:00.000Z" }),
    ]);

    const wall = service.get();

    expect(wall.series).toHaveLength(1);
    expect(wall.series[0].bytes).toBe(10 * GB);
    expect(wall.totals.series.bytes).toBe(10 * GB);
  });

  it("leaves unsized rows off the wall", () => {
    const { media, service } = setup();
    media.upsertMany([
      film({ path: "/m/a.mkv", externalMediaId: "m1", title: "Sized", sizeBytes: 4 * GB }),
      film({ path: "/m/b.mkv", externalMediaId: "m2", title: "Unsized", sizeBytes: null }),
      episode({ path: "/s/1.mkv", externalMediaId: "e1", sizeBytes: 2 * GB }),
      episode({ path: "/s/2.mkv", externalMediaId: "e2", sizeBytes: 0 }),
    ]);

    const wall = service.get();

    expect(wall.films.map((entry) => entry.title)).toEqual(["Sized"]);
    expect(wall.unsized).toEqual({ films: 1, episodes: 1 });
    expect(wall.totals.bytes).toBe(6 * GB);
    expect(wall.series[0].episodes).toBe(2);
  });

  it("keeps unknown codec unknown", () => {
    const { media, service } = setup();
    media.upsertMany([
      film({ path: "/m/a.mkv", externalMediaId: "m1", codecRaw: null, codecNormalized: "unknown", status: "unknown", sizeBytes: 3 * GB }),
    ]);

    const wall = service.get();

    expect(wall.films[0]).toMatchObject({ status: "unknown", codec: "unknown" });
    expect(wall.totals.unknownBytes).toBe(3 * GB);
    expect(wall.totals.av1Bytes).toBe(0);
  });

  it("uses the series id of /series", () => {
    const { media, service } = setup();
    media.upsertMany([episode({ path: "/s/1.mkv", externalMediaId: "e1", posterUrl: "/api/artwork/x" })]);

    const [series] = service.get().series;
    const [summary] = media.querySeriesSummaries({});

    expect(series.id).toBe(getSeriesIdFromGroupKey("v1:sonarr:default:132"));
    expect(series.id).toBe(summary.id);
    expect(series.posterUrl).toBe("/api/artwork/x");
  });

  it("caches until the revision changes", () => {
    const { media, service } = setup();
    media.upsertMany([film({ path: "/m/a.mkv", externalMediaId: "m1" })]);

    const first = service.get();
    expect(service.get()).toBe(first);

    media.upsertMany([film({ path: "/m/b.mkv", externalMediaId: "m2", title: "Twee", updatedAt: "2026-09-01T00:00:00.000Z" })]);
    const second = service.get();

    expect(second).not.toBe(first);
    expect(second.films).toHaveLength(2);
  });

  it("never exposes paths", () => {
    const { media, service } = setup();
    media.upsertMany([
      film({ path: "/mnt/user/Movies/Geheim Pad/film.mkv", externalMediaId: "m1" }),
      episode({ path: "/mnt/user/Series/Geheim Pad/aflevering.mkv", externalMediaId: "e1" }),
    ]);

    const json = JSON.stringify(service.get());

    expect(json).not.toContain("Geheim Pad");
    expect(json).not.toContain("film.mkv");
  });
});
