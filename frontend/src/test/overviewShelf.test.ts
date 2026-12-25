import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OVERVIEW_LEDGER_QUERY, useOverviewShelf } from "../hooks/useOverviewShelf";
import type { CandidatePreview } from "../hooks/useCandidates";
import { fetchLedger } from "../lib/api";
import { apiFetch } from "../lib/auth";
import { getOverviewShelf } from "../lib/overviewShelf";
import type { LedgerItem, LiveOperations, QualityControlWorkspace } from "../lib/types";

vi.mock("../lib/api", async (load) => ({ ...await load<typeof import("../lib/api")>(), fetchLedger: vi.fn() }));
vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const states: QualityControlWorkspace["summary"]["states"] = {
  "assessment-pending": 0, "source-review": 0, "ready-to-encode": 0, processing: 0, "av1-existing": 0,
  "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0,
};
const data: QualityControlWorkspace = {
  generatedAt: "2026-12-14T10:00:00.000Z",
  summary: { total: 0, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0, states },
  review: [], ready: [], processing: [],
};

function ledgerItem(mediaId: number, overrides: Partial<LedgerItem> = {}): LedgerItem {
  return {
    mediaId, title: `Klaar ${mediaId}`, secondaryTitle: null, path: `/media/klaar-${mediaId}.mkv`, currentCodec: "av1", sizeBytes: 20e9,
    posterUrl: `/poster-klaar-${mediaId}.jpg`, origin: "pipeline", outcome: "converted", sourceCodec: "h264", outputCodec: "av1",
    sourceSizeBytes: 40e9, outputSizeBytes: 20e9, savingPercent: 50, completedAt: `2026-12-${String(mediaId).padStart(2, "0")}T10:00:00Z`, reason: "Omgezet",
    ...overrides,
  } as LedgerItem;
}

function queueItem(mediaId: number, overrides: Record<string, unknown> = {}) {
  return {
    id: mediaId, mediaId, externalRunId: `run-${mediaId}`, title: `Wachtend ${mediaId}`, batchId: "batch", tdarrLibraryId: "lib", tdarrLibraryName: "Films",
    artwork: { mediaId, path: `/source/${mediaId}.mkv`, posterUrl: `/poster-${mediaId}.jpg` }, tdarrPath: `/media/${mediaId}.mkv`, sourcePath: `/source/${mediaId}.mkv`,
    sourceSizeBytes: 30e9, sourceCodec: "h264", status: "queued", tdarrStatus: null, submittedAt: "2026-12-14T09:00:00Z", lastCheckedAt: null, error: null,
    ...overrides,
  };
}

const worker = (stage: string, overrides: Record<string, unknown> = {}) => ({
  id: "worker", file: "/media/1.mkv", type: "transcodegpu", stage, progress: 42, fps: null, eta: "0:12:00", startedAt: null,
  sourceSizeBytes: 40e9, outputSizeBytes: 8.4e9, ...overrides,
});

function liveWith(active: unknown[], queue: unknown[]): LiveOperations {
  return { tdarr: {
    configured: true, reachable: true, error: null, queue,
    nodes: [{ id: "node", name: "GPU node", paused: false, workers: 1, activeWorkers: active.length, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active }],
  } } as unknown as LiveOperations;
}

// The running task is media 1; media 3 is in the queue twice; the candidates repeat 1 and 3.
const queue = [queueItem(1, { title: "Lopende film", status: "processing" }), ...[2, 3, 4, 5, 6, 7, 8].map((id) => queueItem(id)), queueItem(3, { id: 33 })];
const candidates: CandidatePreview = {
  checkedAt: "2026-12-14T10:00:00Z", totalEligible: 40, excludedUncertain: 0,
  items: [1, 3, 9, 10].map((mediaId, index) => ({ mediaId, title: `Kandidaat ${mediaId}`, codec: "h264", sourceTier: "BluRay", sizeBytes: 25e9, rank: index + 1, reason: "Grootste winst" })),
};
const ledger = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((id) => ledgerItem(id + 100, id === 9 ? { outcome: "retained" } : {}));
const running = liveWith([worker("Execute")], queue);
const duringProbe = liveWith([worker("Quality probe sample encode")], queue);
const base = { ledger, data, live: running, candidates, tdarrStale: false };

