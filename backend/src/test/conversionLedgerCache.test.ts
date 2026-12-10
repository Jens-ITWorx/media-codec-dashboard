import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createTableWriteRevision } from "../db/tableWriteRevision";
import { createConversionLedgerRepository, LEDGER_SOURCE_TABLES, sharedConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import type { DatabaseConnection } from "../db/connection";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

function seed(database: DatabaseConnection) {
  runMigrations(database);
  createMediaRepository(database).upsertMany(["Alpha", "Beta"].map((title, index) => ({
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title, secondaryTitle: null,
    codecRaw: "H264", codecNormalized: "h264", status: "non-av1" as const, resolution: "1080p", sizeBytes: 1_000,
    path: `/movies/${title}.mkv`, qualityProfile: "HD-1080p", externalMediaId: `movie-${index}`,
    updatedAt: "2026-08-30T08:00:00.000Z", lastImportedAt: "2026-08-30T08:00:00.000Z",
  })));
}

function fixture() {
  const database = createDatabaseConnection(":memory:");
  cleanup.push(() => database.close());
  seed(database);
  return { database, quality: createQualityControlRepository(database), ledger: createConversionLedgerRepository(database) };
}

const page = { limit: 50, offset: 0 };

describe("conversion ledger cache", () => {
  it("answers an unchanged ledger from memory, per filter", () => {
    const { ledger } = fixture();
    const first = ledger.list(page);
    expect(ledger.list({ ...page })).toBe(first);
    const searched = ledger.list({ ...page, search: "Alpha" });
    expect(searched).not.toBe(first);
    expect(searched.items.map(item => item.title)).toEqual(["Alpha"]);
    expect(ledger.list(page)).toBe(first);
  });

  it("recomputes after a write to any table the ledger reads", () => {
    const { database, quality, ledger } = fixture();
    let previous = ledger.list(page);
    const expectRecomputed = () => { const next = ledger.list(page); expect(next).not.toBe(previous); previous = next; return next; };

    quality.recordTranscodeResult({ externalRunId: "run-a", sourcePath: "/movies/Alpha.mkv", state: "failed", sourceSizeBytes: 1_000,
      sourceImportedAt: "2026-08-30T08:00:00.000Z", failureCode: "encoder-crash", completedAt: "2026-08-30T09:00:00.000Z" });
    expect(expectRecomputed().items.find(item => item.title === "Alpha")?.outcome).toBe("failed");

    database.prepare("UPDATE media_items SET title = 'Alpha renamed' WHERE path = '/movies/Alpha.mkv'").run();
    expect(expectRecomputed().items.map(item => item.title)).toContain("Alpha renamed");

    database.prepare("INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at) VALUES ('run-a', 'vmaf', 'vmaf', '1', 90, 95, 0, '2026-08-30T09:00:00.000Z')").run();
    expectRecomputed();
    database.prepare("INSERT INTO stream_validations (external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at) VALUES ('run-a', 1, 1, 1, 1, '{}', '2026-08-30T09:00:00.000Z')").run();
    expectRecomputed();
    database.prepare("DELETE FROM stream_validations").run();
    expectRecomputed();
    database.prepare("DELETE FROM transcode_runs").run();
    expect(expectRecomputed().items.find(item => item.title === "Alpha renamed")?.outcome).toBe("not-submitted");

    // A write to a table outside the ledger keeps the cached page.
    database.prepare("INSERT INTO integration_audit (integration, action, item_count, status, created_at) VALUES ('tdarr', 'test', 0, 'previewed', '2026-08-30T09:00:00.000Z')").run();
    expect(ledger.list(page)).toBe(previous);
  });

  it("recomputes after a commit on another connection", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-codec-dashboard-ledger-"));
    const file = join(directory, "ledger.db");
    const reader = createDatabaseConnection(file);
    const writer = createDatabaseConnection(file);
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }), () => reader.close(), () => writer.close());
    seed(writer);
    const ledger = createConversionLedgerRepository(reader);
    const first = ledger.list(page);
    expect(ledger.list(page)).toBe(first);
    writer.prepare("UPDATE media_items SET title = 'Changed elsewhere' WHERE path = '/movies/Beta.mkv'").run();
    const next = ledger.list(page);
    expect(next).not.toBe(first);
    expect(next.items.map(item => item.title)).toContain("Changed elsewhere");
  });

  it("does not keep the full export population in memory", () => {
    const { ledger } = fixture();
    expect(ledger.list({ limit: -1, offset: 0 })).not.toBe(ledger.list({ limit: -1, offset: 0 }));
  });

  it("caches the verified savings summary on the same revision", () => {
    const { database, ledger } = fixture();
    const summary = ledger.summary();
    expect(ledger.summary()).toBe(summary);
    database.prepare("UPDATE media_items SET size_bytes = 900").run();
    expect(ledger.summary()).not.toBe(summary);
  });
});

