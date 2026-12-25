import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { qualitySnapshotIdentity, qualitySnapshotIdentityAsync } from "../domain/qualitySnapshotIdentity";
import { createQualityReportStore } from "../services/qualityReportStore";
import type { QualityProcessingOutcome } from "../repositories/qualityControlRepository";

const cleanup: Array<() => void> = [];

// The page may first show the previous projection and rebuild it right after the
// request; this returns the view once that rebuild has run.
async function settled<T>(read: () => T): Promise<T> {
  read();
  await new Promise(resolve => setImmediate(resolve));
  return read();
}

afterEach(() => {
  vi.useRealTimers();
  while (cleanup.length > 0) cleanup.pop()?.();
});

function reportItem(name: string) {
  return {
    audit_version: "1.2.0",
    path: `/movies/${name}.mkv`,
    name,
    codec: "hevc",
    source_tier: "Blu-ray",
    source_confidence: "high",
    quality_score: 90,
    redownload_priority: 0,
    priority_label: "GEEN",
    recommendation: "Keep",
  };
}

describe("quality report refresh", () => {
  it("ranks beyond the collection cap and keeps hidden items selectable on a cache hit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-collection-cap-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    const films = Array.from({ length: 245 }, (_, i) => ({
      ...reportItem("Film-" + String(i).padStart(3, "0")), size_bytes: 1000 + i,
    }));
    const episodes = ["A", "B"].map(name => ({
      ...reportItem(name), path: "/series/Last/Season 1/" + name + ".mkv", size_bytes: 800,
    }));
    writeFileSync(path, JSON.stringify([...films, ...episodes]));
    const store = createQualityReportStore(path);
    await store.warm();
    const query = { sort: "size", direction: "desc" } as const;
    const first = store.list({ ...query, collectionLimit: 1 });
    // The group totals count all 246 titles (247 files), not only the one returned.
    expect(first.collectionPage).toEqual({ hasMore: true, returned: 1, total: 246, limit: 1, groups: { other: { titles: 246, files: 247 } } });
    expect(first.collections[0]).toMatchObject({ title: "Last", total: 2, sizeBytes: 1600 });
    const hidden = store.readSnapshot()!.items.find(item => item.name === "Film-000")!;
    const { id, collectionId } = hidden;
    const readId = vi.fn(() => id);
    const readCollection = vi.fn(() => collectionId);
    Object.defineProperties(hidden, { id: { get: readId }, collectionId: { get: readCollection } });
    const cached = store.list({ ...query, limit: 1, collectionLimit: 1 });
    expect(cached.selectedItem).toEqual(cached.items[0]);
    expect(readId).not.toHaveBeenCalled();
    expect(readCollection).not.toHaveBeenCalled();
    expect(store.list({ ...query, limit: 1, selectedId: id }).selectedItem?.id).toBe(id);
    const expanded = store.list({ ...query, collectionLimit: 240, collection: hidden.collectionId });
    expect(expanded.collectionPage).toEqual({ hasMore: true, returned: 240, total: 246, limit: 240, groups: { other: { titles: 246, files: 247 } } });
    expect(expanded.collections[239]?.sizeBytes).toBe(1006);
    expect(expanded.selectedItem?.id).toBe(hidden.id);
    expect(expanded.page.total).toBe(1);
    expect(store.list({ ...query, direction: "asc" }).collections[0]?.id).toBe(hidden.collectionId);
    expect(store.list({ ...query, mediaKind: "series" }).collectionPage).toMatchObject({ total: 1, hasMore: false });
    expect(store.list({ ...query, collectionLimit: 1 })).toEqual(first);
  });

  it("preserves complete normalized decisions for untracked files and restores them when outcomes disappear", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-base-projection-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([
      reportItem("source"),
      { ...reportItem("av1"), codec: "av1", deep_analyzed: true, block_mean: 1.3, blur_mean: 20 },
      { ...reportItem("unknown"), codec: "unknown", probe_error: "Unreadable fixture" },
      { ...reportItem("uncertain"), source_confidence: "low" },
      { ...reportItem("dv"), hdr_type: "Dolby Vision", dolby_vision: true, dv_profile: 5, playback_metadata_version: 1 },
    ]));
    const active: QualityProcessingOutcome = {
      sourcePath: "/movies/source.mkv", status: "processing", externalRunId: "temporary-run", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null, terminalOutcome: "active",
    };
    let outcomes: QualityProcessingOutcome[] = [];
    const mapOutcomePath = vi.fn((path: string) => path);
    const store = createQualityReportStore(path, { getProcessingOutcomes: () => outcomes, mapOutcomePath });
    await store.warm();
    const original = store.readSnapshot()!.items;
    const byId = (items: typeof original) => [...items].sort((a,b) => a.id.localeCompare(b.id));
    const initial = store.list();
    expect(byId(initial.items)).toEqual(byId(original));
    expect(mapOutcomePath).toHaveBeenCalledTimes(original.length);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_001);
    try {
      outcomes = [active];
      const changed = await settled(() => store.list());
      expect(changed.items.find(item => item.name === "source")?.decision.code).toBe("processing");
      expect(byId(changed.items.filter(item => item.name !== "source"))).toEqual(byId(original.filter(item => item.name !== "source")));
      now.mockReturnValue(Date.now() + 5_001);
      outcomes = [];
      const restored = await settled(() => store.list());
      expect(byId(restored.items)).toEqual(byId(original));
      expect(restored.summary).toEqual(initial.summary);
      expect(store.readSnapshot()!.items).toEqual(original);
      expect(mapOutcomePath).toHaveBeenCalledTimes(original.length);
      writeFileSync(path, JSON.stringify([reportItem("fresh-report")]));
      await store.warm();
      expect(store.list().items[0]?.name).toBe("fresh-report");
      expect(mapOutcomePath).toHaveBeenCalledTimes(original.length + 1);
      writeFileSync(path, JSON.stringify([{ ...reportItem("fresh-report"), codec: "av1" }]));
      await store.warm();
      expect(store.list().items[0]?.decision.code).toBe("av1-present");
      expect(mapOutcomePath).toHaveBeenCalledTimes(original.length + 1);
    } finally { now.mockRestore(); }
  });

  it("awaits one fresh asynchronous outcome read and retains the five-second expiry", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-async-outcomes-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const readSync = vi.fn(() => []);
    let release!: (items: QualityProcessingOutcome[]) => void;
    const readAsync = vi.fn(() => new Promise<QualityProcessingOutcome[]>(resolve => { release = resolve; }));
    const store = createQualityReportStore(path, { getProcessingOutcomes: readSync, getProcessingOutcomesAsync: readAsync });
    await store.warm();
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const first = store.prepareProcessingOutcomes();
      expect(store.prepareProcessingOutcomes()).toBe(first);
      expect(readSync).not.toHaveBeenCalled();
      release([]);
      await first;
      expect(store.list().summary.decisions["ready-for-av1"]).toBe(1);
      await store.prepareProcessingOutcomes();
      expect(readAsync).toHaveBeenCalledTimes(1);
      now.mockReturnValue(15_001);
      const expired = store.prepareProcessingOutcomes();
      expect(readAsync).toHaveBeenCalledTimes(2);
      release([]);
      await expired;
      expect(readSync).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it("survives a failed background refresh that no caller waits for", async () => {
    // On 2026-12-24 a busy host let the reader miss its deadline during such a refresh: the
    // rejection had no handler, so Node stopped the whole server.
    const directory = mkdtempSync(join(tmpdir(), "quality-failed-refresh-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const readSync = vi.fn(() => [] as QualityProcessingOutcome[]);
    const readAsync = vi.fn<() => Promise<QualityProcessingOutcome[]>>().mockResolvedValue([]);
    const store = createQualityReportStore(path, { getProcessingOutcomes: readSync, getProcessingOutcomesAsync: readAsync });
    await store.warm();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      await store.prepareProcessingOutcomes();
      now.mockReturnValue(15_001);
      let fail!: (error: Error) => void;
      readAsync.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
      await store.prepareProcessingOutcomes({ background: true });
      fail(new Error("Quality processing outcomes reader timed out"));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      // The view keeps the previous snapshot and the next call tries again.
      expect(store.list().items).toHaveLength(1);
      expect(readSync).not.toHaveBeenCalled();
      expect(readAsync).toHaveBeenCalledTimes(3);
      await new Promise(resolve => setImmediate(resolve));
      // A caller that does wait still hears about a failure.
      now.mockReturnValue(20_002 + 300_001);
      readAsync.mockRejectedValueOnce(new Error("Quality processing outcomes reader timed out"));
      await expect(store.prepareProcessingOutcomes()).rejects.toThrow("timed out");
    } finally { now.mockRestore(); process.off("unhandledRejection", unhandled); }
  });

  it("lets the page view use the previous outcome snapshot while one background refresh runs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-stale-view-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const active: QualityProcessingOutcome = {
      sourcePath: "/movies/one.mkv", status: "processing", externalRunId: "run", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null, terminalOutcome: "active",
    };
    const readSync = vi.fn(() => [] as QualityProcessingOutcome[]);
    let release!: (items: QualityProcessingOutcome[]) => void;
    const readAsync = vi.fn(() => new Promise<QualityProcessingOutcome[]>(resolve => { release = resolve; }));
    const store = createQualityReportStore(path, { getProcessingOutcomes: readSync, getProcessingOutcomesAsync: readAsync });
    await store.warm();
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const first = store.prepareProcessingOutcomes({ background: true });
      release([]);
      await first;
      expect(store.list().items[0]?.decision.code).toBe("ready-for-av1");
      now.mockReturnValue(15_001);
      await store.prepareProcessingOutcomes({ background: true });
      expect(readAsync).toHaveBeenCalledTimes(2);
      expect(store.list().items[0]?.decision.code).toBe("ready-for-av1");
      expect(readSync).not.toHaveBeenCalled();
      release([active]);
      await Promise.resolve(); await Promise.resolve();
      expect((await settled(() => store.list())).items[0]?.decision.code).toBe("processing");
      // Beyond the stale window the page waits for a fresh read again.
      now.mockReturnValue(15_001 + 5_000 + 300_001);
      let done = false;
      const late = store.prepareProcessingOutcomes({ background: true }).then(() => { done = true; });
      await Promise.resolve();
      expect(done).toBe(false);
      release([]);
      await late;
      expect(readSync).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it("prebuilds the page view after a background refresh only while the page is in use", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-prewarm-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    let release!: (items: QualityProcessingOutcome[]) => void;
    const readAsync = vi.fn(() => new Promise<QualityProcessingOutcome[]>(resolve => { release = resolve; }));
    const getLibraryIdentities = vi.fn(() => new Map());
    const store = createQualityReportStore(path, { getProcessingOutcomes: () => [], getProcessingOutcomesAsync: readAsync, getLibraryIdentities });
    await store.warm();
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const refreshAt = async (time: number) => {
      now.mockReturnValue(time);
      const pending = store.prepareProcessingOutcomes();
      release([]);
      await pending;
      await new Promise(resolve => setImmediate(resolve));
    };
    try {
      await refreshAt(10_000);
      store.list({ limit: 25 });
      const viewed = getLibraryIdentities.mock.calls.length;
      await refreshAt(16_000);
      expect(getLibraryIdentities.mock.calls.length).toBe(viewed + 1);
      // The prewarm itself does not count as use: 125 s after the last real
      // request it stops, although the prewarm at 16 s was only 119 s ago.
      await refreshAt(135_000);
      expect(getLibraryIdentities.mock.calls.length).toBe(viewed + 1);
    } finally { now.mockRestore(); }
  });

  it("shows the previous projection for at most five minutes and rebuilds it right after the request", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-stale-projection-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const active: QualityProcessingOutcome = {
      sourcePath: "/movies/one.mkv", status: "processing", externalRunId: "run", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null, terminalOutcome: "active",
    };
    let outcomes: QualityProcessingOutcome[] = [];
    const store = createQualityReportStore(path, { getProcessingOutcomes: () => outcomes });
    await store.warm();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      expect(store.list().items[0]?.decision.code).toBe("ready-for-av1");
      // A new outcome snapshot: the page still sees the previous projection once...
      now.mockReturnValue(1_000_000 + 5_001);
      outcomes = [active];
      expect(store.list().items[0]?.decision.code).toBe("ready-for-av1");
      // ...and the rebuild that ran right after makes the next view current.
      await new Promise(resolve => setImmediate(resolve));
      expect(store.list().items[0]?.decision.code).toBe("processing");
      // Admission-facing reads are always current.
      expect(store.findById(store.readSnapshot()!.items[0]!.id)?.decision.code).toBe("processing");
      // Older than five minutes: the page waits for the current projection.
      outcomes = [];
      now.mockReturnValue(1_000_000 + 5_001 + 300_001);
      expect(store.list().items[0]?.decision.code).toBe("ready-for-av1");
    } finally { now.mockRestore(); }
  });

  it("serves the operations-page decision counts like the page, while the strict summary stays current", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-view-summary-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const active: QualityProcessingOutcome = {
      sourcePath: "/movies/one.mkv", status: "processing", externalRunId: "run", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null, terminalOutcome: "active",
    };
    let outcomes: QualityProcessingOutcome[] = [];
    const store = createQualityReportStore(path, { getProcessingOutcomes: () => outcomes });
    await store.warm();
    const now = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
    try {
      expect(store.getDecisionSummaryForView()).toMatchObject({ processing: 0, "ready-for-av1": 1 });
      now.mockReturnValue(2_000_000 + 5_001);
      outcomes = [active];
      expect(store.getDecisionSummaryForView()).toMatchObject({ processing: 0, "ready-for-av1": 1 });
      await new Promise(resolve => setImmediate(resolve));
      expect(store.getDecisionSummaryForView()).toMatchObject({ processing: 1, "ready-for-av1": 0 });
      outcomes = [];
      now.mockReturnValue(2_000_000 + 10_002);
      expect(store.getDecisionSummary()).toMatchObject({ processing: 0, "ready-for-av1": 1 });
    } finally { now.mockRestore(); }
  });

  it("matches a full projection exactly after one outcome changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-rebuild-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify(Array.from({ length: 40 }, (_, index) => ({ ...reportItem(`title-${index}`), codec: index % 5 === 0 ? "av1" : "hevc" }))));
    const outcome = (index: number, patch: Partial<QualityProcessingOutcome> = {}): QualityProcessingOutcome => ({
      sourcePath: `/movies/title-${index}.mkv`, status: index % 2 === 0 ? "verified" : "preserved", externalRunId: `run-${index}`, updatedAt: "2026-10-18T00:00:00Z", error: null,
      preservationReason: index % 2 === 0 ? null : "quality-size-tradeoff", preservationDetail: null, preservationEvidence: null, failureCode: null,
      comparisonCount: 3, comparisonFailures: 0, comparisonMetric: "vmaf", comparisonScore: 96, evidenceScope: "sampled-aggregate", sampleCount: 3, sampleDurationSeconds: 10,
      validationPresent: true, validationPassed: true, sourceCodec: "hevc", outputCodec: "av1", pipelineVersion: null, policyVersion: null, outputGenerationKey: `g-${index}`,
      terminalOutcome: index % 2 === 0 ? "completed" : "retained", ...patch,
    });
    let outcomes = Array.from({ length: 12 }, (_, index) => outcome(index));
    const incremental = createQualityReportStore(path, { getProcessingOutcomes: () => outcomes });
    await incremental.warm();
    const query = { limit: 250 };
    const before = incremental.list(query).items.find(item => item.name === "title-3")!.decision.code;
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_001);
    try {
      outcomes = outcomes.map((item, index) => index === 3 ? outcome(3, { status: "failed", terminalOutcome: "failed", preservationReason: null, updatedAt: "2026-10-19T00:00:00Z" }) : item);
      const changed = await settled(() => incremental.list(query));
      const full = createQualityReportStore(path, { getProcessingOutcomes: () => outcomes });
      await full.warm();
      expect(changed).toEqual(full.list(query));
      expect(changed.items.find(item => item.name === "title-3")?.decision.code).not.toBe(before);
    } finally { now.mockRestore(); }
  });

  it("never overwrites a newer synchronous admission snapshot with an older worker result", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-outcomes-race-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "quality.json");
    writeFileSync(path, JSON.stringify([reportItem("one")]));
    const active: QualityProcessingOutcome = {
      sourcePath: "/movies/one.mkv", status: "processing", externalRunId: "newer-run", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null, terminalOutcome: "active",
    };
    let release!: (items: QualityProcessingOutcome[]) => void;
    const store = createQualityReportStore(path, {
      getProcessingOutcomes: () => [active],
      getProcessingOutcomesAsync: () => new Promise(resolve => { release = resolve; }),
    });
    await store.warm();
    const pending = store.prepareProcessingOutcomes();
    expect(store.findById(store.readSnapshot()!.items[0]!.id)?.decision.code).toBe("processing");
    release([]);
    await pending;
    expect(store.getDecisionSummary()).toMatchObject({ processing: 1, "ready-for-av1": 0 });
  });

  it("exposes decision counts without filtering while tracking report and outcome generations", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-summary-generation-"));
    const reportPath = join(directory, "quality.json");
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(reportPath, JSON.stringify([reportItem("one")]));
    let outcomes: Array<{
      sourcePath: string; status: "processing" | "failed"; externalRunId: string; updatedAt: string; error: string | null;
      comparisonCount: number; comparisonFailures: number; comparisonMetric: null; comparisonScore: null;
      evidenceScope: null; sampleCount: null; sampleDurationSeconds: null; validationPresent: boolean; validationPassed: null;
      sourceCodec: null; outputCodec: null; pipelineVersion: null; policyVersion: null; outputGenerationKey: null;
      terminalOutcome: "active" | "failed";
    }> = [{
      sourcePath: "/movies/one.mkv", status: "processing", externalRunId: "run-one", updatedAt: "2026-10-18T00:00:00Z", error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
      evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, validationPresent: false, validationPassed: null,
      sourceCodec: null, outputCodec: null, pipelineVersion: null, policyVersion: null, outputGenerationKey: null,
      terminalOutcome: "active",
    }];
    const getProcessingOutcomes = vi.fn(() => outcomes);
    const store = createQualityReportStore(reportPath, { getProcessingOutcomes });
    await store.warm();

    expect(store.getDecisionSummary()).toEqual(store.list({ limit: 1, collectionLimit: 1 }).summary.decisions);
    expect(store.getDecisionSummary()).toMatchObject({ processing: 1, "ready-for-av1": 0 });

    vi.useFakeTimers();
    vi.advanceTimersByTime(5_001);
    outcomes = [{ ...outcomes[0]!, status: "failed", terminalOutcome: "failed", error: "Comparison failed" }];
    expect(store.getDecisionSummary()).toEqual(store.list({ limit: 1, collectionLimit: 1 }).summary.decisions);
    expect(store.getDecisionSummary()).toMatchObject({ processing: 0, "manual-review": 1 });

    writeFileSync(reportPath, JSON.stringify([reportItem("two")]));
    expect(await store.warm()).toBe(true);
    expect(store.getDecisionSummary()).toEqual(store.list({ limit: 1, collectionLimit: 1 }).summary.decisions);
    expect(store.getDecisionSummary()).toMatchObject({ processing: 0, "manual-review": 0, "ready-for-av1": 1 });
    expect(getProcessingOutcomes).toHaveBeenCalledTimes(2);
  });

  it("sorts complete title groups before pagination with stable ties and aggregate values", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-collection-sort-"));
    const reportPath = join(directory, "quality.json");
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(reportPath, JSON.stringify([
      ...Array.from({ length: 5 }, (_, index) => ({ ...reportItem(`Large-${index}`), path: `/tv/Large/Season 1/${index}.mkv`, redownload_priority: 40, quality_score: 80, size_bytes: 100 })),
      { ...reportItem("Urgent"), path: "/movies/Urgent/movie.mkv", redownload_priority: 90, quality_score: 20, size_bytes: 200 },
      { ...reportItem("Alpha"), path: "/movies/Alpha/movie.mkv", redownload_priority: 90, quality_score: 30, size_bytes: 150 },
      { ...reportItem("Mixed-low"), path: "/tv/Mixed/Season 1/one.mkv", redownload_priority: 10, quality_score: 10, size_bytes: 50 },
      { ...reportItem("Mixed-high"), path: "/tv/Mixed/Season 1/two.mkv", redownload_priority: 10, quality_score: 90, size_bytes: 50 },
    ]));
    const store = createQualityReportStore(reportPath);
    await store.warm();
    const titles = (sort: "priority" | "name" | "size" | "quality", direction: "asc" | "desc", collectionLimit = 60) => store.list({ sort, direction, collectionLimit, limit: 1 }).collections.map((item) => item.title);
    expect(titles("priority", "desc", 1)).toEqual(["Alpha"]);
    expect(titles("priority", "desc", 2)).toEqual(["Alpha", "Urgent"]);
    expect(titles("priority", "asc")).toEqual(["Mixed", "Large", "Alpha", "Urgent"]);
    expect(titles("size", "desc")).toEqual(["Large", "Urgent", "Alpha", "Mixed"]);
    expect(titles("quality", "asc")).toEqual(["Urgent", "Alpha", "Mixed", "Large"]);
    expect(titles("quality", "desc")).toEqual(["Large", "Mixed", "Alpha", "Urgent"]);
    expect(titles("name", "asc")).toEqual(["Alpha", "Large", "Mixed", "Urgent"]);
    expect(titles("name", "desc")).toEqual(["Urgent", "Mixed", "Large", "Alpha"]);
    expect(store.list({ collectionLimit: 1 }).collectionPage).toMatchObject({ total: 4, returned: 1, hasMore: true });
  });

  it("ranks proven playback incompatibility ahead of heuristic source risk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-playback-urgency-"));
    const reportPath = join(directory, "quality.json");
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(reportPath, JSON.stringify([
      { ...reportItem("Risk"), path: "/movies/Risk/movie.mkv", redownload_priority: 99 },
      { ...reportItem("Incompatible"), path: "/movies/Incompatible/movie.mkv", redownload_priority: 0, bit_depth: 10, playback_metadata_version: 1, dolby_vision: true, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, dovi_profile: 5, dovi_bl_signal_compatibility_id: 0 },
    ]));
    const store = createQualityReportStore(reportPath);
    await store.warm();
    expect(store.list({ sort: "priority", direction: "desc", collectionLimit: 1 }).collections[0]?.title).toBe("Incompatible");
  });

  it("reports unchanged snapshots as no new work", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-report-refresh-"));
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([reportItem("one")]));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));

    const store = createQualityReportStore(reportPath);

    expect(await store.warm()).toBe(true);
    expect(await store.warm()).toBe(false);

    writeFileSync(reportPath, JSON.stringify([reportItem("one"), reportItem("two")]));
    expect(await store.warm()).toBe(true);
    expect(await store.warm()).toBe(false);
  });

  it("calculates the same snapshot identity without monopolizing the event loop", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-report-identity-"));
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify(Array.from({ length: 2_000 }, (_, index) => reportItem(`movie-${index}`))));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const store = createQualityReportStore(reportPath);
    await store.warm();
    const snapshot = store.readSnapshot();
    expect(snapshot).not.toBeNull();

    const yielded = vi.fn();
    const identity = await qualitySnapshotIdentityAsync(
      snapshot!.items,
      snapshot!.generatedAt,
      snapshot!.auditVersion,
      { chunkSize: 100, onYield: yielded },
    );

    expect(identity).toBe(qualitySnapshotIdentity(snapshot!.items, snapshot!.generatedAt, snapshot!.auditVersion));
    expect(yielded).toHaveBeenCalled();
  });
});
