import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { resolveMigrationsDirectory, runMigrations } from "../db/migrate";
import { getSeriesGroupKeyFromId } from "../domain/seriesGrouping";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import {
  createSourceInstanceRepository,
  toSourceInstanceDefinitions,
} from "../repositories/sourceInstanceRepository";

const openConnections: Array<{ close: () => void }> = [];

function openDatabase() {
  const database = createDatabaseConnection(":memory:");
  openConnections.push(database);
  return database;
}

function createRecord(overrides: Partial<MediaRecordInput> = {}): MediaRecordInput {
  return {
    source: "sonarr",
    mediaType: "episode",
    title: "Stable Series",
    secondaryTitle: "S01E01",
    codecRaw: "AV1",
    codecNormalized: "av1",
    status: "av1",
    resolution: "1080p",
    sizeBytes: 1_000,
    path: "/tv/Stable Series/Season 01/episode.mkv",
    qualityProfile: "HD-1080p",
    externalMediaId: "1",
    seriesExternalId: "10",
    updatedAt: "2026-08-23T10:00:00.000Z",
    lastImportedAt: null,
    ...overrides,
  };
}

afterEach(() => {
  while (openConnections.length > 0) openConnections.pop()?.close();
});

describe("stable source instance identity", () => {
  it("reconciles mutable labels without replacing an immutable instance key", () => {
    const database = openDatabase();
    runMigrations(database);
    const repository = createSourceInstanceRepository(database);

    repository.reconcile([
      { source: "sonarr", id: "primary", label: "Living Room" },
      { source: "radarr", id: "primary", label: "Films" },
    ], "2026-08-23T10:00:00.000Z");
    repository.reconcile([
      { source: "sonarr", id: "primary", label: "Main Sonarr" },
      { source: "radarr", id: "primary", label: "Films" },
    ], "2026-08-23T11:00:00.000Z");

    expect(repository.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: "sonarr",
        instanceId: "primary",
        label: "Main Sonarr",
        configured: true,
        createdAt: "2026-08-23T10:00:00.000Z",
        updatedAt: "2026-08-23T11:00:00.000Z",
      }),
      expect.objectContaining({
        source: "sonarr",
        instanceId: "default",
        configured: false,
      }),
    ]));
  });

  it("builds deterministic source definitions independently of config order", () => {
    expect(toSourceInstanceDefinitions({
      sonarrInstances: [
        { id: "secondary", label: "B", url: "http://sonarr-b.test", apiKeyFile: "b" },
        { id: "primary", label: "A", url: "http://sonarr-a.test", apiKeyFile: "a" },
      ],
      radarrInstances: [
        { id: "primary", label: "Films", url: "http://radarr.test", apiKeyFile: "r" },
      ],
    })).toEqual([
      { source: "radarr", id: "primary", label: "Films" },
      { source: "sonarr", id: "primary", label: "A" },
      { source: "sonarr", id: "secondary", label: "B" },
    ]);
  });

  it("keeps identical upstream IDs isolated by source instance", () => {
    const database = openDatabase();
    runMigrations(database);
    const repository = createMediaRepository(database);

    repository.upsertMany([
      createRecord({ instanceId: "primary", title: "Primary" }),
      createRecord({ instanceId: "secondary", title: "Secondary" }),
    ]);
    const originalIds = repository.listAll().map((record) => record.id).sort((a, b) => a - b);

    repository.upsertMany([
      createRecord({
        instanceId: "primary",
        title: "Primary renamed",
        path: "/moved/primary.mkv",
        updatedAt: "2026-08-23T12:00:00.000Z",
      }),
    ]);

    const records = repository.listAll();
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.externalMediaId)).toEqual(["1", "1"]);
    expect(records.map((record) => record.id).sort((a, b) => a - b)).toEqual(originalIds);
    expect(records.find((record) => record.instanceId === "secondary")?.title).toBe("Secondary");
  });

  it("groups series by instance and upstream series ID instead of title or path", () => {
    const database = openDatabase();
    runMigrations(database);
    const repository = createMediaRepository(database);

    repository.upsertMany([
      createRecord({ instanceId: "primary", externalMediaId: "1", seriesExternalId: "10", title: "Old title", path: "/old/a.mkv" }),
      createRecord({ instanceId: "primary", externalMediaId: "2", seriesExternalId: "10", title: "New title", path: "/new/b.mkv" }),
      createRecord({ instanceId: "primary", externalMediaId: "3", seriesExternalId: "11", title: "Old title", path: "/old/a.mkv" }),
      createRecord({ instanceId: "secondary", externalMediaId: "1", seriesExternalId: "10", title: "Old title", path: "/old/a.mkv" }),
    ]);

    const summaries = repository.querySeriesSummaries();
    expect(summaries).toHaveLength(3);
    expect(summaries.map((summary) => summary.id)).toEqual([
      "series:v1:sonarr:primary:10",
      "series:v1:sonarr:primary:11",
      "series:v1:sonarr:secondary:10",
    ]);
    expect(repository.querySeriesItems(
      getSeriesGroupKeyFromId("series:v1:sonarr:primary:10"),
    )).toHaveLength(2);
  });

  it("keeps migrated series without upstream IDs isolated", () => {
    const database = openDatabase();
    runMigrations(database);
    const repository = createMediaRepository(database);

    repository.upsertMany([
      createRecord({ externalMediaId: "1", seriesExternalId: null, title: "Same", path: "/same/a.mkv" }),
      createRecord({ externalMediaId: "2", seriesExternalId: null, title: "Same", path: "/same/b.mkv" }),
    ]);

    expect(repository.querySeriesSummaries().map((summary) => summary.id)).toEqual([
      "series:v1:sonarr:default:legacy-media-1",
      "series:v1:sonarr:default:legacy-media-2",
    ]);
  });
});

