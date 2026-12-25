import { describe, expect, it } from "vitest";

import { getCurrentDecisionCount, getLibraryLifecycleProjection, getLifecycleProjection } from "../lib/lifecycleProjection";
import type { LiveOperations, QualityControlWorkspace } from "../lib/types";

const data: QualityControlWorkspace = {
  generatedAt: "2026-09-13T10:00:00.000Z",
  summary: {
    total: 4, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 50, verifiedPercent: 0,
    states: { "assessment-pending": 2, "source-review": 0, "ready-to-encode": 0, processing: 3, "av1-existing": 1, "qc-pending": 1, verified: 1, preserved: 1, "qc-failed": 0, exception: 0 },
  },
  review: [],
  ready: [],
  processing: [],
};

function live(overrides: Partial<LiveOperations> = {}): LiveOperations {
  return {
    generatedAt: "2026-09-13T10:00:00.000Z",
    audit: { available: true, status: "idle", phase: "idle", phaseLabel: "Idle", completed: 0, total: 0, percent: 0, currentFile: null, startedAt: null, updatedAt: null, elapsedSeconds: null, etaSeconds: null, throughputPerHour: null, freshnessSeconds: null },
    tdarr: { configured: true, reachable: true, queue: [], nodes: [{ id: "node", name: "GPU", paused: false, workers: 3, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] }], error: null },
    ...overrides,
  };
}

describe("lifecycle projection", () => {
  it("does not call pending analysis complete merely because the auditor is idle", () => {
    const analyse = getLifecycleProjection(data, live()).find((stage) => stage.id === "analyse");
    expect(analyse).toMatchObject({ count: 2, state: "waiting" });
  });

  it("marks an empty decision stage complete rather than attention", () => {
    const decide = getLifecycleProjection(data, live()).find((stage) => stage.id === "decide");
    expect(decide).toMatchObject({ count: 0, state: "complete" });
  });

  it("keeps Tdarr unknown separate from an idle worker count and keeps terminal outcomes exclusive", () => {
    const stages = getLifecycleProjection(data, live({ tdarr: null }));
    expect(stages.find((stage) => stage.id === "processing")).toMatchObject({ count: null, state: "unknown" });
    expect(stages.find((stage) => stage.id === "verified")).toMatchObject({ count: 1, state: "complete" });
    expect(stages.find((stage) => stage.id === "preserved")).toMatchObject({ count: 1, state: "complete" });
    expect(stages.find((stage) => stage.id === "existing")).toMatchObject({ count: 1, state: "idle" });
    expect(stages.find((stage) => stage.id === "verification")).toMatchObject({ count: 1, state: "waiting" });
  });
  it("keeps missing quality counts unknown while independently reporting live workers", () => {
    const stages = getLifecycleProjection(null, live());
    for (const id of ["analyse", "decide", "ready", "verification", "verified", "preserved", "existing"]) {
      expect(stages.find(stage => stage.id === id)).toMatchObject({ count: null, state: "unknown" });
    }
    expect(stages.find(stage => stage.id === "processing")).toMatchObject({ count: 0, state: "idle" });
  });
  it("uses exclusive snapshot states for the physical library distribution", () => {
    const snapshot = { ...data, summary: { ...data.summary, total: 9 } };
    const distribution = getLibraryLifecycleProjection(snapshot);
    expect(distribution.reduce((sum, stage) => sum + (stage.count ?? 0), 0)).toBe(9);
    expect(distribution.find(stage => stage.id === "processing")?.count).toBe(3);
    expect(distribution.find(stage => stage.id === "existing")?.count).toBe(1);
    expect(getLibraryLifecycleProjection(null).every(stage => stage.count === null)).toBe(true);
  });
  it("does not count a GPU healthcheck as media processing", () => {
    const current = live();
    const node = current.tdarr!.nodes![0];
    const stages = getLifecycleProjection(data, live({ tdarr: {
      ...current.tdarr!,
      nodes: [{ ...node, activeWorkers: 1, active: [{
        id: "check", type: "healthcheckgpu", file: null, progress: null, fps: null,
        eta: null, stage: null, startedAt: null, sourceSizeBytes: null, outputSizeBytes: null,
      }] }],
    } }));

    expect(stages.find((stage) => stage.id === "processing")).toMatchObject({ count: 0, state: "idle" });
  });

  it("keeps the confirmed waiting count while exposing handoff activity", () => {
    const current = live();
    const queueItem = (id: number, status: "queued" | "submitted") => ({
      id, batchId: "batch", mediaId: id, externalRunId: `run-${id}`, title: `Film ${id}`,
      sourcePath: `/source/${id}.mkv`, tdarrPath: `/tdarr/${id}.mkv`, tdarrLibraryId: "films",
      tdarrLibraryName: "Films", status, tdarrStatus: null, submittedAt: "2026-09-13T09:00:00Z",
      lastCheckedAt: null, error: null,
    });
    const stages = getLifecycleProjection(data, live({ tdarr: {
      ...current.tdarr!, queue: [queueItem(1, "queued"), queueItem(2, "submitted")],
    } }));

    expect(stages.find((stage) => stage.id === "queue")).toMatchObject({ count: 1, state: "active" });
  });

  it("surfaces unknown queue rows without counting them as confirmed waiting", () => {
    const current = live();
    const queueItem = (id: number, status: "queued" | "unknown") => ({
      id, batchId: "batch", mediaId: id, externalRunId: `run-${id}`, title: `Film ${id}`,
      sourcePath: `/source/${id}.mkv`, tdarrPath: `/tdarr/${id}.mkv`, tdarrLibraryId: "films",
      tdarrLibraryName: "Films", status, tdarrStatus: null, submittedAt: "2026-09-13T09:00:00Z",
      lastCheckedAt: null, error: null,
    });
    const stages = getLifecycleProjection(data, live({ tdarr: {
      ...current.tdarr!, queue: [queueItem(1, "queued"), queueItem(2, "unknown")],
    } }));

    // One row of unknown status makes the whole queue count unknown: not 1, and certainly not 0.
    expect(stages.find((stage) => stage.id === "queue")).toMatchObject({ count: null, state: "unknown" });
  });
});

describe("current decision count", () => {
  it("is the count only while the quality read is current, like Overzicht and Kwaliteit", () => {
    const quality = { summary: { states: { "source-review": 5, exception: 1, "qc-failed": 2 } } } as never;
    expect(getCurrentDecisionCount(quality, false)).toBe(8);
    expect(getCurrentDecisionCount(quality, true)).toBeNull();
    expect(getCurrentDecisionCount(null, false)).toBeNull();
  });
});
