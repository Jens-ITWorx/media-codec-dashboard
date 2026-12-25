import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { assembleStatistics, createRecentRunsReader, createStatisticsIndex, createStatisticsPathReader } from "../services/statisticsProjection";
import { createStatisticsService, type StatisticsPayload } from "../services/statisticsService";
import { createIncrementalStatistics, STATISTICS_PATH_LIMIT, type StatisticsControlComparison } from "../services/statisticsIncremental";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString();
// Inside both trend windows, at their edges and outside them.
const T = [day(0), day(1), day(3), day(29), day(30), day(59), day(60), day(90)];
const SECTIONS = ["library", "distributions", "assessment", "processing", "quality", "trend", "vmafTrend", "recentQualityRuns"] as const;

/** A small deterministic generator, so a failing sequence can be replayed. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!,
    chance: (share: number) => next() < share,
    number: () => next(),
  };
}

function fixture() {
  const database = createDatabaseConnection(":memory:");
  cleanup.push(() => database.close());
  runMigrations(database);
  database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
    VALUES ('s0', ?, '1.2.0', ?, 0, ?, 'k0'), ('s1', ?, '1.2.0', ?, 0, ?, 'k1')`).run(T[3], T[3], T[3], T[1], T[1], T[1]);
  database.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key)
    VALUES ('b1', 'h', '[]', 'submitted', ?, ?, 'k')`).run(T[0], T[0]);
  return database;
}

/** Writes of every kind the statistics read, over a few paths in differing case. */
function mutator(database: DatabaseConnection, seed: number) {
  const r = random(seed);
  // Row choices follow the seed too: SQLite's RANDOM() made the fuzz run, and its preconditions, differ per run.
  database.function("seeded_random", { deterministic: false }, () => Math.floor(r.number() * 2 ** 31));
  const folders = ["/Media/Show", "/media/show", "/MEDIA/Show", "/Media/Film"];
  const path = () => `${r.pick(folders)}/${r.pick(["A", "b", "C", "d", "E", "f"])}.mkv`;
  let external = 0;
  let runId = 0;
  const one = <T>(sql: string): T | undefined => database.prepare(sql).get() as T | undefined;
  const sizes = [null, 100, 200, 300] as const;
  const writes: Array<() => void> = [
    () => {
      external += 1;
      database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at, size_bytes, last_imported_at, resolution)
        VALUES (?, ?, ?, ?, 'non-av1', ?, ?, ?, ?, ?, ?)`)
        .run(r.pick(["radarr", "sonarr"]), "movie", r.pick(["Alpha", "Beta"]), r.pick(["h264", "av1", "h265", "unknown"]), path(), `m${external}`,
          r.pick(T.slice(0, 3)), r.pick(sizes), r.pick([null, T[0], T[2]]), r.pick([null, "1920x1080", "3840x2160", "4K", "720p", "576i", "weird"]));
    },
    () => {
      const row = one<{ id: number }>("SELECT id FROM media_items ORDER BY seeded_random() LIMIT 1");
      if (!row) return;
      const change = r.pick([
        ["size_bytes", r.pick(sizes)], ["last_imported_at", r.pick([null, T[0], T[2]])], ["path", path()],
        ["codec_normalized", r.pick(["h264", "av1"])], ["updated_at", r.pick(T.slice(0, 3))], ["resolution", r.pick([null, "1080p", "2160p"])],
      ] as const);
      database.prepare(`UPDATE media_items SET ${change[0]} = ? WHERE id = ?`).run(change[1], row.id);
    },
    () => { database.prepare("DELETE FROM media_items WHERE id = (SELECT id FROM media_items ORDER BY seeded_random() LIMIT 1)").run(); },
    () => {
      database.prepare(`INSERT INTO quality_assessments (scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
        action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at)
        VALUES (?, ?, ?, 'name.mkv', 'h264', '1080p', ?, ?, ?, ?, 50, ?, 'x', '[]', '', ?)`)
        .run(r.pick(["s1", "s1", "s0"]), `r${r.number()}`, path(), r.pick(["SDR", "HDR10", "unknown", "", "DV"]),
          r.pick(["web", "remux", "hdtv", "", "bluray", "dvd", "x", "y", "z"]), r.pick(["high", "medium", "low"]), r.pick([0, 39, 40, 70]),
          r.pick([0, 1]), r.pick(T));
    },
    () => {
      const change = r.pick([
        ["action_priority", r.pick([0, 40, 70])], ["hdr_type", r.pick(["SDR", "HDR10"])], ["source_tier", r.pick(["web", "remux"])],
        ["deep_analyzed", r.pick([0, 1])], ["path", path()],
      ] as const);
      database.prepare(`UPDATE quality_assessments SET ${change[0]} = ? WHERE id = (SELECT id FROM quality_assessments ORDER BY seeded_random() LIMIT 1)`).run(change[1]);
    },
    () => { database.prepare("DELETE FROM quality_assessments WHERE id = (SELECT id FROM quality_assessments ORDER BY seeded_random() LIMIT 1)").run(); },
    () => {
      runId += 1;
      const media = r.chance(0.8) ? one<{ id: number; path: string; size_bytes: number | null; last_imported_at: string | null }>(
        "SELECT id, path, size_bytes, last_imported_at FROM media_items ORDER BY seeded_random() LIMIT 1") : undefined;
      const state = r.pick(["queued", "processing", "completed", "completed", "failed"] as const);
      const preservation = state === "failed" ? r.pick([null, "quality-size-tradeoff", "dynamic-hdr-protected"]) : r.pick([null, null, null, "legacy-unspecified"]);
      const error = state === "failed" ? r.pick([null, "boom", "Bewust behouden: test", "bewust BEHOUDEN: test"]) : null;
      const size = media?.size_bytes ?? r.pick(sizes);
      database.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, completed_at, source_size_bytes, output_size_bytes,
        preservation_reason, error, source_imported_at, output_codec, terminal_outcome)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(`run-${runId}`, media?.id ?? null, media ? (r.chance(0.5) ? media.path.toUpperCase() : media.path) : path(), state,
          r.pick(T.slice(0, 4)), r.pick(T), state === "completed" ? r.pick([null, ...T]) : null,
          r.pick([size, 1000, null]), r.pick([size, 50, null]), preservation, error, r.pick([null, media?.last_imported_at ?? null, T[5]]),
          r.pick([null, "av1", "AV1", "hevc"]), r.pick([null, null, "retained", "completed"]));
    },
    () => {
      const change = r.pick([
        ["state", r.pick(["processing", "completed", "failed"])], ["updated_at", r.pick(T)], ["output_size_bytes", r.pick(sizes)],
        ["source_path", path()], ["terminal_outcome", r.pick([null, "retained"])], ["completed_at", r.pick([null, ...T])],
      ] as const);
      database.prepare(`UPDATE transcode_runs SET ${change[0]} = ? WHERE external_run_id = (SELECT external_run_id FROM transcode_runs ORDER BY seeded_random() LIMIT 1)`).run(change[1]);
    },
    () => { database.prepare("DELETE FROM transcode_runs WHERE external_run_id = (SELECT external_run_id FROM transcode_runs ORDER BY seeded_random() LIMIT 1)").run(); },
    () => {
      database.prepare(`INSERT OR IGNORE INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at, evidence_scope)
        SELECT external_run_id, ?, 'm', ?, ?, 95, ?, ?, ? FROM transcode_runs ORDER BY seeded_random() LIMIT 1`)
        .run(r.pick(["vmaf", "vmaf", "xpsnr"]), r.pick(["1", "2"]), r.pick([90.123, 94.5, 96.25, 97.5, 98.875, 99.1]), r.pick([0, 1, 1]),
          r.pick(T), r.pick([null, "sampled-aggregate", "full-file"]));
    },
    () => { database.prepare("DELETE FROM quality_comparisons WHERE id = (SELECT id FROM quality_comparisons ORDER BY seeded_random() LIMIT 1)").run(); },
    () => {
      const run = one<{ external_run_id: string }>("SELECT external_run_id FROM transcode_runs ORDER BY seeded_random() LIMIT 1");
      if (!run) return;
      database.prepare(`INSERT INTO stream_validations (external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at)
        VALUES (?, 1, ?, 1, 1, '{}', ?) ON CONFLICT(external_run_id) DO UPDATE SET audio_passed = excluded.audio_passed`)
        .run(run.external_run_id, r.pick([0, 1, 1]), r.pick(T));
    },
    () => {
      const run = one<{ external_run_id: string; media_id: number | null; source_path: string }>(
        "SELECT external_run_id, media_id, source_path FROM transcode_runs WHERE media_id IS NOT NULL ORDER BY seeded_random() LIMIT 1");
      if (!run) return;
      database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at)
        VALUES ('b1', ?, ?, ?, '/t', 'l', 'L', ?, ?) ON CONFLICT(external_run_id) DO UPDATE SET status = excluded.status`)
        .run(run.media_id, run.external_run_id, run.source_path, r.pick(["queued", "completed", "failed"]), T[0]);
    },
    () => {
      // A whole conversion: the AV1 file of a run's generation, measured and validated (each piece may fail).
      external += 1;
      runId += 1;
      const file = path();
      const size = r.pick([300, 400]);
      database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at, size_bytes)
        VALUES ('radarr', 'movie', 'Done', ?, 'av1', ?, ?, ?, ?)`).run(r.pick(["av1", "av1", "h265"]), file, `m${external}`, r.pick(T.slice(0, 3)), size);
      database.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, created_at, updated_at, completed_at, source_size_bytes, output_size_bytes, output_codec, terminal_outcome)
        VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)`).run(`run-${runId}`, r.chance(0.5) ? file.toLowerCase() : file, r.pick(T.slice(0, 4)), r.pick(T.slice(0, 4)),
        r.pick(T.slice(0, 6)), r.pick([1000, null]), r.pick([size, size, 10]), r.pick(["AV1", "av1", "hevc"]), r.pick([null, null, "retained"]));
      database.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
        VALUES (?, 'vmaf', 'm', '1', 97, 95, ?, ?)`).run(`run-${runId}`, r.pick([1, 1, 0]), r.pick(T.slice(0, 4)));
      if (r.chance(0.8)) {
        database.prepare(`INSERT INTO stream_validations (external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at)
          VALUES (?, 1, 1, ?, 1, '{}', ?)`).run(`run-${runId}`, r.pick([1, 1, 0]), T[0]);
      }
    },
    () => {
      // A handoff to Tdarr, usually with the reporter's own run of the same job: during it, just after it or much later.
      runId += 1;
      const file = path();
      const submitted = Date.parse(r.pick(T.slice(0, 5))) - 4 * 3_600_000;
      const time = (minutes: number) => new Date(submitted + minutes * 60_000).toISOString();
      const state = r.pick(["processing", "completed", "failed"] as const);
      const run = database.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, started_at, created_at, updated_at, completed_at, preservation_reason, failure_code)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      run.run(`tdarr:fuzz:${runId}`, file, state, time(0), time(0), time(60), state === "processing" ? null : time(60),
        state === "failed" ? r.pick([null, "quality-size-tradeoff"]) : null, null);
      if (r.chance(0.2)) return;
      const reported = r.pick(["processing", "completed", "completed", "failed"] as const);
      const created = r.pick([-90, 30, 30, 63, 200]);
      run.run(`tdarr-flow:fuzz-${runId}`, r.chance(0.5) ? file.toUpperCase() : file, reported, null, time(created), time(created + 5),
        reported === "processing" ? null : time(created + r.pick([5, 5, 100])), reported === "failed" ? r.pick([null, "quality-size-tradeoff"]) : null,
        reported === "failed" ? r.pick([null, "tdarr-run-superseded"]) : null);
    },
    () => { database.prepare("UPDATE quality_scan_runs SET completed_at = CASE WHEN completed_at IS NULL THEN ? ELSE NULL END WHERE id = 's1'").run(T[1]); },
  ];
  return () => {
    try {
      r.pick(writes)();
    } catch (error) {
      // A random write may hit a constraint (a queue item for a media/batch pair that exists); skip it.
      if (!(error instanceof Error) || !/constraint/i.test(error.message)) throw error;
    }
  };
}

function sections(payload: Pick<StatisticsPayload, (typeof SECTIONS)[number]>) {
  return Object.fromEntries(SECTIONS.map((section) => [section, payload[section]]));
}

function fromPaths(database: DatabaseConnection, payload: StatisticsPayload) {
  const scan = database.prepare(`SELECT generated_at FROM quality_scan_runs WHERE completed_at IS NOT NULL
    ORDER BY generated_at DESC, imported_at DESC LIMIT 1`).pluck().get() as string | undefined;
  return assembleStatistics(createStatisticsPathReader(database).read(null), {
    today: payload.trend.at(-1)!.day,
    scanGeneratedAt: scan ?? null,
    recentRuns: createRecentRunsReader(database),
  });
}

describe("statistics per physical path", () => {
  it("keep their totals equal to a fresh index while paths move", () => {
    const database = fixture();
    const write = mutator(database, 81);
    for (let index = 0; index < 150; index += 1) write();
    const all = createStatisticsPathReader(database).read(null);
    expect(all.length).toBeGreaterThan(5);
    const r = random(82);
    const options = { today: new Date().toISOString().slice(0, 10), scanGeneratedAt: null, recentRuns: createRecentRunsReader(database) };
    const live = createStatisticsIndex(all.slice(0, Math.floor(all.length / 2)));
    const current = new Map(all.slice(0, Math.floor(all.length / 2)).map((entry) => [entry.key, entry]));
    for (let step = 0; step < 200; step += 1) {
      const entry = r.pick(all);
      if (r.chance(0.3)) { live.remove(entry.key); current.delete(entry.key); } else { live.set(entry); current.set(entry.key, entry); }
      expect(live.figures(options), `step ${step}`).toEqual(createStatisticsIndex(current.values()).figures(options));
    }
  });

  it("assemble to exactly what the full statistics query gives, over random writes", () => {
    const reached = { runs: 0, measured: 0, tiers: 0, recent: 0, converted: 0, active: 0, trend: 0, reportedElsewhere: 0 };
    const storedRuns = (database: DatabaseConnection) => database.prepare("SELECT COUNT(*) FROM transcode_runs").pluck().get() as number;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const database = fixture();
      const write = mutator(database, seed);
      const service = createStatisticsService(database);
      for (let step = 0; step < 60; step += 1) {
        for (let index = 0; index < 4; index += 1) write();
        const payload = service.get();
        expect(sections(fromPaths(database, payload)), `seed ${seed}, step ${step}`).toEqual(sections(payload));
        reached.runs = Math.max(reached.runs, payload.processing.runs);
        reached.measured = Math.max(reached.measured, payload.quality.measuredRuns);
        reached.tiers = Math.max(reached.tiers, payload.distributions.sourceTiers.length);
        reached.recent = Math.max(reached.recent, payload.recentQualityRuns.length);
        reached.converted = Math.max(reached.converted, payload.processing.verifiedConversions + payload.quality.evidence.platformVerified);
        reached.active = Math.max(reached.active, payload.processing.active);
        reached.trend = Math.max(reached.trend, payload.trend.reduce((total, row) => total + row.runs, 0));
        reached.reportedElsewhere = Math.max(reached.reportedElsewhere, storedRuns(database) - payload.processing.runs);
      }
    }
    // The fixture reaches every part of the statistics at some point.
    for (const [part, value] of Object.entries(reached)) expect(value, part).toBeGreaterThan(0);
  });

  it("read for given paths equals the same paths read with everything", () => {
    const database = fixture();
    const write = mutator(database, 9);
    for (let index = 0; index < 120; index += 1) write();
    const reader = createStatisticsPathReader(database);
    const everything = reader.read(null);
    const keys = everything.map((entry) => entry.key);
    expect(keys.length).toBeGreaterThan(3);
    const some = keys.filter((_, index) => index % 2 === 0);
    expect(reader.read([...some, "/not/there.mkv"])).toEqual(everything.filter((entry) => some.includes(entry.key)));
  });
});

describe("incremental statistics, checked by full runs", () => {
  function shadowed(seed: number) {
    const database = fixture();
    const log = { log: vi.fn(), warn: vi.fn() };
    const shadow = createIncrementalStatistics(database, log);
    cleanup.push(() => shadow.close());
    const service = createStatisticsService(database);
    const reader = createStatisticsPathReader(database);
    /** One full run as the worker does it, with the shadow around it. */
    const cycle = (during?: () => void): StatisticsControlComparison => {
      shadow.beforeRun();
      const payload = service.get();
      const entries = reader.read(null);
      during?.();
      return shadow.afterRun(payload, entries);
    };
    return { database, log, shadow, cycle, write: mutator(database, seed) };
  }

  it("keeps the per-path statistics equal to the full projection over random writes", () => {
    for (const seed of [21, 22, 23]) {
      const { cycle, write, log } = shadowed(seed);
      expect(cycle()).toEqual({ outcome: "skipped", reason: "no-entries" });
      let checked = 0;
      for (let step = 0; step < 60; step += 1) {
        for (let index = 0; index <= step % 3; index += 1) write();
        const comparison = cycle();
        if (comparison.outcome === "skipped") {
          // Only a change of the latest scan forgets the state.
          expect(comparison.reason, `seed ${seed}, step ${step}`).toMatch(/no-entries|changed-everything/);
          continue;
        }
        checked += 1;
        expect(comparison, `seed ${seed}, step ${step}`).toMatchObject({ outcome: "match", snapshotChecked: true, differingSections: [] });
      }
      expect(checked).toBeGreaterThan(30);
      expect(log.warn).not.toHaveBeenCalled();
    }
  });

  it("serves every write from the per-path state exactly as the full statistics query", () => {
    for (const seed of [61, 62, 63, 64]) {
      const { database, cycle, write, shadow } = shadowed(seed);
      const service = createStatisticsService(database);
      expect(shadow.update()).toBeNull();
      cycle();
      let served = 0;
      for (let step = 0; step < 80; step += 1) {
        for (let index = 0; index <= step % 4; index += 1) write();
        const sectionsServed = shadow.update();
        if (sectionsServed === null) {
          // A change of the latest scan needs a full run; take one and go on.
          cycle();
          continue;
        }
        served += 1;
        expect(sections(sectionsServed), `seed ${seed}, step ${step}`).toEqual(sections(service.get()));
      }
      expect(served).toBeGreaterThan(50);
    }
  });

  it("serves nothing inside a transaction", () => {
    const { database, cycle, write, shadow } = shadowed(71);
    cycle();
    database.transaction(() => {
      write();
      expect(shadow.update()).toBeNull();
    })();
    expect(shadow.size()).not.toBeNull();
  });

  it("leaves paths written during the run out of the comparison and reads them again", () => {
    const { cycle, write } = shadowed(31);
    for (let index = 0; index < 30; index += 1) write();
    cycle();
    cycle();
    for (let step = 0; step < 30; step += 1) {
      const comparison = cycle(() => { write(); write(); });
      if (comparison.outcome !== "skipped") expect(comparison, `step ${step}`).toMatchObject({ outcome: "match" });
    }
    const last = cycle();
    if (last.outcome !== "skipped") expect(last).toMatchObject({ outcome: "match", snapshotChecked: true });
  });

  it("forgets its state on more changed paths than it reads", () => {
    const { database, cycle, shadow } = shadowed(41);
    cycle();
    const insert = database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES ('radarr', 'movie', 'Bulk', 'h264', 'non-av1', ?, ?, ?)`);
    for (let index = 0; index <= STATISTICS_PATH_LIMIT; index += 1) insert.run(`/Bulk/${index}.mkv`, `bulk-${index}`, T[0]);
    expect(cycle()).toEqual({ outcome: "skipped", reason: "no-entries" });
    expect(shadow.size()).toBeGreaterThan(STATISTICS_PATH_LIMIT);
    expect(cycle()).toMatchObject({ outcome: "match", snapshotChecked: true });
  });

  it("reports a difference by count and figure only, without paths or titles", () => {
    const { database, cycle, log } = shadowed(51);
    database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at, size_bytes)
      VALUES ('radarr', 'movie', 'Secret Title', 'h264', 'non-av1', '/Private/Secret.mkv', 'x', ?, 10)`).run(T[0]);
    cycle();
    // A write the journal cannot see: a second connection would be caught by data_version, so drop the triggers.
    for (const name of database.prepare("SELECT name FROM sqlite_temp_master WHERE type = 'trigger'").pluck().all() as string[]) {
      database.exec(`DROP TRIGGER temp.${name}`);
    }
    database.prepare("UPDATE media_items SET size_bytes = 99").run();
    const comparison = cycle();
    expect(comparison).toMatchObject({ outcome: "mismatch", differing: 1, snapshotChecked: true });
    expect((comparison as { differingSections: string[] }).differingSections).toContain("library.totalBytes");
    const line = String(log.warn.mock.calls.at(-1)![0]);
    expect(line).toContain("figures differ in");
    expect(line).not.toMatch(/secret|private/i);
  });
});
