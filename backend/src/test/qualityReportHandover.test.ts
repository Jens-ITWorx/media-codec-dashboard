import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createQualityReportStore } from "../services/qualityReportStore";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const item = (n: number) => ({ audit_version: "1.2.0", path: `/movies/m${n}.mkv`, name: `M${n}`, codec: "hevc", source_tier: "Blu-ray",
  source_confidence: "high", quality_score: 80, redownload_priority: 0, priority_label: "GEEN", recommendation: "Keep" });

function report(count: number) {
  const directory = mkdtempSync(join(tmpdir(), "quality-handover-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "quality.json");
  writeFileSync(path, JSON.stringify(Array.from({ length: count }, (_, n) => item(n))));
  return path;
}

describe("quality report handover from the worker", () => {
  it("receives a large report in portions, complete and in order", async () => {
    const path = report(9_000);
    const store = createQualityReportStore(path);
    expect(await store.warm()).toBe(true);
    const items = store.readSnapshot()!.items;
    expect(items).toHaveLength(9_000);
    expect(items.map((entry) => entry.name).slice(0, 2)).toEqual(["M0", "M1"]);
    expect(items[8_999]!.name).toBe("M8999");
  });

  it("keeps the items of a rewritten but identical report and takes its new time", async () => {
    const path = report(3);
    const store = createQualityReportStore(path);
    await store.warm();
    const first = store.readSnapshot()!;
    const later = new Date(Date.now() + 120_000);
    writeFileSync(path, JSON.stringify([item(0), item(1), item(2)]));
    utimesSync(path, later, later);
    expect(await store.warm()).toBe(true);
    const second = store.readSnapshot()!;
    expect(second.items.every((entry, n) => entry === first.items[n])).toBe(true);
    expect(second.generatedAt).toBe(later.toISOString());
    writeFileSync(path, JSON.stringify([item(0), item(1)]));
    utimesSync(path, new Date(later.getTime() + 60_000), new Date(later.getTime() + 60_000));
    expect(await store.warm()).toBe(true);
    expect(store.readSnapshot()!.items.map((entry) => entry.name)).toEqual(["M0", "M1"]);
    expect(await store.warm()).toBe(false);
  });
});
