import type { DashboardItem, TdarrQueueItem, TdarrWorkspace } from "../src/lib/types";
import type { ProcessingActiveWorker, ProcessingQueueGroups } from "../src/lib/processingProjection";

export type FixtureName = "healthy" | "stale" | "blocked" | "empty" | "longtitle" | "no-art" | "permissionerror";

const baseTitle = "The Quiet Signal";
const longTitle = "The Quiet Signal and the Long Road Through the Winter Archive — A Very Long Feature Title";

function queueItem(id: number, title: string, artwork = true, status: TdarrQueueItem["status"] = "processing"): TdarrQueueItem {
  return {
    artwork: artwork ? { mediaId: id, path: `/media/${id}.mkv`, posterUrl: "/fixture-artwork.svg" } : null,
    id,
    batchId: `fixture-batch-${id}`,
    mediaId: id,
    externalRunId: `fixture-run-${id}`,
    title,
    sourcePath: `/media/${id}.mkv`,
    tdarrPath: `/mnt/media/${id}.mkv`,
    tdarrLibraryId: "fixture-library",
    tdarrLibraryName: "Fixturebibliotheek",
    sourceSizeBytes: 4_000_000_000,
    sourceCodec: "h264",
    status,
    tdarrStatus: status,
    submittedAt: "2026-10-18T08:00:00.000Z",
    lastCheckedAt: "2026-10-18T08:01:00.000Z",
    error: null,
  };
}

const worker: ProcessingActiveWorker = {
  id: "fixture-worker",
  type: "gpu",
  file: "/mnt/media/1.mkv",
  progress: 45,
  fps: 90,
  eta: null,
  stage: "Transcode",
  startedAt: "2026-10-18T08:00:00.000Z",
  sourceSizeBytes: 4_000_000_000,
  outputSizeBytes: null,
  nodeName: "Fixture GPU",
};

export const groupsByFixture: Record<FixtureName, ProcessingQueueGroups> = {
  healthy: { handoff: [], waiting: [], processing: [queueItem(1, baseTitle)], terminal: [], unknown: [] },
  stale: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [queueItem(2, "Verouderde statusfixture", true, "unknown")] },
  blocked: { handoff: [], waiting: [queueItem(3, "Gesimuleerde wachtrijtaak", true, "queued")], processing: [], terminal: [], unknown: [] },
  empty: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [] },
  longtitle: { handoff: [], waiting: [], processing: [queueItem(4, longTitle)], terminal: [], unknown: [] },
  "no-art": { handoff: [], waiting: [], processing: [queueItem(5, "Artwork unavailable", false)], terminal: [], unknown: [] },
  permissionerror: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [] },
};

export const workersByFixture: Record<FixtureName, ProcessingActiveWorker[]> = {
  healthy: [worker], stale: [], blocked: [], empty: [], longtitle: [], "no-art": [], permissionerror: [],
};

export const statusUnknownByFixture: Record<FixtureName, boolean> = {
  healthy: false, stale: true, blocked: false, empty: false, longtitle: false, "no-art": false, permissionerror: true,
};

export const tdarrFixture: Record<FixtureName, TdarrWorkspace> = {
  healthy: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 1, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 1, lastBatchId: null, lastError: null },
    error: null,
  },
  stale: {
    configured: true, reachable: false, checkedAt: "2026-10-17T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "attention", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-17T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: "Fixture: verouderde momentopname" },
    error: "Fixture: laatste succesvolle contact is verouderd; actuele status onbekend.",
  },
  blocked: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 1, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  empty: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  longtitle: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 1, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  "no-art": {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  permissionerror: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
};

export const mediaFixture: DashboardItem = {
  id: 1,
  source: "radarr",
  mediaType: "movie",
  title: baseTitle,
  codecRaw: "H.264",
  codecNormalized: "h264",
  status: "non-av1",
  resolution: "1080p",
  sizeBytes: 4_000_000_000,
  path: "/media/The Quiet Signal.mkv",
  qualityProfile: "Web 1080p",
  posterUrl: "/fixture-artwork.svg",
};