describe("getOverviewShelf", () => {
  it("puts at most eight converted files on the left, oldest first, the newest next to the running task", () => {
    const { finished } = getOverviewShelf(base);
    expect(finished.map((item) => item.title)).toEqual(["Klaar 103", "Klaar 104", "Klaar 105", "Klaar 106", "Klaar 107", "Klaar 108", "Klaar 110", "Klaar 111"]);
    // Its real sizes: the source, and the output as what is left. A proven result is never an estimate.
    expect(finished[7]).toMatchObject({ bytes: 40e9, outputBytes: 20e9, posterUrl: expect.stringContaining("/api/artwork?") });
    expect(finished[7]!.estimated).toBeFalsy();
  });

  it("puts the queue first, then the candidates, at most eight, each file once and never the running task", () => {
    const { next, nextKnown } = getOverviewShelf(base);
    expect(next.map((item) => item.title)).toEqual(["Wachtend 2", "Wachtend 3", "Wachtend 4", "Wachtend 5", "Wachtend 6", "Wachtend 7", "Wachtend 8", "Kandidaat 9"]);
    expect(nextKnown).toBe(true);
    expect(next[0]).toMatchObject({ bytes: 30e9, posterUrl: expect.stringContaining("/api/artwork?") });
    // A candidate has its size, no poster and never an estimate of its new size.
    expect(next[7]).toMatchObject({ bytes: 25e9, posterUrl: null });
    expect(next[7]!.estimated).toBeFalsy();
    expect(next[7]!.share ?? null).toBeNull();
  });

  it("caps the candidates at five", () => {
    const many = { ...candidates, items: Array.from({ length: 7 }, (_, index) => ({ ...candidates.items[0]!, mediaId: 50 + index, title: `Kandidaat ${50 + index}` })) };
    const { next } = getOverviewShelf({ ...base, live: liveWith([], []), candidates: many });
    expect(next).toHaveLength(5);
  });

  it("describes the running task with its phase, progress and the estimate of the final encode", () => {
    const shelf = getOverviewShelf(base);
    expect(shelf.running).toMatchObject({ title: "Lopende film", posterUrl: "/poster-1.jpg", bytes: 40e9, progress: 42, share: 0.5, phase: "Definitieve encode" });
  });

  it("shows no estimate outside the final encode", () => {
    expect(getOverviewShelf({ ...base, live: duringProbe }).running!.share).toBeNull();
    expect(getOverviewShelf({ ...base, live: duringProbe }).running!.phase).toBe("Proefencodes en kwaliteitsvergelijking");
  });

  it("shows no running spine and no confirmed order once Tdarr is stale, but keeps the last known shelf", () => {
    const stale = getOverviewShelf({ ...base, tdarrStale: true });
    expect(stale.running).toBeNull();
    expect(stale.nextKnown).toBe(false);
    expect(stale.finished).toHaveLength(8);
    expect(stale.next[0]!.title).toBe("Wachtend 2");
  });

  it("does not confirm the order while Tdarr is unreachable or a queue item is unknown", () => {
    const unreachable = { tdarr: { configured: true, reachable: false, error: "Time-out", queue: [] } } as unknown as LiveOperations;
    const shelf = getOverviewShelf({ ...base, live: unreachable });
    expect(shelf.running).toBeNull();
    expect(shelf.nextKnown).toBe(false);
    expect(shelf.next.map((item) => item.title)).toEqual(["Kandidaat 1", "Kandidaat 3", "Kandidaat 9", "Kandidaat 10"]);
    expect(getOverviewShelf({ ...base, live: liveWith([], [queueItem(2, { status: "unknown" })]) }).nextKnown).toBe(false);
  });

  it("does not confirm the order while handed-over tasks wait for Tdarr, and counts them", () => {
    const handedOver = liveWith([], [queueItem(20, { status: "submitted" }), queueItem(21, { status: "scanning" }), queueItem(2)]);
    const shelf = getOverviewShelf({ ...base, live: handedOver });
    expect(shelf.handoff).toBe(2);
    expect(shelf.nextKnown).toBe(false);
    expect(shelf.next[0]!.title).toBe("Wachtend 2");
    expect(getOverviewShelf({ ...base, live: liveWith([], [queueItem(2)]) })).toMatchObject({ handoff: 0, nextKnown: true });
  });

  it("does not call the next side complete while the candidates are unknown (not answered, failed or stale)", () => {
    const shortQueue = liveWith([], [queueItem(2)]);
    expect(getOverviewShelf({ ...base, live: shortQueue, candidates: null, candidatesUnknown: true }).nextKnown).toBe(false);
    expect(getOverviewShelf({ ...base, live: shortQueue, candidatesUnknown: true }).nextKnown).toBe(false);
    expect(getOverviewShelf({ ...base, live: liveWith([], []), candidates: null, candidatesUnknown: true }).nextKnown).toBe(false);
    // Known candidates, also none at all, keep the order confirmed.
    expect(getOverviewShelf({ ...base, live: shortQueue, candidates: { ...candidates, items: [] }, candidatesUnknown: false }).nextKnown).toBe(true);
    // A queue that fills the eight places on its own does not depend on the candidates.
    const fullQueue = liveWith([], [2, 3, 4, 5, 6, 7, 8, 9].map((id) => queueItem(id)));
    expect(getOverviewShelf({ ...base, live: fullQueue, candidates: null, candidatesUnknown: true }).nextKnown).toBe(true);
  });

  it("gives every finished conversion its own key, also two conversions of the same file", () => {
    const twice = [
      ledgerItem(42, { completedAt: "2026-12-14T10:00:00Z" }),
      ledgerItem(42, { completedAt: "2026-12-10T10:00:00Z" }),
      // Even the same file with the same (or no) completion time stays apart.
      ledgerItem(42, { completedAt: null }),
      ledgerItem(42, { completedAt: null }),
    ];
    const keys = getOverviewShelf({ ...base, ledger: twice }).finished.map((item) => item.key);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    // Stable over the next poll with the same answer.
    expect(getOverviewShelf({ ...base, ledger: twice }).finished.map((item) => item.key)).toEqual(keys);
  });

  it("keeps an empty shelf empty without inventing anything", () => {
    expect(getOverviewShelf({ ledger: null, data: null, live: null, candidates: null, tdarrStale: false })).toEqual({ finished: [], running: null, next: [], nextKnown: false, handoff: 0 });
  });
});

