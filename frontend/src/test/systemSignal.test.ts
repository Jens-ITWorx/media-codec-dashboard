import { describe, expect, it } from "vitest";

import { getOverviewStatusSentence } from "../lib/overviewPresentation";
import { getOverviewTodo } from "../lib/overviewTodo";
import { getLiveFreshness, getSystemSignal } from "../lib/systemSignal";
import type { DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "../lib/types";

// Fixtures from overviewTodo.test.ts and lifecycleProjection.test.ts.
const states = {
  "assessment-pending": 0, "source-review": 0, "ready-to-encode": 0, processing: 0, "av1-existing": 0,
  "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0,
} as QualityControlWorkspace["summary"]["states"];
const data: QualityControlWorkspace = {
  generatedAt: "2026-11-19T10:00:00.000Z",
  summary: { total: 0, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0, states },
  review: [], ready: [], processing: [],
};
const freshPause = () => ({ paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null });
const gpuNode = (paused = false, active: unknown[] = []) => ({ id: "node", name: "GPU node", paused, workers: 1, activeWorkers: active.length, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active });
const healthy = {
  configured: true, reachable: true, queue: [] as unknown[], error: null, globalPause: freshPause(), nodes: [gpuNode()],
  qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
  automation: {
    enabled: true, status: "idle", intervalMs: 15_000, batchSize: 3, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0,
    lastRunAt: null, lastSubmitted: 0, lastBatchId: null, lastError: null, maintenanceActive: true,
    storage: { availableBytes: 1_000_000_000, totalBytes: null, reservedForBatchBytes: 0, safe: true },
  },
};
const liveWith = (overrides: Record<string, unknown> = {}) => ({ tdarr: { ...healthy, ...overrides } }) as unknown as LiveOperations;
const shellWith = (overrides: Record<string, unknown> = {}) => ({ warnings: [], recentImports: [], operations: { webhooks: { recent: [], pending: 0, failed: 0 } }, ...overrides }) as unknown as DashboardShellSnapshot;
const transcode = { id: "w1", type: "transcodegpu", file: "/mnt/media/Films/A.mkv", progress: 40, fps: 30, eta: "5m", stage: "AV1 encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null };

const stage = (signal: ReturnType<typeof getSystemSignal>, id: string) => signal.stages.find((item) => item.id === id);

describe("system signal", () => {
  it("marks unknown live counts as null, never 0", () => {
    const signal = getSystemSignal(data, liveWith({ reachable: false, error: "Tdarr niet bereikbaar" }), shellWith(), 0);
    expect(stage(signal, "queue")?.count).toBeNull();
    expect(stage(signal, "processing")?.count).toBeNull();
    expect(stage(signal, "verification")?.count).toBe(0);
    expect(signal.status).toBe("unreachable");
  });

  it("keeps the verification count unknown when the quality data is missing", () => {
    const signal = getSystemSignal(null, liveWith({ reachable: false }), shellWith(), 0);
    expect(stage(signal, "queue")?.count).toBeNull();
    expect(stage(signal, "processing")?.count).toBeNull();
    expect(stage(signal, "verification")?.count).toBeNull();
  });

  it("turns a paused worker into one event and attention", () => {
    const live = liveWith({ nodes: [gpuNode(true)] });
    const shell = shellWith();
    const signal = getSystemSignal(data, live, shell, 0);
    const todo = getOverviewTodo(data, live, shell, 0);
    const firstDanger = todo.find((item) => item.severity === "danger");
    expect(firstDanger).toBeDefined();
    expect(signal.status).toBe("attention");
    expect(signal.event).toEqual({ key: firstDanger!.key, title: firstDanger!.title, detail: firstDanger!.detail, route: "processing" });
    expect(signal.todo).toEqual(todo);
  });

  it("only marks processing as current when a transcode is confirmed", () => {
    expect(stage(getSystemSignal(data, liveWith({ nodes: [gpuNode(false, [transcode])] }), shellWith(), 0), "processing")).toMatchObject({ count: 1, current: true });
    expect(stage(getSystemSignal(data, liveWith(), shellWith(), 0), "processing")).toMatchObject({ count: 0, current: false });
    expect(stage(getSystemSignal(data, liveWith({ reachable: false }), shellWith(), 0), "processing")).toMatchObject({ count: null, current: false });
  });

  it("yields unconfirmed without data", () => {
    const signal = getSystemSignal(null, null);
    expect(signal.status).toBe("unconfirmed");
    expect(signal.stages.length).toBeGreaterThan(0);
    expect(signal.stages.every((item) => item.count === null && !item.current)).toBe(true);
    expect(signal.event).toBeNull();
    expect(signal.todo).toEqual([]);
  });

  it("leaves out existing AV1, keeps the projection order and routes each stage", () => {
    const signal = getSystemSignal(data, liveWith(), shellWith(), 0);
    expect(signal.stages.map((item) => [item.id, item.route])).toEqual([
      ["analyse", "quality"], ["decide", "quality"], ["ready", "processing"], ["queue", "processing"],
      ["processing", "processing"], ["verification", "processing"], ["verified", "statistics"], ["preserved", "statistics"],
    ]);
    expect(stage(signal, "verified")?.tone).toBe("yield");
    expect(stage(signal, "decide")?.tone).toBe("default");
    expect(signal.status).toBe("active");
    expect(signal.event).toBeNull();
  });

  it("agrees with the Overzicht lead on attention for danger lines that are not system alerts", () => {
    const arrayLive = liveWith({ arrayState: { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] } });
    const failedLive = liveWith({ problems: [{ jobId: "a", file: "/media/a.mkv", title: "a", libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode: "encoder", summary: "Fout", technicalDetail: null, action: "Controleer", reportAvailable: true }] });
    expect(getSystemSignal(data, failedLive, shellWith(), 0).event).toBeNull();
    expect(getSystemSignal(data, arrayLive, shellWith(), 0).event?.key).toBe("array-state");
    for (const live of [arrayLive, failedLive]) {
      const shell = shellWith();
      const signal = getSystemSignal(data, live, shell, 0);
      expect(signal.todo.some((item) => item.severity === "danger")).toBe(true);
      expect(signal.status).toBe("attention");
      expect(getOverviewStatusSentence(data, live, shell, signal.todo.length, signal.status).lead).toBe("Aandacht nodig.");
    }
  });
  it("marks the signal unconfirmed when the Tdarr read fails after a success", () => {
    // The last snapshot said one transcode runs; the read after it failed. Nothing of it is confirmed now.
    const live = liveWith({ nodes: [gpuNode(false, [transcode])] });
    expect(getSystemSignal(data, live, shellWith(), 0).status).toBe("active");
    const signal = getSystemSignal(data, live, shellWith(), 0, { tdarr: true });
    expect(signal.status).toBe("unconfirmed");
    expect(stage(signal, "queue")?.count).toBeNull();
    expect(stage(signal, "processing")).toMatchObject({ count: null, current: false });
    // Counts that come from the quality read stay.
    expect(stage(signal, "verification")?.count).toBe(0);
  });

  it("shows stale quality counts as unknown", () => {
    const counted = { ...data, summary: { ...data.summary, states: { ...states, "assessment-pending": 3, "source-review": 2, "ready-to-encode": 4, "qc-pending": 1, verified: 5, preserved: 1 } } };
    const signal = getSystemSignal(counted, liveWith(), shellWith(), 0, { quality: true });
    for (const id of ["analyse", "decide", "ready", "verification", "verified", "preserved"]) expect(stage(signal, id)?.count).toBeNull();
    // The live counts come from Tdarr and are still fresh.
    expect(stage(signal, "queue")?.count).toBe(0);
    expect(stage(signal, "processing")?.count).toBe(0);
    // Te doen names the decisions without the old number.
    expect(signal.todo.find((item) => item.key === "quality-decisions")?.count).toBeNull();
  });

  it("queue count is unknown while a task has unknown status", () => {
    const queueItem = (id: number, status: "queued" | "unknown") => ({
      id, batchId: "batch", mediaId: id, externalRunId: `run-${id}`, title: `Film ${id}`, sourcePath: `/source/${id}.mkv`, tdarrPath: `/tdarr/${id}.mkv`,
      tdarrLibraryId: "films", tdarrLibraryName: "Films", status, tdarrStatus: null, submittedAt: "2026-09-13T09:00:00Z", lastCheckedAt: null, error: null,
    });
    const signal = getSystemSignal(data, liveWith({ queue: [queueItem(1, "queued"), queueItem(2, "unknown")] }), shellWith(), 0);
    expect(stage(signal, "queue")?.count).toBeNull();
  });

  it("Beslissen and Bronbeslissingen show the same number", () => {
    // needsAttention (9) and the review list (2) are not the decide stage: source review, exceptions and failed QC (14).
    const counted = {
      ...data,
      review: [{}, {}] as unknown as QualityControlWorkspace["review"],
      summary: { ...data.summary, needsAttention: 9, states: { ...states, "source-review": 10, exception: 3, "qc-failed": 1 } },
    };
    const signal = getSystemSignal(counted, liveWith(), shellWith(), 0);
    expect(stage(signal, "decide")?.count).toBe(14);
    expect(signal.todo.find((item) => item.key === "quality-decisions")?.count).toBe(14);
  });

  it("source problem count is unknown after a failed read", () => {
    const signal = getSystemSignal(data, liveWith(), shellWith(), 3, { sourceProblems: true });
    expect(signal.todo.find((item) => item.key === "source-problems")).toMatchObject({ count: null, title: "Bronproblemen niet bevestigd" });
  });
  it("calls the live read verouderd when any source of the signal is stale, with the time of its last success", () => {
    const activity = { stale: false, lastSuccessfulAt: 3_000 };
    expect(getLiveFreshness(activity, [{ stale: false, lastSuccessfulAt: 2_000 }])).toEqual({ stale: false, lastSuccessfulAt: 3_000 });
    expect(getLiveFreshness(activity, [{ stale: true, lastSuccessfulAt: 1_000 }, { stale: true, lastSuccessfulAt: 2_000 }])).toEqual({ stale: true, lastSuccessfulAt: 1_000 });
    expect(getLiveFreshness({ stale: true, lastSuccessfulAt: 500 }, [{ stale: false, lastSuccessfulAt: 2_000 }])).toEqual({ stale: true, lastSuccessfulAt: 500 });
  });
});