describe("conversion ledger cache: drift and sharing", () => {
  it("reads only tables listed in LEDGER_SOURCE_TABLES", () => {
    const { database } = fixture();
    // Record every statement the repository prepares, including the lazy totals
    // fallback that a page past the end uses.
    const prepared: string[] = [];
    const recording = new Proxy(database, { get(target, property, receiver) {
      if (property === "prepare") return (sql: string) => { prepared.push(sql); return target.prepare(sql); };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const ledger = createConversionLedgerRepository(recording);
    ledger.list(page);
    ledger.list({ limit: 50, offset: 500 });
    ledger.summary();
    const ledgerStatements = prepared.filter(sql => sql.includes("classified"));
    expect(ledgerStatements.length).toBeGreaterThanOrEqual(3);
    const rootToTable = new Map((database.prepare("SELECT rootpage, tbl_name FROM main.sqlite_schema WHERE rootpage > 0").all() as Array<{ rootpage: number; tbl_name: string }>)
      .map(row => [row.rootpage, row.tbl_name]));
    const params = { origin: null, outcome: null, completedFrom: null, completedBefore: null, sourceCodec: null, currentCodec: null,
      search: null, limit: 50, offset: 0, sort: "completed", direction: "desc" };
    const read = new Set<string>();
    for (const sql of ledgerStatements) {
      const statement = database.prepare(`EXPLAIN ${sql}`);
      const used = Object.fromEntries(Object.entries(params).filter(([name]) => sql.includes(`@${name}`)));
      const program = (Object.keys(used).length ? statement.all(used) : statement.all()) as Array<{ opcode: string; p2: number; p3: number }>;
      for (const step of program) {
        if (step.opcode !== "OpenRead" || step.p3 !== 0) continue;
        const table = rootToTable.get(step.p2);
        expect(table, `root page ${step.p2}`).toBeDefined();
        read.add(table!);
      }
    }
    expect(read.size).toBeGreaterThan(0);
    expect([...read].filter(table => !(LEDGER_SOURCE_TABLES as readonly string[]).includes(table))).toEqual([]);
  });

  it("recomputes after writes to the quality scans and assessments", () => {
    const { database, ledger } = fixture();
    let previous = ledger.list(page);
    const expectRecomputed = () => { const next = ledger.list(page); expect(next).not.toBe(previous); previous = next; return next; };
    database.prepare("INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at) VALUES ('scan-1', '2026-08-30T10:00:00Z', 'v', '2026-08-30T10:00:00Z', 1, '2026-08-30T10:00:00Z')").run();
    expectRecomputed();
    database.prepare(`INSERT INTO quality_assessments (scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
      action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at)
      VALUES ('scan-1', 'r1', '/movies/Alpha.mkv', 'Alpha.mkv', 'h264', '1080p', 'SDR', 'web', 'high', 50, 70, 1, 'Geschikt voor AV1', '', '', '2026-08-30T10:00:00Z')`).run();
    expect(expectRecomputed().items.find(item => item.title === "Alpha")?.reason).toBe("Geschikt voor AV1");
    database.prepare("UPDATE quality_assessments SET recommendation = 'Bijgewerkt'").run();
    expect(expectRecomputed().items.find(item => item.title === "Alpha")?.reason).toBe("Bijgewerkt");
    database.prepare("UPDATE quality_scan_runs SET generated_at = '2026-08-30T11:00:00Z'").run();
    expectRecomputed();
  });

  it("never keeps a page read inside a write transaction", () => {
    const { database, ledger } = fixture();
    const inside = database.transaction(() => {
      database.prepare("UPDATE media_items SET title = 'Uncommitted' WHERE path = '/movies/Alpha.mkv'").run();
      return ledger.list(page);
    });
    expect(() => database.transaction(() => { inside(); throw new Error("rollback"); })()).toThrow("rollback");
    expect(ledger.list(page).items.map(item => item.title)).not.toContain("Uncommitted");
  });

  it("shares one repository, and so one cache, per connection", () => {
    const { database } = fixture();
    expect(sharedConversionLedgerRepository(database)).toBe(sharedConversionLedgerRepository(database));
    const other = createDatabaseConnection(":memory:");
    cleanup.push(() => other.close());
    seed(other);
    expect(sharedConversionLedgerRepository(other)).not.toBe(sharedConversionLedgerRepository(database));
  });
});

describe("table write revision", () => {
  it("shares one counter per connection and name, so a second reader never silences the first", () => {
    const database = createDatabaseConnection(":memory:");
    cleanup.push(() => database.close());
    database.exec("CREATE TABLE watched (n INTEGER); CREATE TABLE other (n INTEGER)");
    const first = createTableWriteRevision(database, "test_revision", ["watched"]);
    const second = createTableWriteRevision(database, "test_revision", ["watched"]);
    const before = first();
    database.exec("INSERT INTO watched VALUES (1)");
    expect(first()).not.toBe(before);
    expect(second()).toBe(first());
    const afterInsert = first();
    database.exec("UPDATE watched SET n = 2");
    expect(first()).not.toBe(afterInsert);
    const afterUpdate = first();
    database.exec("INSERT INTO other VALUES (1)");
    expect(first()).toBe(afterUpdate);
    database.exec("DELETE FROM watched");
    expect(first()).not.toBe(afterUpdate);
  });
});
