import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { resolveMigrationsDirectory, runMigrations } from "../db/migrate";
import { getPriorityScoreSql } from "../domain/priorityScoring";
import { createMediaRepository } from "../repositories/mediaRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const normalize = (sql: string) => sql.replace(/\s+/g, " ").trim();

function fixture() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  cleanup.push(() => database.close());
  const media = createMediaRepository(database);
  media.upsertMany(Array.from({ length: 60 }, (_, index) => ({
    source: "radarr" as const, instanceId: "default", mediaType: index % 3 === 0 ? "episode" as const : "movie" as const,
    title: `Title ${index % 7}`, secondaryTitle: index % 2 ? `Part ${index}` : null,
    codecRaw: ["H264", "HEVC", "AV1"][index % 3]!, codecNormalized: (["h264", "h265", "av1"] as const)[index % 3]!,
    status: index % 3 === 2 ? "av1" as const : "non-av1" as const, resolution: index % 4 ? "1080p" : "2160p",
    sizeBytes: (index % 5) * 6 * 1024 ** 3, path: `/media/${index}.mkv`, qualityProfile: "HD",
    externalMediaId: `m-${index}`, updatedAt: `2026-10-${String(1 + (index % 20)).padStart(2, "0")}T00:00:00.000Z`,
    lastImportedAt: index % 4 === 0 ? null : `2026-09-${String(1 + (index % 28)).padStart(2, "0")}T00:00:00.000Z`,
  })));
  return { database, media };
}

// Captures the SQL a repository call prepares, so the plan check uses the real query.
function plansOf(database: ReturnType<typeof fixture>["database"], run: () => void): string[] {
  const prepared: string[] = [];
  const original = database.prepare.bind(database);
  (database as { prepare: typeof database.prepare }).prepare = ((sql: string) => { prepared.push(sql); return original(sql); }) as typeof database.prepare;
  try { run(); } finally { (database as { prepare: typeof database.prepare }).prepare = original; }
  return prepared.filter(sql => /FROM media_items/.test(sql)).map(sql => {
    const params: Record<string, unknown> = { limit: 24, offset: 0 };
    return (original(`EXPLAIN QUERY PLAN ${sql}`).all(params) as Array<{ detail: string }>).map(row => row.detail).join(" | ");
  });
}

describe("overview order indexes", () => {
  it("keeps the indexed priority expression identical to the scoring SQL", () => {
    const migration = readFileSync(join(resolveMigrationsDirectory(), "040_overview_order_indexes.sql"), "utf8");
    expect(normalize(migration)).toContain(normalize(`((${getPriorityScoreSql()}) DESC, title COLLATE NOCASE`));
  });

  it("reads the first priorities and recent imports from the indexes instead of sorting every row", () => {
    const { database, media } = fixture();
    expect(plansOf(database, () => media.queryItems({ priorityOnly: true, limit: 24, offset: 0, order: "priorities" })).join(" "))
      .toContain("USING INDEX idx_media_items_priority_order");
    expect(plansOf(database, () => media.queryItems({ imported: "known", sort: "updated", direction: "desc", limit: 8 })).join(" "))
      .toContain("USING INDEX idx_media_items_recent_import");
  });

  it("returns the same rows in the same order as a full sort", () => {
    const { database, media } = fixture();
    const indexed = media.queryItems({ priorityOnly: true, limit: 24, offset: 0, order: "priorities" }).map(item => item.id);
    const recent = media.queryItems({ imported: "known", sort: "updated", direction: "desc", limit: 8 }).map(item => item.id);
    database.exec("DROP INDEX idx_media_items_priority_order; DROP INDEX idx_media_items_recent_import;");
    expect(media.queryItems({ priorityOnly: true, limit: 24, offset: 0, order: "priorities" }).map(item => item.id)).toEqual(indexed);
    expect(media.queryItems({ imported: "known", sort: "updated", direction: "desc", limit: 8 }).map(item => item.id)).toEqual(recent);
  });
});
