import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createQualityControlRepository, createWorkspaceIndex, workspacePathKey, type QualityControlWorkspaceSnapshot } from "../repositories/qualityControlRepository";
import { createQualityWorkspaceProjection, INCREMENTAL_PATH_LIMIT, type ControlComparison } from "../services/qualityWorkspaceProjection";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const T = ["2026-12-01T10:00:00.000Z", "2026-12-02T10:00:00.000Z", "2026-12-03T10:00:00.000Z"];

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
  };
}

function fixture() {
  const database = createDatabaseConnection(":memory:");
  cleanup.push(() => database.close());
  runMigrations(database);
  database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
    VALUES ('s0', ?, '1.2.0', ?, 0, ?, 'k0'), ('s1', ?, '1.2.0', ?, 0, ?, 'k1')`).run(T[0], T[0], T[0], T[1], T[1], T[1]);
  const repository = createQualityControlRepository(database);
  const log = { log: vi.fn(), warn: vi.fn() };
  const shadow = createQualityWorkspaceProjection(database, repository, log);
  cleanup.push(() => shadow.close());
  /** One full run as the worker does it, with the shadow around it. */
  const cycle = (during?: () => void): ControlComparison => {
    shadow.beforeRun();
    const projection = repository.getWorkspaceProjection();
    during?.();
    return shadow.afterRun(projection.snapshot, projection.entries);
  };
  return { database, repository, shadow, log, cycle };
}

/** Writes of every kind the workspace reads, over a few paths in differing case. */
function mutator(database: DatabaseConnection, seed: number) {
  const r = random(seed);
  const folders = ["/Media/Show", "/media/show", "/MEDIA/Show", "/Media/Film"];
  const path = () => `${r.pick(folders)}/${r.pick(["A", "b", "C", "d", "E"])}.mkv`;
  let mediaId = 0;
  let runId = 0;
  const one = <T>(sql: string): T | undefined => database.prepare(sql).get() as T | undefined;
  const writes: Array<() => void> = [
    () => {
      mediaId += 1;
      database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at, size_bytes, last_imported_at)
        VALUES (?, 'radarr', 'movie', ?, ?, 'non-av1', ?, ?, ?, ?, ?)`)
        .run(mediaId, r.pick(["Alpha", "alpha", "Beta"]), r.pick(["h264", "av1"]), path(), `m${mediaId}`, r.pick(T), r.pick([null, 100, 200]), r.pick([null, T[0], T[2]]));
    },
    () => {
      const row = one<{ id: number }>("SELECT id FROM media_items ORDER BY RANDOM() LIMIT 1");
      if (!row) return;
      const change = r.pick([
        ["size_bytes", r.pick([null, 100, 200])], ["last_imported_at", r.pick([null, T[0], T[2]])],
        ["path", path()], ["title", r.pick(["Alpha", "Gamma"])], ["updated_at", r.pick(T)],
      ] as const);
      database.prepare(`UPDATE media_items SET ${change[0]} = ? WHERE id = ?`).run(change[1], row.id);
    },
    () => { database.prepare("DELETE FROM media_items WHERE id = (SELECT id FROM media_items ORDER BY RANDOM() LIMIT 1)").run(); },
    () => {
      database.prepare(`INSERT INTO quality_assessments (scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
        action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at, source_size_bytes, source_imported_at,
        decision_code, source_reason_code)
        VALUES (?, ?, ?, 'name.mkv', ?, '1080p', 'SDR', ?, ?, ?, 50, 1, 'x', '[]', ?, ?, ?, ?, ?, ?)`)
        .run(r.pick(["s1", "s1", "s0"]), `r${Math.random()}`, path(), r.pick(["h264", "av1", "unknown"]), r.pick(["web", "remux", "hdtv"]),
          r.pick(["high", "medium", "low"]), r.pick([0, 40, 55, 70]), r.pick(["", "", "probe failed"]), r.pick(T), r.pick([null, 100, 200]),
          r.pick([null, T[0], T[2]]), r.pick([null, "replace-source", "source-upgrade-optional"]), r.pick([null, null, "playback-dolby-vision-only"]));
    },
    () => {
      const change = r.pick([
        ["action_priority", r.pick([0, 40, 55, 70])], ["codec", r.pick(["h264", "av1"])], ["source_confidence", r.pick(["high", "low"])],
        ["probe_error", r.pick(["", "probe failed"])], ["path", path()],
      ] as const);
      database.prepare(`UPDATE quality_assessments SET ${change[0]} = ? WHERE id = (SELECT id FROM quality_assessments ORDER BY RANDOM() LIMIT 1)`).run(change[1]);
    },
    () => { database.prepare("DELETE FROM quality_assessments WHERE id = (SELECT id FROM quality_assessments ORDER BY RANDOM() LIMIT 1)").run(); },
    () => {
      runId += 1;
      const media = r.chance(0.7) ? one<{ id: number; path: string }>("SELECT id, path FROM media_items ORDER BY RANDOM() LIMIT 1") : undefined;
      const preservation = r.pick([null, null, "quality-size-tradeoff", "dynamic-hdr-protected"]);
      database.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, source_size_bytes, output_size_bytes,
        preservation_reason, error, policy_version, source_imported_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(`run-${runId}`, media?.id ?? null, media ? media.path.toUpperCase() : path(), preservation ? "failed" : r.pick(["queued", "processing", "completed", "failed"]),
          r.pick(T), r.pick(T), r.pick([null, 100, 200]), r.pick([null, 50]), preservation, preservation ? "Bewust behouden: test" : null,
          r.pick([null, "adaptive-av1-v1"]), r.pick([null, T[0], T[2]]));
    },
    () => {
      const change = r.pick([
        ["state", r.pick(["processing", "completed", "failed"])], ["updated_at", r.pick(T)], ["output_size_bytes", r.pick([null, 50, 100])],
        ["source_path", path()],
      ] as const);
      database.prepare(`UPDATE transcode_runs SET ${change[0]} = ? WHERE external_run_id = (SELECT external_run_id FROM transcode_runs ORDER BY RANDOM() LIMIT 1)`).run(change[1]);
    },
    () => { database.prepare("DELETE FROM transcode_runs WHERE external_run_id = (SELECT external_run_id FROM transcode_runs ORDER BY RANDOM() LIMIT 1)").run(); },
    () => {
      database.prepare(`INSERT OR IGNORE INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
        SELECT external_run_id, 'vmaf', 'vmaf', ?, ?, 95, ?, ? FROM transcode_runs ORDER BY RANDOM() LIMIT 1`)
        .run(r.pick(["1", "2"]), r.pick([90, 97]), r.pick([0, 1]), r.pick(T));
    },
    () => {
      const run = one<{ external_run_id: string }>("SELECT external_run_id FROM transcode_runs ORDER BY RANDOM() LIMIT 1");
      if (!run) return;
      database.prepare(`INSERT INTO stream_validations (external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at)
        VALUES (?, 1, ?, 1, 1, '{}', ?) ON CONFLICT(external_run_id) DO UPDATE SET audio_passed = excluded.audio_passed`)
        .run(run.external_run_id, r.pick([0, 1]), r.pick(T));
    },
  ];
  return () => r.pick(writes)();
}

