import { describe, expect, it } from "vitest";

import {
  getProblemCount,
  getProcessingProjection,
  getProcessingQueueRows,
  getProcessingQueueStatus,
  groupTdarrQueue,
} from "../lib/processingProjection";
import { tdarrNodeLabel, tdarrNodeName, tdarrReportedNodeName } from "../lib/tdarrStatus";
import type { QualityControlItem, QualityControlWorkspace, TdarrQueueItem, TdarrWorkspace } from "../lib/types";

describe("Tdarr node names", () => {
  it("never shows Tdarr's default placeholder as if it were a name", () => {
    expect(tdarrNodeName({ id: "n1", name: "RTX 4080 Super" })).toBe("RTX 4080 Super");
    expect(tdarrNodeLabel({ id: "n1", name: " RTX 4080 Super " })).toBe("RTX 4080 Super");
    for (const name of ["Node Name", "node name", " NODE NAME ", "", "   "]) {
      expect(tdarrNodeName({ id: "n1", name })).toBe("n1");
      expect(tdarrNodeLabel({ id: "n1", name })).toBe("Tdarr-node n1");
    }
    // A name reported without its node id: the placeholder is no name, and no id is invented for it.
    expect(tdarrReportedNodeName("GPU-A")).toBe("GPU-A");
    expect(tdarrReportedNodeName("Node Name")).toBeNull();
    expect(tdarrReportedNodeName(null)).toBeNull();
  });

  it("gives every active worker the label of its node", () => {
    const worker = { id: "worker", type: "transcodegpu", file: "/tdarr/a.mkv", progress: null, fps: 50, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null };
    const node = { paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [worker] };
    const projection = getProcessingProjection({ reachable: true, queue: [], nodes: [{ ...node, id: "server-gpu", name: "Node Name" }, { ...node, id: "n2", name: "RTX" }] } as unknown as TdarrWorkspace, null);
    expect(projection.workers.map((item) => item.nodeName)).toEqual(["Tdarr-node server-gpu", "RTX"]);
  });

  it("drops the placeholder from a reported problem instead of showing it", () => {
    const problem = { jobId: "job-1", file: "/tdarr/failed.mkv", title: "Failed job", libraryId: null, nodeName: "Node Name", status: "error", startedAt: "2026-09-13T10:00:00.000Z", completedAt: null, durationSeconds: null, reasonCode: "encoder", summary: "Encoder failed", technicalDetail: null, action: "Inspect", reportAvailable: false };
    const projection = getProcessingProjection({ reachable: true, queue: [], nodes: [], problems: [problem, { ...problem, jobId: "job-2", file: "/tdarr/other.mkv", nodeName: "GPU-A", reasonCode: "arr-notify" }] } as unknown as TdarrWorkspace, null);
    const names = projection.issues.flatMap((issue) => issue.members.map((member) => member.nodeName));
    expect(names).toContain("GPU-A");
    expect(names).not.toContain("Node Name");
  });
});

function queueItem(overrides: Partial<TdarrQueueItem> = {}): TdarrQueueItem {
  return {
    id: 1,
    batchId: "batch-1",
    mediaId: 1,
    externalRunId: "run-1",
    title: "Queue 1",
    sourcePath: "/source/one.mkv",
    tdarrPath: "/tdarr/one.mkv",
    tdarrLibraryId: "movies",
    tdarrLibraryName: "Movies",
    status: "processing",
    tdarrStatus: "Processing",
    submittedAt: "2026-09-13T10:00:00.000Z",
    lastCheckedAt: "2026-09-13T10:00:01.000Z",
    error: null,
    ...overrides,
  };
}

function qualityItem(overrides: Partial<QualityControlItem> = {}): QualityControlItem {
  return {
    mediaId: 1,
    reportItemId: "report-1",
    title: "Quality 1",
    path: "/source/one.mkv",
    codec: "h264",
    resolution: "1920x1080",
    hdrType: "SDR",
    sourceTier: "WEB-DL",
    sourceConfidence: "high",
    actionPriority: 1,
    recommendation: null,
    reasons: null,
    workflowState: "processing",
    latestRun: {
      externalRunId: "run-1",
      state: "processing",
      encoder: null,
      cq: null,
      preset: null,
      sourceSizeBytes: null,
      outputSizeBytes: null,
      savingPercent: null,
      startedAt: null,
      completedAt: null,
      updatedAt: null,
      error: null,
      comparisonCount: 0,
      comparisonFailures: 0,
      comparisonMetric: null,
      comparisonScore: null,
      evidenceScope: null,
      sampleCount: null,
      sampleDurationSeconds: null,
      streamValidationPassed: null,
      policyVersion: null,
    },
    ...overrides,
  };
}