describe("008 stable source identity migration", () => {
  it("normalizes mixed namespaces and remaps decisions and conversion batches", () => {
    const database = openDatabase();
    const migrationsDirectory = resolveMigrationsDirectory();

    for (const migration of [
      "001_init.sql",
      "002_media_artwork.sql",
      "003_operations.sql",
      "004_performance_indexes.sql",
      "005_conversion_batches.sql",
      "006_instance_partition.sql",
      "007_conversion_handoff_idempotency.sql",
    ]) {
      database.exec(readFileSync(join(migrationsDirectory, migration), "utf8"));
    }

    database.exec(`
      INSERT INTO media_items (
        id, source, instance_id, media_type, title, codec_normalized, status,
        path, external_media_id, updated_at
      ) VALUES
        (1, 'sonarr', 'secondary', 'episode', 'Older', 'av1', 'av1', '/old.mkv', '12', '2026-08-23T10:00:00.000Z'),
        (2, 'sonarr', 'secondary', 'episode', 'Fresher', 'h265', 'non-av1', '/new.mkv', 'secondary:12', '2026-08-23T11:00:00.000Z');

      INSERT INTO media_decisions (media_id, disposition, note, updated_at) VALUES
        (1, 'deferred', 'old', '2026-08-23T10:00:00.000Z'),
        (2, 'planned', 'new', '2026-08-23T12:00:00.000Z');

      INSERT INTO conversion_batches (
        batch_id, selection_hash, media_ids_json, status, created_at, updated_at,
        detail, idempotency_key, payload_json, attempt_count, last_attempt_at
      ) VALUES
      (
        'batch-1', 'selection-1', '[2,1]', 'previewed',
        '2026-08-23T10:00:00.000Z', '2026-08-23T10:00:00.000Z', NULL,
        'conversion-batch:batch-1',
        '{"batchId":"batch-1","items":[{"id":2,"title":"Fresher"},{"id":1,"title":"Older"}]}',
        0, NULL
      ),
      (
        'batch-attempted', 'selection-attempted', '[2]', 'failed',
        '2026-08-23T10:00:00.000Z', '2026-08-23T10:05:00.000Z', 'Retryable failure',
        'conversion-batch:batch-attempted',
        '{ "batchId": "batch-attempted", "items": [ { "id": 2, "title": "Fresher" } ] }',
        1, '2026-08-23T10:05:00.000Z'
      ),
      (
        'batch-submitted', 'selection-submitted', '[2]', 'submitted',
        '2026-08-23T10:00:00.000Z', '2026-08-23T10:05:00.000Z', NULL,
        'conversion-batch:batch-submitted',
        '{ "batchId": "batch-submitted", "items": [ { "id": 2 } ] }',
        1, '2026-08-23T10:05:00.000Z'
      );
    `);

    database.exec(readFileSync(join(migrationsDirectory, "008_stable_source_identity.sql"), "utf8"));

    expect(database.prepare(`
      SELECT id, source, instance_id AS instanceId, title, external_media_id AS externalMediaId
      FROM media_items
    `).all()).toEqual([{
      id: 1,
      source: "sonarr",
      instanceId: "secondary",
      title: "Fresher",
      externalMediaId: "12",
    }]);
    expect(database.prepare("SELECT * FROM media_decisions").get()).toMatchObject({
      media_id: 1,
      disposition: "planned",
      note: "new",
    });
    expect(database.prepare("SELECT media_ids_json FROM conversion_batches WHERE batch_id = 'batch-1'").get()).toEqual({
      media_ids_json: "[1]",
    });
    expect(JSON.parse((database.prepare("SELECT payload_json FROM conversion_batches WHERE batch_id = 'batch-1'").get() as { payload_json: string }).payload_json)).toMatchObject({
      items: [{ id: 1, title: "Fresher" }],
    });
    expect(database.prepare(`
      SELECT status, media_ids_json AS mediaIdsJson, payload_json AS payloadJson
      FROM conversion_batches
      WHERE batch_id = 'batch-attempted'
    `).get()).toEqual({
      status: "indeterminate",
      mediaIdsJson: "[2]",
      payloadJson: '{ "batchId": "batch-attempted", "items": [ { "id": 2, "title": "Fresher" } ] }',
    });
    expect(database.prepare(`
      SELECT status, media_ids_json AS mediaIdsJson, payload_json AS payloadJson
      FROM conversion_batches
      WHERE batch_id = 'batch-submitted'
    `).get()).toEqual({
      status: "submitted",
      mediaIdsJson: "[2]",
      payloadJson: '{ "batchId": "batch-submitted", "items": [ { "id": 2 } ] }',
    });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    const repository = createMediaRepository(database);
    repository.upsertMany([createRecord({ instanceId: "third", externalMediaId: "12" })]);
    expect(Math.max(...repository.listAll().map((record) => record.id))).toBeGreaterThan(2);
  });
});