describe("quality workspace projection, checked by full runs", () => {
  it("starts without per-path state and takes it from the first full run", () => {
    const { cycle, shadow } = fixture();
    expect(cycle()).toEqual({ outcome: "skipped", reason: "no-entries" });
    expect(shadow.size()).toBe(0);
    expect(cycle()).toMatchObject({ outcome: "match", snapshotChecked: true, snapshotMatches: true });
  });

  it("keeps the per-path state equal to the full projection over random writes", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { database, cycle, log } = fixture();
      const write = mutator(database, seed);
      cycle();
      for (let step = 0; step < 80; step += 1) {
        const writes = 1 + (step % 3);
        for (let index = 0; index < writes; index += 1) write();
        const comparison = cycle();
        expect(comparison, `seed ${seed}, step ${step}`).toMatchObject({ outcome: "match", snapshotChecked: true, snapshotMatches: true });
      }
      expect(log.warn).not.toHaveBeenCalled();
      expect((cycle() as { compared: number }).compared).toBeGreaterThan(0);
    }
  });

  it("serves every write from the per-path state exactly as a full run would", () => {
    // Build time and evidence age depend on the clock, not on the data.
    const comparable = (snapshot: QualityControlWorkspaceSnapshot) =>
      JSON.stringify({ ...snapshot, generatedAt: null, summary: { ...snapshot.summary, evidenceAgeSeconds: null } });
    for (const seed of [31, 32, 33, 34, 35]) {
      const { database, repository, cycle, shadow } = fixture();
      const write = mutator(database, seed);
      expect(shadow.update()).toBeNull();
      cycle();
      for (let step = 0; step < 120; step += 1) {
        const writes = 1 + (step % 4);
        for (let index = 0; index < writes; index += 1) write();
        const served = shadow.update();
        expect(served, `seed ${seed}, step ${step}`).not.toBeNull();
        expect(comparable(served!), `seed ${seed}, step ${step}`).toBe(comparable(repository.getWorkspaceProjection().snapshot));
      }
      expect(cycle()).toMatchObject({ outcome: "match", snapshotChecked: true, snapshotMatches: true });
    }
  });

  it("serves nothing inside a transaction and after a change to everything", () => {
    const { database, cycle, shadow } = fixture();
    const write = mutator(database, 41);
    cycle();
    database.transaction(() => {
      write();
      expect(shadow.update()).toBeNull();
    })();
    expect(shadow.update()).not.toBeNull();
    database.prepare("UPDATE quality_scan_runs SET completed_at = NULL WHERE id = 's1'").run();
    expect(shadow.update()).toBeNull();
    expect(shadow.size()).toBeNull();
  });

  it("leaves paths written during the run out of the comparison and reads them again", () => {
    for (const seed of [11, 12, 13]) {
      const { database, cycle } = fixture();
      const write = mutator(database, seed);
      for (let index = 0; index < 20; index += 1) write();
      cycle();
      for (let step = 0; step < 40; step += 1) {
        expect(cycle(() => { write(); write(); }), `seed ${seed}, step ${step}`).toMatchObject({ outcome: "match" });
      }
      expect(cycle()).toMatchObject({ outcome: "match", snapshotChecked: true, snapshotMatches: true });
    }
  });

  it("forgets its state on a new latest scan and on more changed paths than it reads", () => {
    const { database, cycle, shadow } = fixture();
    const write = mutator(database, 21);
    for (let index = 0; index < 10; index += 1) write();
    cycle();
    database.prepare("UPDATE quality_scan_runs SET completed_at = NULL WHERE id = 's1'").run();
    expect(cycle()).toEqual({ outcome: "skipped", reason: "no-entries" });
    expect(cycle()).toMatchObject({ outcome: "match" });

    const insert = database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES ('radarr', 'movie', 'Bulk', 'h264', 'non-av1', ?, ?, ?)`);
    for (let index = 0; index <= INCREMENTAL_PATH_LIMIT; index += 1) insert.run(`/Bulk/${index}.mkv`, `bulk-${index}`, T[0]);
    expect(cycle()).toEqual({ outcome: "skipped", reason: "no-entries" });
    expect(shadow.size()).toBeGreaterThan(INCREMENTAL_PATH_LIMIT);
    expect(cycle()).toMatchObject({ outcome: "match" });
  });

  it("reports a difference by count only, without paths or titles", () => {
    const { database, repository, log } = fixture();
    database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES (1, 'radarr', 'movie', 'Secret Title', 'h264', 'non-av1', '/Private/Secret.mkv', '1', ?)`).run(T[0]);
    const lying = {
      ...repository,
      getWorkspaceEntries: (keys: string[]) => repository.getWorkspaceEntries(keys).map((entry) => ({ ...entry, priority: 99 })),
    };
    const shadow = createQualityWorkspaceProjection(database, lying, log);
    cleanup.push(() => shadow.close());
    const cycle = () => {
      shadow.beforeRun();
      const projection = repository.getWorkspaceProjection();
      return shadow.afterRun(projection.snapshot, projection.entries);
    };
    cycle();
    database.prepare("UPDATE media_items SET size_bytes = 5").run();
    expect(cycle()).toMatchObject({ outcome: "mismatch", differing: 1, missing: 0, extra: 0, snapshotChecked: true });
    expect(log.warn).toHaveBeenCalledTimes(1);
    const line = String(log.warn.mock.calls[0]![0]);
    expect(line).toContain("1 differ");
    expect(line).not.toMatch(/secret/i);
    expect(cycle()).toMatchObject({ outcome: "match" });
  });

  it("keeps its ranked lists equal to a fresh sort while entries move", () => {
    const r = random(51);
    const states = ["ready-to-encode", "source-review", "qc-failed", "verified", "exception"] as const;
    const entry = (key: string) => ({
      key, mediaId: r.chance(0.9) ? 1 : null, state: r.pick(states), decision: "ready-for-av1" as const, disposition: "accepted" as const,
      priority: r.pick([null, 10, 50, 50, 90]), title: r.pick(["Alpha", "alpha", "Beta", "Émile"]), updatedAt: r.pick([null, ...T]),
      runId: r.pick([null, "run-1", "run-2"]), sourceTier: "web", superseded: r.chance(0.2),
    });
    const keys = Array.from({ length: 60 }, (_, index) => `/m/${index}.mkv`);
    const live = createWorkspaceIndex(keys.slice(0, 30).map(entry));
    const current = new Map(keys.slice(0, 30).map((key) => [key, live.get(key)!]));
    for (let step = 0; step < 400; step += 1) {
      const key = r.pick(keys);
      if (r.chance(0.3)) { live.remove(key); current.delete(key); } else { const next = entry(key); live.set(next); current.set(key, next); }
      const fresh = createWorkspaceIndex(current.values()).view();
      const view = live.view();
      expect(view.counts, `step ${step}`).toEqual(fresh.counts);
      expect(view.review.map((item) => item.key)).toEqual(fresh.review.map((item) => item.key));
      expect(view.ready.map((item) => item.key)).toEqual(fresh.ready.map((item) => item.key));
      expect(view.processing.map((item) => item.key)).toEqual(fresh.processing.map((item) => item.key));
    }
  });

  it("keys paths the way SQLite folds them, ASCII only", () => {
    expect(workspacePathKey("/Media/ÉTÉ/Show.MKV")).toBe("/media/ÉtÉ/show.mkv");
  });
});
