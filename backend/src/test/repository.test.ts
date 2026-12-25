import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { resolveMigrationsDirectory, runMigrations } from "../db/migrate";
import {
  createMediaRepository,
  type MediaRecordInput,
} from "../repositories/mediaRepository";
import {
  createSyncStateRepository,
  type SyncStateRecord,
} from "../repositories/syncStateRepository";
import {
  createWebhookEventRepository,
  type WebhookEventInput,
} from "../repositories/webhookEventRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";

const openConnections: Array<{ close: () => void }> = [];

function createTestDatabase() {
  const database = createDatabaseConnection(":memory:");
  openConnections.push(database);
  runMigrations(database);
  return database;
}

afterEach(() => {
  while (openConnections.length > 0) {
    openConnections.pop()?.close();
  }
});

describe("repository-backed SQLite persistence", () => {
  it("tracks applied migrations and does not replay them on a second run", () => {
    const database = createTestDatabase();

    runMigrations(database);

    const appliedCount = database
      .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
      .get() as { count: number };

    expect(appliedCount.count).toBe(53);
  });

  it("uses the case-insensitive media path index for quality assessment linking", () => {
    const database = createTestDatabase();
    const plan = database.prepare(`
      EXPLAIN QUERY PLAN
      SELECT id FROM media_items
      WHERE path = ? COLLATE NOCASE
      ORDER BY updated_at DESC LIMIT 1
    `).all("/Films/example.mkv") as Array<{ detail: string }>;

    expect(plan.some((step) => step.detail.includes("idx_media_items_path_nocase_updated"))).toBe(true);
  });

  it("indexes canonical identity lookups without changing path comparison semantics", () => {
    const database = createTestDatabase();
    const expression = "lower(rtrim(replace(path, char(92), '/'), '/'))";
    const lookup = `SELECT id FROM media_items WHERE ${expression} IN (SELECT value FROM json_each(?)) ORDER BY id ASC`;
    const plan = database.prepare(`EXPLAIN QUERY PLAN ${lookup}`).all(JSON.stringify(["/media/example.mkv"])) as Array<{ detail: string }>;
    expect(plan.some((step) => /^SEARCH media_items USING (?:COVERING )?INDEX idx_media_items_canonical_path \(<expr>=\?\)/.test(step.detail))).toBe(true);
    // Include case/slash aliases, non-ASCII case and embedded NULs: the
    // optimization must retain the original SQLite expression's exact results.
    const insert = database.prepare(`INSERT INTO media_items (source, instance_id, external_media_id, media_type, title, codec_normalized, status, path, updated_at)
      VALUES ('radarr', 'default', ?, 'movie', 'Identity fixture', 'h265', 'non-av1', ?, '2026-10-18')`);
    ["\\media\\Example.mkv", "/MEDIA/EXAMPLE.MKV/", "/media/Ä.mkv", "/media/ä.mkv", "/media/a\u0000b.mkv", "/media/a\u0000c.mkv"].forEach((path, i) => insert.run(String(i), path));
    const keys = JSON.stringify(["/media/example.mkv", "/media/Ä.mkv", "/media/a\u0000b.mkv"]);
    const indexed = database.prepare(lookup).all(keys);
    const scanned = database.prepare(lookup.replace("FROM media_items", "FROM media_items NOT INDEXED")).all(keys);
    expect(indexed).toEqual(scanned);
    expect(indexed).toHaveLength(4);
    runMigrations(database);
    expect(database.prepare(lookup).all(keys)).toEqual(indexed);
  });

  it("falls back from a compiled dist/db directory to src/db/migrations", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-migrations-"));
    const srcMigrationsDirectory = join(tempRoot, "src", "db", "migrations");
    const simulatedDistDirectory = join(tempRoot, "dist", "db");

    mkdirSync(srcMigrationsDirectory, { recursive: true });
    mkdirSync(simulatedDistDirectory, { recursive: true });
    writeFileSync(join(srcMigrationsDirectory, "001_test.sql"), "SELECT 1;");

    expect(resolveMigrationsDirectory(simulatedDistDirectory)).toBe(srcMigrationsDirectory);
  });

  it("persists and updates media items", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    const initialRecords: MediaRecordInput[] = [
      {
        source: "radarr",
        mediaType: "movie",
        title: "Arrival",
        secondaryTitle: null,
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        sizeBytes: 4_000_000_000,
        path: "/movies/arrival.mkv",
        qualityProfile: "Ultra-HD",
        externalMediaId: "movie-42",
        updatedAt: "2026-07-09T15:00:00.000Z",
        lastImportedAt: "2026-07-09T14:59:00.000Z",
      },
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Severance",
        secondaryTitle: "S01E01",
        codecRaw: "x264",
        codecNormalized: "h264",
        status: "non-av1",
        resolution: "1080p",
        sizeBytes: 1_250_000_000,
        path: "/tv/severance/s01e01.mkv",
        qualityProfile: "HD-1080p",
        externalMediaId: "episode-101",
        updatedAt: "2026-07-09T15:01:00.000Z",
        lastImportedAt: null,
      },
    ];

    repository.upsertMany(initialRecords);

    expect(repository.listAll()).toEqual([
      {
        id: expect.any(Number),
        ...initialRecords[0],
        instanceId: "default",
        seriesExternalId: null,
        posterUrl: null,
        backdropUrl: null,
      },
      {
        id: expect.any(Number),
        ...initialRecords[1],
        instanceId: "default",
        seriesExternalId: null,
        posterUrl: null,
        backdropUrl: null,
      },
    ]);

    repository.upsertMany([
      {
        ...initialRecords[1],
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        sizeBytes: 1_500_000_000,
        updatedAt: "2026-07-09T16:30:00.000Z",
        lastImportedAt: "2026-07-09T16:00:00.000Z",
      },
    ]);

    expect(repository.listAll()).toEqual([
      {
        id: expect.any(Number),
        ...initialRecords[0],
        instanceId: "default",
        seriesExternalId: null,
        posterUrl: null,
        backdropUrl: null,
      },
      {
        id: expect.any(Number),
        ...initialRecords[1],
        instanceId: "default",
        seriesExternalId: null,
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        sizeBytes: 1_500_000_000,
        updatedAt: "2026-07-09T16:30:00.000Z",
        lastImportedAt: "2026-07-09T16:00:00.000Z",
        posterUrl: null,
        backdropUrl: null,
      },
    ]);
  });

  it("keeps the media revision stable when only the observation timestamp changes", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);
    const record: MediaRecordInput = {
      source: "sonarr",
      mediaType: "episode",
      title: "Severance",
      secondaryTitle: "S01E01",
      codecRaw: "HEVC",
      codecNormalized: "h265",
      status: "non-av1",
      resolution: "1080p",
      sizeBytes: 1_250_000_000,
      path: "/tv/severance/s01e01.mkv",
      qualityProfile: "HD-1080p",
      externalMediaId: "episode-101",
      updatedAt: "2026-07-09T15:01:00.000Z",
      lastImportedAt: "2026-07-09T14:59:00.000Z",
    };

    expect(repository.upsertMany([record])).toBe(1);
    const revision = repository.getRevision();

    expect(repository.upsertMany([{
      ...record,
      updatedAt: "2026-07-09T16:01:00.000Z",
    }])).toBe(0);
    expect(repository.getRevision()).toEqual(revision);
    expect(repository.listAll()[0].updatedAt).toBe("2026-07-09T15:01:00.000Z");
  });

  it("puts a title that carries the search words before one that only matches on its path", () => {
    const repository = createMediaRepository(createTestDatabase());
    const base = { source: "sonarr" as const, mediaType: "episode" as const, secondaryTitle: "S01E01", codecRaw: "x264", codecNormalized: "h264" as const,
      status: "non-av1" as const, resolution: "1080p", sizeBytes: 1, qualityProfile: "HD", updatedAt: "2026-07-09T15:00:00.000Z", lastImportedAt: null };
    repository.upsertMany([
      { ...base, title: "Chicago Fire", path: "/tv/Chicago Fire/Season 01/Chicago Fire - S01E01 - Walking Wounded.mkv", externalMediaId: "a" },
      { ...base, title: "The Walking Dead", path: "/tv/The Walking Dead/Season 01/TWD - S01E01.mkv", externalMediaId: "b" },
      { ...base, title: "Walking with Dinosaurs", path: "/tv/WWD/Season 01/WWD - S01E01.mkv", externalMediaId: "c" },
    ]);
    expect(repository.queryItems({ search: "walking", order: "films" }).map((item) => item.title))
      .toEqual(["Walking with Dinosaurs", "The Walking Dead", "Chicago Fire"]);
    expect(repository.countItems({ search: "walking" })).toBe(3);
  });

  it("queries and counts filtered media pages directly in SQLite", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    repository.upsertMany([
      {
        source: "radarr",
        mediaType: "movie",
        title: "Arrival",
        secondaryTitle: "2016",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        sizeBytes: 4_000_000_000,
        path: "/movies/Arrival.2016.mkv",
        qualityProfile: "Ultra-HD",
        externalMediaId: "movie-arrival",
        updatedAt: "2026-07-09T15:00:00.000Z",
        lastImportedAt: "2026-07-09T14:59:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Dune",
        secondaryTitle: "2024",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 9_000_000_000,
        path: "/movies/Dune.2024.mkv",
        qualityProfile: "WEBDL-2160p",
        externalMediaId: "movie-dune",
        updatedAt: "2026-07-09T15:01:00.000Z",
        lastImportedAt: "2026-07-09T15:00:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Mystery File",
        secondaryTitle: "2025",
        codecRaw: "MPEG4",
        codecNormalized: "unknown",
        status: "unknown",
        resolution: null,
        sizeBytes: null,
        path: "/movies/Mystery.File.2025.mkv",
        qualityProfile: "HD-1080p",
        externalMediaId: "movie-mystery",
        updatedAt: "2026-07-09T15:02:00.000Z",
        lastImportedAt: null,
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Scream",
        secondaryTitle: "1996",
        codecRaw: "x264",
        codecNormalized: "h264",
        status: "non-av1",
        resolution: "1080p",
        sizeBytes: 5_000_000_000,
        path: "/movies/Scream.1996.mkv",
        qualityProfile: "Bluray-1080p",
        externalMediaId: "movie-scream",
        updatedAt: "2026-07-09T15:03:00.000Z",
        lastImportedAt: "2026-07-09T15:03:00.000Z",
      },
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Dune Prophecy",
        secondaryTitle: "S01E01",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 2_500_000_000,
        path: "/tv/Dune Prophecy/Season 01/Dune Prophecy - S01E01.mkv",
        qualityProfile: "WEBDL-2160p",
        externalMediaId: "episode-dune-prophecy",
        updatedAt: "2026-07-09T15:04:00.000Z",
        lastImportedAt: "2026-07-09T15:04:00.000Z",
      },
    ]);

    expect(
      repository.countItems({
        codec: "h265",
        mediaType: "movie",
        search: "dune",
        source: "radarr",
        status: "non-av1",
      }),
    ).toBe(1);

    expect(
      repository
        .queryItems({
          limit: 2,
          mediaType: "movie",
          offset: 1,
          order: "priorities",
          priorityOnly: true,
          source: "radarr",
        })
        .map((item) => item.title),
    ).toEqual(["Scream", "Mystery File"]);

    expect(
      repository.countItems({
        mediaType: "movie",
        priorityOnly: true,
        source: "radarr",
      }),
    ).toBe(3);
  });

  it("orders priorities by conversion impact before title order", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    repository.upsertMany([
      {
        source: "radarr",
        mediaType: "movie",
        title: "A Small AVC File",
        secondaryTitle: "2024",
        codecRaw: "x264",
        codecNormalized: "h264",
        status: "non-av1",
        resolution: "1080p",
        sizeBytes: 1_000_000_000,
        path: "/movies/A.Small.AVC.File.2024.mkv",
        qualityProfile: "WEBDL-1080p",
        externalMediaId: "movie-small-avc",
        updatedAt: "2026-07-11T10:00:00.000Z",
        lastImportedAt: "2026-07-11T10:00:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Z Huge HEVC File",
        secondaryTitle: "2025",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 32_000_000_000,
        path: "/movies/Z.Huge.HEVC.File.2025.mkv",
        qualityProfile: "Bluray-2160p",
        externalMediaId: "movie-huge-hevc",
        updatedAt: "2026-07-11T10:01:00.000Z",
        lastImportedAt: "2026-07-11T10:01:00.000Z",
      },
    ]);

    expect(
      repository
        .queryItems({
          order: "priorities",
          priorityOnly: true,
        })
        .map((item) => item.title),
    ).toEqual(["Z Huge HEVC File", "A Small AVC File"]);
  });

  it("aggregates conversion storage impact directly in SQLite", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    repository.upsertMany([
      {
        source: "radarr",
        mediaType: "movie",
        title: "Arrival",
        secondaryTitle: "2016",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        sizeBytes: 4_000_000_000,
        path: "/movies/Arrival.2016.mkv",
        qualityProfile: "Ultra-HD",
        externalMediaId: "movie-arrival",
        updatedAt: "2026-07-11T10:00:00.000Z",
        lastImportedAt: "2026-07-11T10:00:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Dune",
        secondaryTitle: "2024",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 12_000_000_000,
        path: "/movies/Dune.2024.mkv",
        qualityProfile: "Bluray-2160p",
        externalMediaId: "movie-dune",
        updatedAt: "2026-07-11T10:01:00.000Z",
        lastImportedAt: "2026-07-11T10:01:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Scream",
        secondaryTitle: "1996",
        codecRaw: "x264",
        codecNormalized: "h264",
        status: "non-av1",
        resolution: "1080p",
        sizeBytes: 5_000_000_000,
        path: "/movies/Scream.1996.mkv",
        qualityProfile: "Bluray-1080p",
        externalMediaId: "movie-scream",
        updatedAt: "2026-07-11T10:02:00.000Z",
        lastImportedAt: "2026-07-11T10:02:00.000Z",
      },
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Mystery",
        secondaryTitle: "S01E01",
        codecRaw: "MPEG4",
        codecNormalized: "unknown",
        status: "unknown",
        resolution: null,
        sizeBytes: null,
        path: "/tv/Mystery/Season 01/Mystery - S01E01.mkv",
        qualityProfile: "HD-1080p",
        externalMediaId: "episode-mystery-1",
        updatedAt: "2026-07-11T10:03:00.000Z",
        lastImportedAt: null,
      },
    ]);

    expect(repository.getConversionInsightStats()).toEqual({
      av1SizeBytes: 4_000_000_000,
      h264BacklogSizeBytes: 5_000_000_000,
      h265BacklogSizeBytes: 12_000_000_000,
      nonAv1SizeBytes: 17_000_000_000,
      prioritySizeBytes: 17_000_000_000,
      totalSizeBytes: 21_000_000_000,
      unknownSizeBytes: 0,
    });
  });

  it("counts a multi-episode path only once in storage totals", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);
    repository.upsertMany(["S01E01", "S01E02"].map((secondaryTitle, index) => ({
      source: "sonarr" as const,
      instanceId: "default",
      mediaType: "episode" as const,
      title: "Double episode",
      secondaryTitle,
      codecRaw: "H264",
      codecNormalized: "h264" as const,
      status: "non-av1" as const,
      resolution: "1080p",
      sizeBytes: 2_000,
      path: "/tv/Double/S01E01-E02.mkv",
      qualityProfile: "WEB-DL",
      externalMediaId: `episode-${index + 1}`,
      updatedAt: "2026-08-30T08:00:00.000Z",
      lastImportedAt: "2026-08-30T08:00:00.000Z",
    })));

    expect(repository.getConversionInsightStats()).toMatchObject({
      totalSizeBytes: 2_000,
      nonAv1SizeBytes: 2_000,
      h264BacklogSizeBytes: 2_000,
    });
  });

  it("uses the lowest ID across case-insensitive physical path aliases", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);
    const baseRecord: Omit<MediaRecordInput, "title" | "codecRaw" | "codecNormalized" | "status" | "sizeBytes" | "path" | "externalMediaId"> = {
      source: "radarr",
      mediaType: "movie",
      secondaryTitle: null,
      resolution: "1080p",
      qualityProfile: "WEB-DL",
      updatedAt: "2026-10-18T10:00:00.000Z",
      lastImportedAt: null,
    };

    repository.upsertMany([
      {
        ...baseRecord,
        title: "Alias One",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        sizeBytes: 100,
        path: "/Series/A.mkv",
        externalMediaId: "alias-one",
      },
      {
        ...baseRecord,
        title: "Alias Two",
        codecRaw: "AV1",
        codecNormalized: "h264",
        status: "av1",
        sizeBytes: 999,
        path: "/series/a.MKV",
        externalMediaId: "alias-two",
      },
      {
        ...baseRecord,
        title: "Null Size Alias One",
        codecRaw: "MPEG4",
        codecNormalized: "h264",
        status: "unknown",
        sizeBytes: null,
        path: "/film/b.mkv",
        externalMediaId: "null-size-one",
      },
      {
        ...baseRecord,
        title: "Null Size Alias Two",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        sizeBytes: 500,
        path: "/FILM/B.MKV",
        externalMediaId: "null-size-two",
      },
      {
        ...baseRecord,
        title: "Unique AV1",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        sizeBytes: 50,
        path: "/unique.mkv",
        externalMediaId: "unique-av1",
      },
    ]);

    expect(repository.getConversionInsightStats()).toEqual({
      av1SizeBytes: 50,
      h264BacklogSizeBytes: 0,
      h265BacklogSizeBytes: 100,
      nonAv1SizeBytes: 100,
      prioritySizeBytes: 100,
      totalSizeBytes: 150,
      unknownSizeBytes: 0,
    });
  });

  it("returns zeroed physical storage aggregates for an empty library", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    expect(repository.getConversionInsightStats()).toEqual({
      av1SizeBytes: 0,
      h264BacklogSizeBytes: 0,
      h265BacklogSizeBytes: 0,
      nonAv1SizeBytes: 0,
      prioritySizeBytes: 0,
      totalSizeBytes: 0,
      unknownSizeBytes: 0,
    });
  });

  it("aggregates series summaries and selected episode items directly in SQLite", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);

    repository.upsertMany([
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Andor",
        secondaryTitle: "S01E01",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 4_000_000_000,
        path: "/tv/Andor/Season 01/Andor - S01E01.mkv",
        qualityProfile: "WEBDL-2160p",
        posterUrl: "https://images.example.test/andor.jpg",
        backdropUrl: "https://images.example.test/andor-wide.jpg",
        externalMediaId: "episode-andor-1",
        seriesExternalId: "20",
        updatedAt: "2026-07-11T12:00:00.000Z",
        lastImportedAt: "2026-07-11T11:00:00.000Z",
      },
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Andor",
        secondaryTitle: "S00E01",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "1080p",
        sizeBytes: 2_000_000_000,
        path: "/tv/Andor/Specials/Andor - S00E01.mkv",
        qualityProfile: "WEBDL-1080p",
        posterUrl: "https://images.example.test/andor.jpg",
        backdropUrl: "https://images.example.test/andor-wide.jpg",
        externalMediaId: "episode-andor-special",
        seriesExternalId: "20",
        updatedAt: "2026-07-11T12:01:00.000Z",
        lastImportedAt: "2026-07-11T11:30:00.000Z",
      },
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Andor",
        secondaryTitle: "S01E01",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "1080p",
        sizeBytes: 1_500_000_000,
        path: "/archive/Andor/Season 01/Andor - S01E01.mkv",
        qualityProfile: "WEBDL-1080p",
        posterUrl: null,
        backdropUrl: null,
        externalMediaId: "episode-andor-archive",
        seriesExternalId: "10",
        updatedAt: "2026-07-11T12:02:00.000Z",
        lastImportedAt: "2026-07-11T10:00:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Andor",
        secondaryTitle: "2026",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 8_000_000_000,
        path: "/movies/Andor.2026.mkv",
        qualityProfile: "WEBDL-2160p",
        posterUrl: null,
        backdropUrl: null,
        externalMediaId: "movie-andor",
        updatedAt: "2026-07-11T12:03:00.000Z",
        lastImportedAt: "2026-07-11T12:03:00.000Z",
      },
    ]);

    expect(repository.countSeriesSummaries()).toBe(2);
    expect(repository.countSeriesSummaries({ status: "non-av1" })).toBe(1);
    expect(repository.querySeriesSummaries()).toEqual([
      {
        id: "series:v1:sonarr:default:10",
        av1Count: 1,
        backdropUrl: null,
        backlogCount: 0,
        episodeCount: 1,
        latestImportedAt: "2026-07-11T10:00:00.000Z",
        posterUrl: null,
        status: "av1",
        title: "Andor",
        unknownCount: 0,
      },
      {
        id: "series:v1:sonarr:default:20",
        av1Count: 1,
        backdropUrl: "https://images.example.test/andor-wide.jpg",
        backlogCount: 1,
        episodeCount: 2,
        latestImportedAt: "2026-07-11T11:30:00.000Z",
        posterUrl: "https://images.example.test/andor.jpg",
        status: "non-av1",
        title: "Andor",
        unknownCount: 0,
      },
    ]);
    expect(repository.querySeriesItems("v1:sonarr:default:20").map((item) => item.secondaryTitle)).toEqual([
      "S00E01",
      "S01E01",
    ]);
  });

  it("stores the singleton sync state", () => {
    const database = createTestDatabase();
    const repository = createSyncStateRepository(database);

    expect(repository.get()).toBeNull();

    const startingState: SyncStateRecord = {
      id: 1,
      status: "running",
      lastFullSyncAt: "2026-07-09T12:00:00.000Z",
      lastEventAt: "2026-07-09T12:05:00.000Z",
      lastSuccessfulUpdateAt: null,
      lastError: null,
    };

    repository.save(startingState);

    expect(repository.get()).toEqual(startingState);

    repository.save({
      ...startingState,
      status: "idle",
      lastSuccessfulUpdateAt: "2026-07-09T12:06:00.000Z",
    });

    expect(repository.get()).toEqual({
      ...startingState,
      status: "idle",
      lastSuccessfulUpdateAt: "2026-07-09T12:06:00.000Z",
    });
  });

  it("enforces database-level value constraints", () => {
    const database = createTestDatabase();

    expect(() =>
      database
        .prepare(
          `
            INSERT INTO media_items (
              source,
              media_type,
              title,
              secondary_title,
              codec_raw,
              codec_normalized,
              status,
              resolution,
              size_bytes,
              path,
              quality_profile,
              external_media_id,
              updated_at,
              last_imported_at
            ) VALUES (
              'plex',
              'movie',
              'Bad Source',
              NULL,
              'AV1',
              'av1',
              'av1',
              '1080p',
              100,
              '/bad/path.mkv',
              NULL,
              'bad-1',
              '2026-07-09T00:00:00.000Z',
              NULL
            )
          `,
        )
        .run(),
    ).toThrowError(/CHECK constraint failed/i);

    expect(() =>
      database
        .prepare(
          `
            INSERT INTO webhook_events (
              source,
              event_type,
              external_id,
              received_at,
              processed_at,
              status
            ) VALUES (
              'sonarr',
              'Download',
              'episode-101',
              '2026-07-09T00:00:00.000Z',
              NULL,
              'ignored'
            )
          `,
        )
        .run(),
    ).toThrowError(/CHECK constraint failed/i);
  });

  it("records webhook events and updates processing state", () => {
    const database = createTestDatabase();
    const repository = createWebhookEventRepository(database);

    const pendingEvent: WebhookEventInput = {
      source: "sonarr",
      eventType: "Download",
      externalId: "episode-101",
      receivedAt: "2026-07-09T17:00:00.000Z",
      processedAt: null,
      status: "pending",
    };

    const created = repository.record(pendingEvent);

    expect(created).toEqual({
      id: expect.any(Number),
      ...pendingEvent,
      mediaTitle: null,
      mediaPath: null,
    });
    expect(repository.listAll()).toEqual([created]);

    repository.updateProcessingState(created.id, {
      processedAt: "2026-07-09T17:00:10.000Z",
      status: "processed",
    });

    expect(repository.listAll()).toEqual([
      {
        ...created,
        processedAt: "2026-07-09T17:00:10.000Z",
        status: "processed",
      },
    ]);
  });

  it("fails explicitly when updating a missing webhook event", () => {
    const database = createTestDatabase();
    const repository = createWebhookEventRepository(database);

    expect(() =>
      repository.updateProcessingState(999, {
        processedAt: "2026-07-09T17:00:10.000Z",
        status: "failed",
      }),
    ).toThrowError(/Webhook event not found: 999/);
  });

  it("resolves stale sync notifications after a later successful sync, keeping their history (Afwerking slice 6)", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const note = (kind: string, severity: "info" | "warning" | "critical", message: string, createdAt: string) =>
      repository.addNotification({ kind, severity, title: kind, message, createdAt });

    note("sync-failed", "critical", "Sonarr-sync mislukt: fetch failed", "2026-11-18T03:52:00.000Z");
    note("sync-degraded", "warning", "Sonarr sync degraded: a", "2026-11-14T10:00:00.000Z");
    note("sync-degraded", "warning", "Radarr sync degraded: b", "2026-11-17T10:00:00.000Z");
    note("recovery-completed", "info", "1 herstelresultaat is generatiegebonden geverifieerd.", "2026-11-18T05:00:00.000Z");
    note("backlog-threshold", "warning", "512 bestanden wachten", "2026-11-18T05:00:00.000Z");
    repository.acknowledgeNotification((repository.listNotifications() as Array<{ id: number; kind: string }>).find((item) => item.kind === "backlog-threshold")!.id, "2026-11-18T06:00:00.000Z");
    // A notification that arrives after the sync started is not stale.
    note("sync-failed", "critical", "later failure", "2026-11-19T09:30:00.000Z");

    // A full sync that started at 09:00 succeeded and still reports the Radarr warning.
    const resolved = repository.resolveSyncNotifications({ startedAt: "2026-11-19T09:00:00.000Z", resolvedAt: "2026-11-19T09:05:00.000Z", currentDegradedMessage: "Radarr sync degraded: b" });

    expect(resolved).toBe(2);
    const rows = repository.listNotifications() as Array<{ kind: string; message: string; resolvedAt: string | null; acknowledgedAt: string | null }>;
    expect(rows).toHaveLength(6);
    const byMessage = (message: string) => rows.find((row) => row.message === message)!;
    expect(byMessage("Sonarr-sync mislukt: fetch failed").resolvedAt).toBe("2026-11-19T09:05:00.000Z");
    expect(byMessage("Sonarr sync degraded: a").resolvedAt).toBe("2026-11-19T09:05:00.000Z");
    expect(byMessage("Radarr sync degraded: b").resolvedAt).toBeNull();
    expect(byMessage("later failure").resolvedAt).toBeNull();
    expect(byMessage("1 herstelresultaat is generatiegebonden geverifieerd.").resolvedAt).toBeNull();
    // Resolution is not acknowledgement: an operator acknowledgement stays separate.
    expect(byMessage("Sonarr-sync mislukt: fetch failed").acknowledgedAt).toBeNull();
    expect(byMessage("512 bestanden wachten")).toMatchObject({ acknowledgedAt: "2026-11-18T06:00:00.000Z", resolvedAt: null });

    // The same failure after resolution is a new occurrence, not a duplicate of the resolved one.
    expect(repository.addNotification({ kind: "sync-failed", severity: "critical", title: "sync-failed", message: "Sonarr-sync mislukt: fetch failed", createdAt: "2026-11-19T10:00:00.000Z" })).toBe(true);
    // A clean sync resolves the remaining degraded notification as well.
    expect(repository.resolveSyncNotifications({ startedAt: "2026-11-19T11:00:00.000Z", resolvedAt: "2026-11-19T11:01:00.000Z", currentDegradedMessage: null })).toBe(3);
  });

  it("resolves an open unreachable notice when Tdarr is reachable again, only rows from before the recovery (Afwerking slice 6 review)", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const add = (kind: string, severity: "info" | "warning" | "critical", message: string, createdAt: string) =>
      repository.addNotification({ kind, severity, title: kind, message, createdAt });

    add("tdarr-unreachable", "critical", "Alle statuscontroles mislukten 3 keer", "2026-11-19T08:00:00.000Z");
    add("tdarr-unreachable", "critical", "Alle statuscontroles mislukten 4 keer", "2026-11-19T10:00:00.000Z");
    add("tdarr-recovered", "info", "De wachtrijcontrole werkt opnieuw", "2026-11-19T09:00:00.000Z");

    const rows = repository.listNotifications() as Array<{ kind: string; message: string; resolvedAt: string | null }>;
    expect(rows.find((row) => row.message.includes("3 keer"))!.resolvedAt).toBe("2026-11-19T09:00:00.000Z");
    // Created after the recovery: a new outage, still open.
    expect(rows.find((row) => row.message.includes("4 keer"))!.resolvedAt).toBeNull();
    expect(rows.find((row) => row.kind === "tdarr-recovered")!.resolvedAt).toBeNull();
  });

  it("a successful full sync also ends an open 'not ready after start' notice from before it", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    repository.addNotification({ kind: "startup-not-ready", severity: "critical", title: "Dashboard is na de start niet klaar", message: "fetch failed", createdAt: "2026-10-31T07:14:46.393Z" });
    repository.addNotification({ kind: "startup-not-ready", severity: "critical", title: "Dashboard is na de start niet klaar", message: "later", createdAt: "2026-11-19T12:00:00.000Z" });

    repository.resolveSyncNotifications({ startedAt: "2026-11-19T09:00:00.000Z", resolvedAt: "2026-11-19T09:05:00.000Z", currentDegradedMessage: null });

    const rows = repository.listNotifications() as Array<{ message: string; resolvedAt: string | null }>;
    expect(rows.find((row) => row.message === "fetch failed")!.resolvedAt).toBe("2026-11-19T09:05:00.000Z");
    expect(rows.find((row) => row.message === "later")!.resolvedAt).toBeNull();
  });

  it("a newer recovery failure supersedes older open ones; the live list stays in Verwerking", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const failed = (message: string, createdAt: string) =>
      repository.addNotification({ kind: "recovery-failed", severity: "warning", title: "Herstel vraagt opnieuw aandacht", message, createdAt });

    failed("1 hersteltaak is opnieuw mislukt. My Daemon", "2026-11-11T04:37:34.643Z");
    failed("1 hersteltaak is opnieuw mislukt. Family Matters", "2026-11-17T16:09:32.091Z");

    const rows = repository.listNotifications() as Array<{ message: string; resolvedAt: string | null }>;
    expect(rows.find((row) => row.message.endsWith("My Daemon"))!.resolvedAt).toBe("2026-11-17T16:09:32.091Z");
    expect(rows.find((row) => row.message.endsWith("Family Matters"))!.resolvedAt).toBeNull();
  });

  it("migration 049 closes historical notices that the new rules would have closed, and keeps history", () => {
    const database = createTestDatabase();
    const insert = database.prepare("INSERT INTO notification_events (kind, severity, title, message, created_at, acknowledged_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, NULL)");
    insert.run("tdarr-unreachable", "critical", "Tdarr is niet bereikbaar", "3 keer", "2026-10-22T23:46:16.644Z", null);
    insert.run("tdarr-recovered", "warning", "Tdarr is weer bereikbaar", "werkt opnieuw", "2026-10-22T23:48:46.737Z", null);
    insert.run("tdarr-unreachable", "critical", "Tdarr is niet bereikbaar", "nog altijd", "2026-11-20T01:00:00.000Z", null);
    insert.run("startup-not-ready", "critical", "Dashboard is na de start niet klaar", "fetch failed", "2026-10-31T07:14:46.393Z", null);
    insert.run("recovery-failed", "warning", "Herstel vraagt opnieuw aandacht", "oud", "2026-10-24T03:29:56.622Z", null);
    insert.run("recovery-failed", "warning", "Herstel vraagt opnieuw aandacht", "nieuwst", "2026-11-17T16:09:32.091Z", null);
    insert.run("recovery-failed", "warning", "Herstel vraagt opnieuw aandacht", "bevestigd", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z");
    database.prepare("INSERT INTO sync_runs (trigger, status, started_at, completed_at) VALUES ('startup', 'succeeded', ?, ?)").run("2026-11-19T23:51:11.503Z", "2026-11-19T23:51:21.940Z");

    database.exec(readFileSync(join(resolveMigrationsDirectory(), "049_notification_backfill.sql"), "utf8"));

    const rows = database.prepare("SELECT kind, severity, message, resolved_at AS resolvedAt, acknowledged_at AS acknowledgedAt FROM notification_events").all() as Array<{ kind: string; severity: string; message: string; resolvedAt: string | null; acknowledgedAt: string | null }>;
    const by = (message: string) => rows.find((row) => row.message === message)!;
    expect(rows).toHaveLength(7);
    expect(by("werkt opnieuw")).toMatchObject({ severity: "info", resolvedAt: null });
    expect(by("3 keer").resolvedAt).toBe("2026-10-22T23:48:46.737Z");
    expect(by("nog altijd").resolvedAt).toBeNull();
    expect(by("fetch failed").resolvedAt).toBe("2026-11-19T23:51:21.940Z");
    expect(by("oud").resolvedAt).toBe("2026-11-17T16:09:32.091Z");
    expect(by("nieuwst").resolvedAt).toBeNull();
    expect(by("bevestigd")).toMatchObject({ acknowledgedAt: "2026-11-02T00:00:00.000Z", resolvedAt: null });
  });

  it("resolves the older open backlog-threshold notice when a newer count is written, not on a duplicate", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const backlog = (message: string, createdAt: string) =>
      repository.addNotification({ kind: "backlog-threshold", severity: "warning", title: "Inventarisdrempel bereikt", message, createdAt });

    expect(backlog("512 bestanden wachten op omzetting; de drempel is 500.", "2026-11-18T00:00:00.000Z")).toBe(true);
    expect(backlog("512 bestanden wachten op omzetting; de drempel is 500.", "2026-11-18T01:00:00.000Z")).toBe(false);
    let rows = repository.listNotifications() as Array<{ message: string; resolvedAt: string | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.resolvedAt).toBeNull();

    expect(backlog("530 bestanden wachten op omzetting; de drempel is 500.", "2026-11-19T00:00:00.000Z")).toBe(true);
    rows = repository.listNotifications() as Array<{ message: string; resolvedAt: string | null }>;
    expect(rows.find((row) => row.message.startsWith("512"))!.resolvedAt).toBe("2026-11-19T00:00:00.000Z");
    expect(rows.find((row) => row.message.startsWith("530"))!.resolvedAt).toBeNull();
  });

  it("reads a single local queue decision by media id", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);

    database.prepare(`
      INSERT INTO media_items (
        id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at
      ) VALUES
        (41, 'radarr', 'movie', 'Decision 41', 'h265', 'non-av1', '/movies/41.mkv', 'decision-41', '2026-08-23T08:00:00.000Z'),
        (42, 'radarr', 'movie', 'Decision 42', 'h265', 'non-av1', '/movies/42.mkv', 'decision-42', '2026-08-23T08:00:00.000Z')
    `).run();

    repository.saveDecision(41, "deferred", null, "2026-08-23T09:00:00.000Z");
    repository.saveDecision(42, "planned", "High-impact candidate", "2026-08-23T10:00:00.000Z");

    expect(repository.getDecision(42)).toEqual({
      mediaId: 42,
      disposition: "planned",
      note: "High-impact candidate",
      updatedAt: "2026-08-23T10:00:00.000Z",
    });
    expect(repository.getDecision(999)).toBeUndefined();
  });

  it("atomically claims conversion batches and preserves one idempotency key across retries", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const batchId = "4df00a36-e229-46df-9ec3-e1d78ea8be98";

    repository.getOrCreateConversionBatch({
      batchId,
      selectionHash: "selection-hash",
      mediaIds: [2, 7],
      status: "previewed",
      createdAt: "2026-08-23T10:00:00.000Z",
      payloadJson: '{"batchId":"4df00a36-e229-46df-9ec3-e1d78ea8be98","items":[{"id":2},{"id":7}]}',
    });

    const firstPayload = '{"stable":"payload"}';
    const firstClaim = repository.claimConversionBatch(batchId, "2026-08-23T10:01:00.000Z", firstPayload);
    expect(firstClaim).toMatchObject({
      batchId,
      status: "submitting",
      idempotencyKey: `conversion-batch:${batchId}`,
      attemptCount: 1,
      lastAttemptAt: "2026-08-23T10:01:00.000Z",
    });
    expect(firstClaim?.payloadJson).not.toBe(firstPayload);
    expect(repository.claimConversionBatch(batchId, "2026-08-23T10:01:01.000Z", '{"changed":true}')).toBeUndefined();

    repository.finishConversionBatchAttempt(batchId, "failed", "2026-08-23T10:01:02.000Z", "Integration returned 503");
    const retryClaim = repository.claimConversionBatch(batchId, "2026-08-23T10:02:00.000Z", '{"changed":true}');
    expect(retryClaim).toMatchObject({
      status: "submitting",
      idempotencyKey: `conversion-batch:${batchId}`,
      attemptCount: 2,
      payloadJson: firstClaim?.payloadJson,
    });

    repository.finishConversionBatchAttempt(batchId, "indeterminate", "2026-08-23T10:02:15.000Z", "Delivery unknown");
    expect(repository.claimConversionBatch(batchId, "2026-08-23T10:03:00.000Z", '{"changed":true}')).toBeUndefined();
    expect(repository.findConversionBatch(batchId)).toMatchObject({
      status: "indeterminate",
      idempotencyKey: `conversion-batch:${batchId}`,
      attemptCount: 2,
      detail: "Delivery unknown",
    });
  });

  it("reconciles a late preservation report with the latest failed Tdarr handoff", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    database.prepare(`
      INSERT INTO media_items (
        id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at
      ) VALUES (77, 'sonarr', 'episode', 'Late preservation', 'h265', 'non-av1', '/series/late.mkv', '77', '2026-08-28T10:00:00.000Z')
    `).run();
    repository.getOrCreateConversionBatch({
      batchId: "late-batch",
      selectionHash: "late-preservation-hash",
      mediaIds: [77],
      status: "submitted",
      createdAt: "2026-08-28T10:01:00.000Z",
      payloadJson: '{"items":[{"id":77}]}',
    });
    repository.saveTdarrQueueItems([{
      batchId: "late-batch",
      mediaId: 77,
      externalRunId: "late-run",
      sourcePath: "/series/late.mkv",
      tdarrPath: "/media/late.mkv",
      tdarrLibraryId: "series",
      tdarrLibraryName: "Series",
      submittedAt: "2026-08-28T10:01:00.000Z",
    }]);
    const [queued] = repository.listTdarrQueueItems(1);
    repository.updateTdarrQueueItem({
      id: queued!.id,
      status: "failed",
      tdarrStatus: "Transcode error",
      checkedAt: "2026-08-28T10:02:00.000Z",
      error: "Webhook timeout",
      terminalOutcome: "failed",
    });

    expect(repository.reconcileTdarrQueuePreservation(
      "/series/late.mkv",
      "late-run",
      "quality-size-tradeoff",
      "De AV1-kandidaat was groter dan de bron.",
      "2026-08-28T10:03:00.000Z",
    )).toBe(1);

    expect(repository.listTdarrQueueItems(1)[0]).toMatchObject({
      status: "failed",
      terminalOutcome: "retained",
      error: null,
      tdarrStatus: expect.stringContaining("AV1-kandidaat was groter"),
      lastCheckedAt: "2026-08-28T10:03:00.000Z",
    });
  });

  it("persists Tdarr source metadata and backfills it idempotently on an existing queue item", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    database.prepare(`
      INSERT INTO media_items (
        id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at
      ) VALUES (78, 'radarr', 'movie', 'Durable source', 'h265', 'non-av1', '/movies/durable.mkv', '78', '2026-09-11T10:00:00.000Z')
    `).run();
    repository.getOrCreateConversionBatch({
      batchId: "durable-batch",
      selectionHash: "durable-source-hash",
      mediaIds: [78],
      status: "submitted",
      createdAt: "2026-09-11T10:01:00.000Z",
      payloadJson: '{"items":[{"id":78}]}',
    });
    const base = {
      batchId: "durable-batch",
      mediaId: 78,
      externalRunId: "tdarr:durable-batch:78",
      sourcePath: "/movies/durable.mkv",
      tdarrPath: "/media/durable.mkv",
      tdarrLibraryId: "movies",
      tdarrLibraryName: "Movies",
      submittedAt: "2026-09-11T10:01:00.000Z",
    };

    repository.saveTdarrQueueItems([{ ...base, sourceSizeBytes: null, sourceCodec: null }]);
    repository.saveTdarrQueueItems([{ ...base, sourceSizeBytes: 987_654, sourceCodec: "hevc" }]);
    repository.saveTdarrQueueItems([{ ...base, sourceSizeBytes: 123, sourceCodec: "h264" }]);

    expect(repository.listTdarrQueueItems(1)[0]).toMatchObject({
      externalRunId: base.externalRunId,
      sourceSizeBytes: 987_654,
      sourceCodec: "hevc",
    });
    expect(repository.listActiveTdarrQueueItems(1)[0]).toMatchObject({
      sourceSizeBytes: 987_654,
      sourceCodec: "hevc",
    });
  });

  it("atomically returns one persisted preview winner across independent connections", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-preview-create-race-"));
    const databasePath = join(tempRoot, "preview-create-race.db");
    const firstDatabase = createDatabaseConnection(databasePath);
    openConnections.push(firstDatabase);
    runMigrations(firstDatabase);
    const secondDatabase = createDatabaseConnection(databasePath);
    openConnections.push(secondDatabase);
    const firstRepository = createOperationsRepository(firstDatabase);
    const secondRepository = createOperationsRepository(secondDatabase);
    const firstBatchId = "2039620f-0ee8-43e7-ad3c-385dce3fa3b6";
    const secondBatchId = "5afcb950-8a58-4af7-8237-f471cdddfccc";
    const common = {
      selectionHash: "atomic-preview-selection",
      mediaIds: [42],
      status: "previewed" as const,
      createdAt: "2026-08-23T10:30:00.000Z",
    };

    const batches = await Promise.all([
      Promise.resolve().then(() => firstRepository.getOrCreateConversionBatch({
        ...common,
        batchId: firstBatchId,
        payloadJson: '{"candidate":"first"}',
      })),
      Promise.resolve().then(() => secondRepository.getOrCreateConversionBatch({
        ...common,
        batchId: secondBatchId,
        payloadJson: '{"candidate":"second"}',
      })),
    ]);

    expect(batches[0].batchId).toBe(batches[1].batchId);
    expect(batches[0].payloadJson).toBe(batches[1].payloadJson);
    expect([firstBatchId, secondBatchId]).toContain(batches[0].batchId);
    expect((firstDatabase.prepare("SELECT COUNT(*) AS count FROM conversion_batches").get() as { count: number }).count).toBe(1);
  });

  it("allows exactly one claim winner across independent database connections", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-claim-race-"));
    const databasePath = join(tempRoot, "claim-race.db");
    const firstDatabase = createDatabaseConnection(databasePath);
    openConnections.push(firstDatabase);
    runMigrations(firstDatabase);
    const secondDatabase = createDatabaseConnection(databasePath);
    openConnections.push(secondDatabase);
    const firstRepository = createOperationsRepository(firstDatabase);
    const secondRepository = createOperationsRepository(secondDatabase);
    const batchId = "5650d21f-2f5a-48ef-b3f7-eb5df4fe010b";

    firstRepository.getOrCreateConversionBatch({
      batchId,
      selectionHash: "cross-connection-selection",
      mediaIds: [42],
      status: "previewed",
      createdAt: "2026-08-23T11:00:00.000Z",
      payloadJson: '{"stable":"payload"}',
    });

    const claims = await Promise.all([
      Promise.resolve().then(() => firstRepository.claimConversionBatch(
        batchId,
        "2026-08-23T11:01:00.000Z",
        '{"candidate":"one"}',
      )),
      Promise.resolve().then(() => secondRepository.claimConversionBatch(
        batchId,
        "2026-08-23T11:01:00.000Z",
        '{"candidate":"two"}',
      )),
    ]);

    expect(claims.filter((claim) => claim !== undefined)).toHaveLength(1);
    expect(claims.filter((claim) => claim === undefined)).toHaveLength(1);
    expect(firstRepository.findConversionBatch(batchId)).toMatchObject({
      status: "submitting",
      attemptCount: 1,
      payloadJson: '{"stable":"payload"}',
    });
  });

  it("recovers interrupted startup submissions without changing stable delivery identity", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-restart-recovery-"));
    const databasePath = join(tempRoot, "restart-recovery.db");
    const initialDatabase = createDatabaseConnection(databasePath);
    runMigrations(initialDatabase);
    const initialRepository = createOperationsRepository(initialDatabase);
    const interruptedBatchId = "9e093a85-158b-49a9-8161-ac99a93d4338";
    const untouchedBatchId = "75cf8334-d3a4-47a8-9634-813e4e431bcb";

    initialRepository.getOrCreateConversionBatch({
      batchId: interruptedBatchId,
      selectionHash: "interrupted-selection",
      mediaIds: [11],
      status: "previewed",
      createdAt: "2026-08-23T12:00:00.000Z",
      payloadJson: '{"stable":"interrupted"}',
    });
    initialRepository.getOrCreateConversionBatch({
      batchId: untouchedBatchId,
      selectionHash: "untouched-selection",
      mediaIds: [12],
      status: "previewed",
      createdAt: "2026-08-23T12:00:00.000Z",
      payloadJson: '{"stable":"untouched"}',
    });
    initialRepository.claimConversionBatch(
      interruptedBatchId,
      "2026-08-23T12:01:00.000Z",
      '{"candidate":"ignored"}',
    );
    initialDatabase.close();

    const reopenedDatabase = createDatabaseConnection(databasePath);
    const reopenedRepository = createOperationsRepository(reopenedDatabase);
    try {
      expect(reopenedRepository.recoverInterruptedConversionBatches("2026-08-23T12:02:00.000Z")).toBe(1);
      expect(reopenedRepository.recoverInterruptedConversionBatches("2026-08-23T12:03:00.000Z")).toBe(0);
      expect(reopenedRepository.findConversionBatch(interruptedBatchId)).toMatchObject({
        status: "indeterminate",
        updatedAt: "2026-08-23T12:02:00.000Z",
        detail: "Submission interrupted by process restart; downstream acceptance is unknown",
        idempotencyKey: `conversion-batch:${interruptedBatchId}`,
        payloadJson: '{"stable":"interrupted"}',
        attemptCount: 1,
      });
      expect(reopenedRepository.findConversionBatch(untouchedBatchId)).toMatchObject({ status: "previewed", detail: null });
    } finally {
      reopenedDatabase.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("allows one reconciliation winner across independent database connections", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-reconcile-race-"));
    const databasePath = join(tempRoot, "reconcile-race.db");
    const firstDatabase = createDatabaseConnection(databasePath);
    openConnections.push(firstDatabase);
    runMigrations(firstDatabase);
    const secondDatabase = createDatabaseConnection(databasePath);
    openConnections.push(secondDatabase);
    const firstRepository = createOperationsRepository(firstDatabase);
    const secondRepository = createOperationsRepository(secondDatabase);
    const batchId = "d7ebf12e-47de-4d55-829f-13c50bf73b16";

    firstRepository.getOrCreateConversionBatch({
      batchId,
      selectionHash: "reconcile-race-selection",
      mediaIds: [21],
      status: "previewed",
      createdAt: "2026-08-23T13:00:00.000Z",
      payloadJson: '{"stable":"reconcile-race"}',
    });
    firstRepository.claimConversionBatch(batchId, "2026-08-23T13:01:00.000Z", '{"candidate":"ignored"}');
    firstRepository.finishConversionBatchAttempt(
      batchId,
      "indeterminate",
      "2026-08-23T13:01:15.000Z",
      "Delivery unknown",
    );

    const results = await Promise.all([
      Promise.resolve().then(() => firstRepository.reconcileConversionBatch(
        batchId,
        "submitted",
        "2026-08-23T13:02:00.000Z",
        "Operator verified downstream delivery",
      )),
      Promise.resolve().then(() => secondRepository.reconcileConversionBatch(
        batchId,
        "failed",
        "2026-08-23T13:02:00.000Z",
        "Operator verified downstream absence; batch may be retried",
      )),
    ]);

    expect(results.filter((result) => result !== undefined)).toHaveLength(1);
    expect(results.filter((result) => result === undefined)).toHaveLength(1);
    expect(firstRepository.findConversionBatch(batchId)?.status).toBe(results.find(Boolean)?.status);
  });

  it("persists operational history and daily trend snapshots", () => {
    const database = createTestDatabase();
    const repository = createOperationsRepository(database);
    const runId = repository.startSyncRun("manual", "2026-07-14T10:00:00.000Z");

    repository.finishSyncRun(runId, {
      completedAt: "2026-07-14T10:01:00.000Z",
      importedCount: 42,
      warnings: [],
    });
    repository.saveSnapshot({
      capturedAt: "2026-07-14T10:01:00.000Z",
      total: 42,
      av1: 20,
      nonAv1: 21,
      unknown: 1,
      totalSizeBytes: 1_000,
      backlogSizeBytes: 600,
    });

    expect(repository.listSyncRuns()).toMatchObject([
      { id: runId, trigger: "manual", status: "succeeded", importedCount: 42 },
    ]);
    expect(repository.listSnapshots()).toMatchObject([
      { date: "2026-07-14", total: 42, av1: 20, backlogSizeBytes: 600 },
    ]);
  });

  it("reads a single media item by id without scanning the whole table", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);
    repository.upsertMany([
      { source: "radarr", mediaType: "movie", title: "Arrival", secondaryTitle: null, codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "2160p", sizeBytes: 4_000, path: "/movies/arrival.mkv", qualityProfile: "Ultra-HD", externalMediaId: "movie-42", updatedAt: "2026-07-09T15:00:00.000Z", lastImportedAt: null },
      { source: "sonarr", mediaType: "episode", title: "Severance", secondaryTitle: "S01E01", codecRaw: "x264", codecNormalized: "h264", status: "non-av1", resolution: "1080p", sizeBytes: 1_250, path: "/tv/severance/s01e01.mkv", qualityProfile: "HD-1080p", externalMediaId: "episode-101", updatedAt: "2026-07-09T15:01:00.000Z", lastImportedAt: null },
    ]);
    const [, second] = repository.listAll();

    expect(repository.getById(second!.id)).toMatchObject({ id: second!.id, title: "Severance", codecNormalized: "h264" });
    expect(repository.getById(second!.id + 1_000)).toBeNull();
  });

  it("reads a bounded set of media items by id", () => {
    const database = createTestDatabase();
    const repository = createMediaRepository(database);
    repository.upsertMany([1, 2, 3].map((index) => ({
      source: "sonarr" as const, mediaType: "episode" as const, title: `Episode ${index}`, secondaryTitle: null,
      codecRaw: "x264", codecNormalized: "h264" as const, status: "non-av1" as const, resolution: "1080p",
      sizeBytes: 1_000 * index, path: `/tv/show/s01e0${index}.mkv`, qualityProfile: "HD-1080p",
      externalMediaId: `episode-${index}`, updatedAt: "2026-07-09T15:00:00.000Z", lastImportedAt: null,
    })));
    const all = repository.listAll();
    const wanted = [all[0]!.id, all[2]!.id];

    const found = repository.listByIds(wanted);

    expect(found.map((item) => item.id).sort((left, right) => left - right)).toEqual(wanted.sort((left, right) => left - right));
    expect(repository.listByIds([])).toEqual([]);
  });

  it("looks media up by primary key instead of scanning", () => {
    const database = createTestDatabase();
    const plan = database.prepare("EXPLAIN QUERY PLAN SELECT id FROM media_items WHERE id = ?").all(1) as Array<{ detail: string }>;

    expect(plan.some((step) => step.detail.includes("SCAN"))).toBe(false);
  });
});