describe("useOverviewShelf", () => {
  it("reads the 48 most recent conversions (the dense cabinet) only while Overzicht is open", async () => {
    vi.mocked(fetchLedger).mockResolvedValue({ items: [ledgerItem(1)], page: { limit: 48, offset: 0, returned: 1, total: 1, hasMore: false } });
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(candidates)));
    const { rerender, result } = renderHook(({ enabled }) => useOverviewShelf(enabled), { initialProps: { enabled: false } });
    expect(fetchLedger).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.ledger).toHaveLength(1));
    expect(OVERVIEW_LEDGER_QUERY).toEqual({ outcome: "converted", sort: "completed", direction: "desc", limit: 48, offset: 0 });
    expect(fetchLedger).toHaveBeenCalledWith(OVERVIEW_LEDGER_QUERY, expect.any(AbortSignal));
    await waitFor(() => expect(result.current.candidates?.items).toHaveLength(4));
  });

  it("says the candidates are unknown until they answer, and after a failed read", async () => {
    vi.mocked(fetchLedger).mockResolvedValue({ items: [], page: { limit: 48, offset: 0, returned: 0, total: 0, hasMore: false } });
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(candidates)));
    const answered = renderHook(() => useOverviewShelf(true));
    expect(answered.result.current.candidatesUnknown).toBe(true);
    await waitFor(() => expect(answered.result.current.candidates?.items).toHaveLength(4));
    expect(answered.result.current.candidatesUnknown).toBe(false);
    answered.unmount();

    vi.mocked(apiFetch).mockImplementation(async () => new Response("{}", { status: 502 }));
    const failed = renderHook(() => useOverviewShelf(true));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(failed.result.current.candidates).toBeNull();
    expect(failed.result.current.candidatesUnknown).toBe(true);
  });

  it("keeps the last answer and says so when a read fails", async () => {
    vi.mocked(fetchLedger).mockResolvedValueOnce({ items: [ledgerItem(1)], page: { limit: 48, offset: 0, returned: 1, total: 1, hasMore: false } }).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(candidates)));
    const { result } = renderHook(() => useOverviewShelf(true));
    await waitFor(() => expect(result.current.ledger).toHaveLength(1));
    result.current.retryLedger();
    await waitFor(() => expect(result.current.ledgerFailed).toBe(true));
    expect(result.current.ledger).toHaveLength(1);
  });
});