function workspace(overrides: Partial<TdarrWorkspace> = {}): TdarrWorkspace {
  return {
    configured: true,
    reachable: true,
    error: null,
    queue: [],
    nodes: [],
    ...overrides,
  };
}

function qualityWorkspace(processing: QualityControlItem[]): QualityControlWorkspace {
  return {
    generatedAt: "2026-09-13T10:00:00.000Z",
    summary: {
      total: processing.length,
      needsAttention: 0,
      unlinkedEvidence: 0,
      assessedPercent: 100,
      verifiedPercent: 0,
      states: {
        "assessment-pending": 0,
        "source-review": 0,
        "ready-to-encode": 0,
        processing: 0,
        "av1-existing": 0,
        "qc-pending": 0,
        verified: 0,
        preserved: 0,
        "qc-failed": 0,
        exception: 0,
      },
    },
    review: [],
    ready: [],
    processing,
  };
}

describe("processing projection", () => {
  it("uses only generation-validated queue artwork with the exact media identity and source path", () => {
    const artwork = { mediaId: 1, path: "/source/one.mkv", posterUrl: "https://image.tmdb.org/t/p/w342/source.jpg" };
    const project = (value: TdarrQueueItem) => getProcessingQueueRows([value], [qualityItem()], [])[0]!.posterUrl;
    expect(project(queueItem({ artwork }))).toBe(artwork.posterUrl);
    expect(project(queueItem({ artwork: { ...artwork, path: "\\source\\one.mkv" } }))).toBe(artwork.posterUrl);
    expect(project(queueItem())).toBeNull();
    expect(project(queueItem({ artwork: null }))).toBeNull(); // Missing/ambiguous backend identity.
    expect(project(queueItem({ artwork: { ...artwork, mediaId: 2 } }))).toBeNull();
    expect(project(queueItem({ artwork: { ...artwork, path: "/replacement/one.mkv" } }))).toBeNull();
    expect(project(queueItem({ artwork: { ...artwork, path: "/source/One.mkv" } }))).toBeNull();
    expect(project(queueItem({ artwork: { ...artwork, posterUrl: " " } }))).toBeNull();
  });
  it("keeps deliberately retained queue outcomes out of failure follow-up", () => {
    const retained = queueItem({ status: "failed", terminalOutcome: "retained" });
    const projection = getProcessingProjection(workspace({ queue: [retained] }), qualityWorkspace([]));
    expect(getProcessingQueueStatus(retained).label).toBe("Behouden");
    expect(projection.groups.terminal).toHaveLength(1);
    expect(projection.issues).toEqual([]);
  });

  it("shows a failure resolved by a later handoff as history, not as follow-up", () => {
    const later = queueItem({ id: 1, status: "failed", terminalOutcome: "failed", laterOutcome: { queueItemId: 9, outcome: "completed", at: "2026-10-19T10:00:00Z" } });
    const laterRetained = queueItem({ id: 2, status: "failed", terminalOutcome: "failed", sourcePath: "/source/two.mkv", tdarrPath: "/tdarr/two.mkv", laterOutcome: { queueItemId: 10, outcome: "retained", at: null } });
    const open = queueItem({ id: 3, status: "failed", terminalOutcome: "failed", sourcePath: "/source/three.mkv", tdarrPath: "/tdarr/three.mkv", title: "Still open" });
    expect(getProcessingQueueStatus(later)).toMatchObject({ label: "Later geslaagd", tone: "complete", detail: expect.stringContaining("#9") });
    expect(getProcessingQueueStatus(laterRetained).label).toBe("Later behouden");
    expect(getProcessingQueueStatus(open).label).toBe("Actie nodig");
    const projection = getProcessingProjection(workspace({ queue: [later, laterRetained, open] }), qualityWorkspace([]));
    expect(projection.groups.terminal).toHaveLength(3);
    expect(projection.issues.flatMap((issue) => issue.members.map((member) => member.id))).toEqual(["3"]);
  });

  it("groups failed handoffs by the cause read from the Tdarr job report", () => {
    const cause = { reasonCode: "encoder", summary: "De encoder of mediaverwerking is technisch mislukt.", detail: "ffmpeg failed", action: "Controleer de GPU-worker.", jobId: "j1" };
    const first = queueItem({ id: 1, status: "failed", terminalOutcome: "failed", sourcePath: "/source/one.mkv", tdarrPath: "/tdarr/one.mkv", failureCause: cause });
    const second = queueItem({ id: 2, status: "failed", terminalOutcome: "failed", sourcePath: "/source/two.mkv", tdarrPath: "/tdarr/two.mkv", failureCause: { ...cause, jobId: "j2" } });
    const unknown = queueItem({ id: 3, status: "failed", terminalOutcome: "failed", sourcePath: "/source/three.mkv", tdarrPath: "/tdarr/three.mkv" });
    expect(getProcessingQueueStatus(first)).toMatchObject({ label: "Actie nodig", detail: cause.summary });
    const issues = getProcessingProjection(workspace({ queue: [first, second, unknown] }), qualityWorkspace([])).issues;
    const encoder = issues.find((issue) => issue.members.some((member) => member.id === "1"));
    expect(encoder).toMatchObject({ action: cause.action });
    expect(encoder?.members.map((member) => member.id).sort()).toEqual(["1", "2"]);
    expect(issues.find((issue) => issue.members.some((member) => member.id === "3"))?.members).toHaveLength(1);
  });

  it("uses one vocabulary for queue states and never treats Tdarr completion as verification", () => {
    const labels = (["submitted", "scanning", "queued", "processing", "completed", "unknown"] as const)
      .map((status) => getProcessingQueueStatus(queueItem({ status, terminalOutcome: status === "completed" ? "completed" : null })).label);
    expect(labels).toEqual(["In wachtrij", "In wachtrij", "In wachtrij", "Bezig", "Verifiëren", "Onbekend"]);
    expect(getProcessingQueueStatus(queueItem({ status: "submitted" })).detail).toMatch(/door Tdarr bevestigd/);
    // Older rows only record a deliberate retention in the Tdarr status text.
    expect(getProcessingQueueStatus(queueItem({ status: "failed", terminalOutcome: null, tdarrStatus: "Bewust behouden: adaptieve analyse vond geen veilige winst" })).label).toBe("Behouden");
    expect(getProcessingQueueStatus(queueItem({ status: "completed", terminalOutcome: "retained" })).label).toBe("Behouden");
    const primary = (["submitted", "queued", "processing", "completed", "failed", "unknown"] as const).map((status) => getProcessingQueueStatus(queueItem({ status })).label);
    expect(primary.some((label) => /^(submitted|queued|processing|completed|failed|unknown|ready-to-encode)$/i.test(label))).toBe(false);
  });

  it("explains HEVC selection using savings without asserting collection quotas or a queue rank", () => {
    const [row] = getProcessingQueueRows([queueItem({ sourceCodec: "hevc" })], [], []);
    expect(row?.priority?.detail).toContain("verwachte ruimtebesparing");
    expect(row?.priority?.detail).toContain("geen film/seriequotum");
    expect(row?.priority?.detail).not.toContain("collectiebalans");
  });
  it("correlates worker, queue and quality by durable identity even when their arrays have a different order", () => {
    const first = queueItem({ id: 1, externalRunId: "run-a", mediaId: 11, title: "Queue A", sourcePath: "/source/a.mkv", tdarrPath: "/tdarr/a.mkv" });
    const second = queueItem({ id: 2, externalRunId: "run-b", mediaId: 12, title: "Queue B", sourcePath: "/source/b.mkv", tdarrPath: "/tdarr/b.mkv" });
    const tdarr = workspace({
      queue: [first, second],
      nodes: [{
        id: "node-1", name: "GPU", paused: false, workers: 2, activeWorkers: 2, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0,
        active: [
          { id: "worker-b", type: "gpu", file: "/tdarr/b.mkv", progress: 20, fps: 42, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null },
          { id: "worker-a", type: "gpu", file: "/tdarr/a.mkv", progress: 10, fps: 40, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null },
        ],
      }],
    });
    const data = qualityWorkspace([
      qualityItem({ mediaId: 11, title: "Quality A", path: "/source/a.mkv", latestRun: { ...qualityItem().latestRun!, externalRunId: "run-a" } }),
      qualityItem({ mediaId: 12, title: "Quality B", path: "/source/b.mkv", latestRun: { ...qualityItem().latestRun!, externalRunId: "run-b" } }),
    ]);

    const projection = getProcessingProjection(tdarr, data);

    expect(projection.activeWorkerCount).toBe(2);
    expect(projection.hero).toMatchObject({ kind: "correlated", worker: { id: "worker-b" }, queueItem: { id: 2 }, qualityItem: { title: "Quality B" } });
  });

  it("keeps missing or mismatched links partial instead of borrowing another job's evidence", () => {
    const queue = queueItem({ externalRunId: "run-a", mediaId: 11, sourcePath: "/source/a.mkv", tdarrPath: "/tdarr/a.mkv" });
    const workerOnly = getProcessingProjection(workspace({
      queue: [queue],
      nodes: [{ id: "node", name: "GPU", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [{ id: "worker", type: "gpu", file: "/tdarr/other.mkv", progress: null, fps: 50, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }],
    }), qualityWorkspace([qualityItem({ title: "Quality A" })]));
    expect(workerOnly.hero).toMatchObject({ kind: "worker-only", worker: { id: "worker" } });

    const queueOnly = getProcessingProjection(workspace({ queue: [queue] }), qualityWorkspace([qualityItem({ title: "Quality A", path: "/source/a.mkv" })]));
    expect(queueOnly.hero).toMatchObject({ kind: "queue-only", queueItem: { id: 1 }, qualityItem: null });

    const noQuality = getProcessingProjection(workspace({
      queue: [queue],
      nodes: [{ id: "node", name: "GPU", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [{ id: "worker", type: "gpu", file: "/tdarr/a.mkv", progress: null, fps: 50, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }],
    }), qualityWorkspace([qualityItem({ mediaId: 99, path: "/source/other.mkv", latestRun: { ...qualityItem().latestRun!, externalRunId: "other-run" } })]));
    expect(noQuality.hero).toMatchObject({ kind: "correlated", queueItem: { id: 1 }, qualityItem: null });
  });

  it("uses the only matching worker even when an unrelated worker appears first", () => {
    const first = queueItem({ id: 1, externalRunId: "run-a", sourcePath: "/source/a.mkv", tdarrPath: "/tdarr/a.mkv", title: "First queue" });
    const second = queueItem({ id: 2, externalRunId: "run-b", sourcePath: "/source/b.mkv", tdarrPath: "/tdarr/b.mkv", title: "Second queue" });
    const projection = getProcessingProjection(workspace({
      queue: [first, second],
      nodes: [{ id: "node", name: "GPU", paused: false, workers: 2, activeWorkers: 2, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0, active: [
        { id: "unrelated", type: "gpu", file: "/tdarr/other.mkv", progress: null, fps: 50, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null },
        { id: "matching", type: "gpu", file: "/tdarr/a.mkv", progress: null, fps: 50, eta: null, stage: "Encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null },
      ] }],
    }), qualityWorkspace([qualityItem({ title: "Quality A", path: "/source/a.mkv", latestRun: { ...qualityItem().latestRun!, externalRunId: "run-a" } })]));

    expect(projection.hero).toMatchObject({ kind: "correlated", worker: { id: "matching" }, queueItem: { id: 1 }, qualityItem: { title: "Quality A" } });
  });

  it("keeps lifecycle groups exclusive and derives active work from activeWorkers", () => {
    const queue = ["submitted", "scanning", "queued", "processing", "completed", "failed", "unknown"].map((status, index) => queueItem({ id: index + 1, status: status as TdarrQueueItem["status"] }));
    const groups = groupTdarrQueue(queue);
    expect(groups.handoff).toHaveLength(2);
    expect(groups.waiting).toHaveLength(1);
    expect(groups.processing).toHaveLength(1);
    expect(groups.terminal).toHaveLength(2);
    expect(groups.unknown).toHaveLength(1);
    expect(new Set(Object.values(groups).flat().map((item) => item.id)).size).toBe(queue.length);

    expect(getProcessingProjection(workspace({
      queue,
      nodes: [{ id: "node", name: "GPU", paused: false, workers: 4, activeWorkers: 2, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0, active: [] }],
    }), null).activeWorkerCount).toBe(2);
  });

  it("projects queued work as In wachtrij with durable wait time, never as ready", () => {
    const queued = queueItem({
      status: "queued",
      sourceCodec: "h264",
      sourceSizeBytes: 8_000_000_000,
      submittedAt: "2026-09-13T10:00:00.000Z",
    });
    const row = getProcessingQueueRows(
      [queued],
      [qualityItem({ mediaId: 1, path: "/source/one.mkv", resolution: "1920x1080", hdrType: "HDR10" })],
      [],
      Date.parse("2026-09-13T11:17:00.000Z"),
    )[0]!;

    expect(getProcessingQueueStatus(queued).label).toBe("In wachtrij");
    expect(row.status.label).not.toBe("Geverifieerd");
    expect(row.waitLabel).toBe("1 u 17 min");
    expect(row.priority).toMatchObject({ label: "H.264/AVC-prioriteit" });
    expect(row.qualityItem).toMatchObject({ resolution: "1920x1080", hdrType: "HDR10" });
  });

  it("keeps a completed Tdarr observation in verification until quality control proves it verified", () => {
    expect(getProcessingQueueStatus(queueItem({ status: "completed" })).label).toBe("Verifiëren");
  });

  it("does not borrow media metadata from a same-titled queue item without durable identity", () => {
    const queued = queueItem({
      title: "The Same Title",
      mediaId: 1,
      externalRunId: "run-1",
      sourcePath: "/source/one.mkv",
    });
    const unrelatedSameTitle = qualityItem({
      title: "The Same Title",
      mediaId: 2,
      path: "/source/two.mkv",
      latestRun: { ...qualityItem().latestRun!, externalRunId: "run-2" },
    });

    const [row] = getProcessingQueueRows([queued], [unrelatedSameTitle], [], Date.now());

    expect(row!.qualityItem).toBeNull();
  });

  it("does not attach quality evidence from a replacement generation by media id alone", () => {
    const queuedGeneration = queueItem({
      mediaId: 1,
      externalRunId: "old-run",
      sourcePath: "/source/movie.mkv",
      sourceSizeBytes: 1_000,
    });
    const replacement = qualityItem({
      mediaId: 1,
      path: "/source/movie.mkv",
      latestRun: { ...qualityItem().latestRun!, externalRunId: "new-run", sourceSizeBytes: 2_000 },
    });

    const [row] = getProcessingQueueRows([queuedGeneration], [replacement], []);

    expect(row!.qualityItem).toBeNull();
  });

  it("replaces queue and QC aggregates with one stable issue per underlying path", () => {
    const failed = queueItem({ id: 1, status: "failed", sourcePath: "/source/failed.mkv", tdarrPath: "/tdarr/failed.mkv" });
    const unreportedFailed = queueItem({ id: 2, status: "failed", sourcePath: "/source/unreported.mkv", tdarrPath: "/tdarr/unreported.mkv", title: "Unreported failure" });
    const projection = getProcessingProjection(workspace({
      queue: [failed, unreportedFailed],
      alerts: [{ id: "queue-failed", severity: "critical", title: "Queue failures", message: "2 failures", action: "Inspect" }, { id: "qc-failed", severity: "critical", title: "QC failures", message: "1 failure", action: "Inspect" }],
      problems: [{ jobId: "job-1", file: "/tdarr/failed.mkv", title: "Failed job", libraryId: null, nodeName: null, status: "error", startedAt: "2026-09-13T10:00:00.000Z", completedAt: null, durationSeconds: null, reasonCode: "encoder", summary: "Encoder failed", technicalDetail: null, action: "Inspect", reportAvailable: false }],
    }), qualityWorkspace([qualityItem({ workflowState: "qc-failed", path: "/source/failed.mkv" })]));

    expect(projection.issues.map((issue) => issue.id)).toEqual(["group:problem:tdarr:encoder:0", "group:queue:queue:unknown:1"]);
    const retainedHistory = getProcessingProjection(workspace({
      problems: [{ jobId: "quality-stop", file: "/tdarr/retained.mkv", title: "Retained", libraryId: null, nodeName: null,
        status: "error", startedAt: "2026-09-13T10:00:00.000Z", completedAt: null, durationSeconds: null,
        reasonCode: "quality-threshold", summary: "Quality target missed", technicalDetail: null, action: "Inspect quality", reportAvailable: true }],
    }), qualityWorkspace([]));
    expect(retainedHistory.issues.find(issue => issue.members.some(member => member.id === "quality-stop"))?.severity).toBe("info");
  });

  it("groups repeated jobs by reason and action while retaining exact member identity", () => {
    const problem = (jobId: string, file: string, reasonCode: "encoder" | "quality-gate") => ({
      jobId, file, title: file.split("/").at(-1)!, libraryId: "movies", nodeName: "GPU-A", status: "error" as const,
      startedAt: "2026-09-13T10:00:00.000Z", completedAt: null, durationSeconds: null, reasonCode,
      summary: reasonCode === "encoder" ? `De encoder of mediaverwerking is technisch mislukt (${jobId}).` : "Kwaliteitsbeveiliging stopte de flow.",
      technicalDetail: `Technische details voor ${jobId}`, action: reasonCode === "encoder" ? "Controleer de GPU-worker." : "Controleer kwaliteitsbewijs.", reportAvailable: false,
    });
    const projection = getProcessingProjection(workspace({ problems: [
      problem("job-a", "/tdarr/a.mkv", "encoder"), problem("job-b", "/tdarr/b.mkv", "encoder"), problem("job-c", "/tdarr/c.mkv", "quality-gate"),
    ] }), qualityWorkspace([]));

    expect(projection.issues).toHaveLength(2);
    expect(projection.issues[0]).toMatchObject({ category: "Encoder of mediaverwerking", causeCode: "tdarr:encoder", members: [
      { id: "job-a", filePath: "/tdarr/a.mkv", nodeName: "GPU-A", detail: "De encoder of mediaverwerking is technisch mislukt (job-a). Technische details voor job-a" },
      { id: "job-b", filePath: "/tdarr/b.mkv", nodeName: "GPU-A", detail: "De encoder of mediaverwerking is technisch mislukt (job-b). Technische details voor job-b" },
    ] });
    expect(projection.issues[1]?.category).toBe("Kwaliteitsbeveiliging");
  });
});

describe("problem count on the Problemen tab (Afwerking slice 1)", () => {
  const issue = (causeCode: string, severity: "critical" | "warning" | "info" = "critical") => ({
    action: "x", category: "x", causeCode, detail: null, members: [], id: causeCode, severity, source: "queue" as const, title: causeCode,
  });
  it("adds the files that need a new source to the actionable groups, without counting their own group twice", () => {
    const issues = [issue("alert:storage"), issue("queue:source-irregular"), issue("tdarr:source-damaged"), issue("tdarr:quality-threshold", "info")];
    expect(getProblemCount(issues, 8, false)).toBe(9);
    // While the list loads, or when it is empty, the groups count as they are.
    expect(getProblemCount(issues, undefined, false)).toBe(3);
    expect(getProblemCount(issues, 0, false)).toBe(3);
  });
  it("is unknown, never zero, when Tdarr is unknown or the source problems could not be read", () => {
    expect(getProblemCount([], 2, true)).toBeNull();
    expect(getProblemCount([issue("alert:storage")], null, false)).toBeNull();
  });
});

describe("a failure whose next attempt already waits or runs", () => {
  const cause = { reasonCode: "gpu-memory" as const, summary: "De grafische kaart zat vol.", detail: null, action: "Bied het bestand opnieuw aan.", jobId: "j1" };
  const failed = queueItem({ id: 1, status: "failed", terminalOutcome: "failed", failureCause: cause });

  it("asks for nothing, says that a new attempt follows, and does not count as a problem", () => {
    for (const status of ["submitted", "queued", "processing"] as const) {
      const projection = getProcessingProjection({ reachable: true, nodes: [], queue: [failed, queueItem({ id: 2, status })] } as unknown as TdarrWorkspace, null);
      expect(projection.issues, status).toHaveLength(1);
      expect(projection.issues[0], status).toMatchObject({ severity: "info", detail: "De grafische kaart zat vol.", action: "Een nieuwe poging voor dit bestand wacht of loopt al. Je hoeft niets te doen." });
      expect(getProblemCount(projection.issues, 0, false), status).toBe(0);
    }
  });

  it("holds for a problem that Tdarr reports itself", () => {
    const problem = { jobId: "job-1", file: "/tdarr/one.mkv", title: "One", libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode: "gpu-memory", summary: "Kaart vol", technicalDetail: null, action: "Bied opnieuw aan", reportAvailable: true };
    const projection = getProcessingProjection({ reachable: true, nodes: [], problems: [problem], queue: [queueItem({ id: 2, status: "queued" })] } as unknown as TdarrWorkspace, null);
    expect(projection.issues[0]!.severity).toBe("info");
  });

  it("stays a problem for every other file, also in the same group", () => {
    const other = queueItem({ id: 3, status: "failed", terminalOutcome: "failed", sourcePath: "/source/two.mkv", tdarrPath: "/tdarr/two.mkv", failureCause: { ...cause, jobId: "j2" } });
    const projection = getProcessingProjection({ reachable: true, nodes: [], queue: [failed, other, queueItem({ id: 2, status: "queued" })] } as unknown as TdarrWorkspace, null);
    expect(projection.issues.map((issue) => [issue.severity, issue.members.map((member) => member.id)])).toEqual([["critical", ["3"]], ["info", ["1"]]]);
  });
});
