import { describe, expect, it, vi } from "vitest";

import { createGpuTelemetryCache, createTdarrClient, TdarrQueueHandoffError } from "../integrations/tdarrClient";

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

function readyFlow() {
  return { _id: "av1", flowPlugins: [
    { id: "reportMediaFidelityQuality", fpEnabled: true, inputsDB: { code: "media-fidelity-reporter-2026.11 media-fidelity-final-output-2026.16 media-fidelity-quality-preservation-2026.26" } },
    { id: "reportMediaFidelityCompletion", fpEnabled: true, inputsDB: { code: "media-fidelity-completion-2026.13" } },
    { id: "reportMediaFidelityPreservation", fpEnabled: true, inputsDB: { code: "media-fidelity-reporter-2026.11" } },
    { id: "reportMediaFidelityFailure", fpEnabled: true, inputsDB: { code: "media-fidelity-reporter-2026.11" } },
    { id: "adaptiveVmafCq97", fpEnabled: true, inputsDB: { code: "media-fidelity-quality-search-2026.22 media-fidelity-adaptive-evidence-2026.09 media-fidelity-hdr10-fallback-2026.10 media-fidelity-sdr-yuv-gbr-normalization-2026.12 media-fidelity-comparison-calibration-2026.14 media-fidelity-analysis-budget-2026.15 media-fidelity-balanced-quality-2026.16 media-fidelity-quality-retry-2026.23 media-fidelity-final-quality-margin-2026.24 media-fidelity-meaningful-content-light-2026.12" } },
    { id: "validateAv1HdrMetadata", fpEnabled: true, inputsDB: { code: "media-fidelity-meaningful-content-light-2026.12" } },
    { id: "markMediaFidelitySizePreservation", fpEnabled: true, inputsDB: { code: "media-fidelity-output-size-preservation-2026.12" } },
  ], flowEdges: [
    { source: "finalCheck", target: "reportMediaFidelityQuality" },
    { source: "reportMediaFidelityQuality", sourceHandle: "1", target: "xG56Of7cp" },
    { source: "xG56Of7cp", sourceHandle: "1", target: "reportMediaFidelityCompletion" },
    { source: "reportMediaFidelityCompletion", sourceHandle: "4", target: "reportMediaFidelityFailure" },
    { source: "reportMediaFidelityQuality", sourceHandle: "4", target: "reportMediaFidelityFailure" },
    { source: "reportMediaFidelityQuality", sourceHandle: "2", target: "nlAVmhQV3" },
    { source: "adaptiveVmafCq97", sourceHandle: "2", target: "reportMediaFidelityPreservation" },
    { source: "reportMediaFidelityPreservation", sourceHandle: "1", target: "nlAVmhQV3" },
    { source: "reportMediaFidelityPreservation", sourceHandle: "4", target: "reportMediaFidelityFailure" },
    { source: "abUXrdfpu", sourceHandle: "2", target: "markMediaFidelitySizePreservation" },
    { source: "abUXrdfpu", sourceHandle: "3", target: "markMediaFidelitySizePreservation" },
    { source: "markMediaFidelitySizePreservation", sourceHandle: "1", target: "reportMediaFidelityPreservation" },
    { source: "reportMediaFidelityFailure", sourceHandle: "1", target: "zf2We8yim" },
    { source: "reportMediaFidelityFailure", sourceHandle: "4", target: "zf2We8yim" },
  ] };
}

function withFlowEdge(flow: ReturnType<typeof readyFlow>, predicate: (edge: ReturnType<typeof readyFlow>["flowEdges"][number]) => boolean, target: string) {
  return { ...flow, flowEdges: flow.flowEdges.map((edge) => predicate(edge) ? { ...edge, target } : edge) };
}

describe("Tdarr client", () => {
  it.each([
    [false, false, null], [true, true, "manual"], ["manual", true, "manual"], ["cache", true, "cache"],
  ])("reads the independent global pause %s", async (value, paused, reason) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ _id: "globalsettings", pauseAllNodes: value }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.getGlobalPause!()).resolves.toEqual({ paused, reason });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      data: { collection: "SettingsGlobalJSONDB", mode: "getById", docID: "globalsettings" },
    });
  });

  it.each([{}, { _id: "globalsettings", pauseAllNodes: "unknown" }])("refuses to invent an unpaused state from invalid global settings", async (settings) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(settings));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.getGlobalPause!()).rejects.toThrow();
  });

  it("reads the complete current error/cancelled table in bounded pages, with reversible path identities", async () => {
    const files = Array.from({ length: 396 }, (_, i) => ({ file: `/mnt/media/Films/${i}.mkv`, TranscodeDecisionMaker: i % 2 ? "Transcode error" : "Transcode cancelled" }));
    files[0]!.file = "/outside/0.mkv";
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const { data } = JSON.parse(String(init?.body));
      expect(data.opts).toEqual({ table: "table3" });
      expect(data.pageSize).toBeLessThanOrEqual(50);
      return jsonResponse({ array: files.slice(data.start, data.start + data.pageSize), totalCount: files.length });
    });
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });
    const result = await client.getRecoveryFiles!();
    expect(result).toHaveLength(396);
    expect(result[0]).toMatchObject({ sourcePath: null });
    expect(result[395]).toMatchObject({ sourcePath: "/Films/395.mkv", status: "Transcode error" });
    expect(fetchImpl).toHaveBeenCalledTimes(8);
  });

  it("refuses an incomplete or changing recovery snapshot rather than claiming a partial queue is complete", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ array: [], totalCount: 396 }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.getRecoveryFiles!()).rejects.toThrow(/gewijzigd|onvolledig/);
  });

  it("leaves an ambiguous inverse mapping unlinked even when both candidates roundtrip", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ array: [{ file: "/mnt/media/source.mkv", TranscodeDecisionMaker: "Transcode error" }], totalCount: 1 }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Arr-A", to: "/mnt/media" }, { from: "/Arr-B", to: "/mnt/media" }], fetchImpl });
    await expect(client.getRecoveryFiles!()).resolves.toMatchObject([{ sourcePath: null }]);
  });
  it("does not infer a transcode slot from a healthcheck-only node", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ nodeA: {
      nodeName: "Health only", nodePaused: false,
      workers: { one: { workerType: "healthcheckgpu", file: "/mnt/media/Films/Source.mkv" } },
      workerLimits: { healthcheckgpu: 1, transcodegpu: 0, transcodecpu: 0 },
    } }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.setNodePaused?.("nodeA", false)).resolves.toMatchObject({ changed: false, node: { workers: 0, activeWorkers: 1, healthCheckWorkers: 1 } });
  });

  it("pauses a known node through Tdarr and confirms the persisted state", async () => {
    const before = { nodeA: { nodeName: "GPU", nodePaused: false, workers: {}, workerLimits: { transcodegpu: 1 } } };
    const after = { nodeA: { ...before.nodeA, nodePaused: true } };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(before))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse(after));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", apiKey: "secret", pathMappings: [], fetchImpl });

    await expect(client.setNodePaused?.("nodeA", true)).resolves.toMatchObject({ changed: true, node: { id: "nodeA", paused: true } });
    expect(fetchImpl.mock.calls[1]?.[0]).toBe("http://tdarr.local:8265/api/v2/update-node");
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ data: { nodeID: "nodeA", nodeUpdates: { nodePaused: true } } }) });
    expect(new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).get("x-api-key")).toBe("secret");
  });

  it("never writes an unknown node and rejects an unconfirmed node change", async () => {
    const before = { nodeA: { nodePaused: false, workers: {}, workerLimits: {} } };
    const unknownFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(before));
    const unknown = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl: unknownFetch });
    await expect(unknown.setNodePaused?.("missing", true)).resolves.toBeNull();
    expect(unknownFetch).toHaveBeenCalledTimes(1);

    const staleFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(before))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse(before));
    const stale = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl: staleFetch });
    await expect(stale.setNodePaused?.("nodeA", true)).rejects.toThrow(/did not match/);
  });

  it("checks status, libraries and nodes with an optional API key", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ status: "good", version: "2.86.01" }))
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films/", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse({ nodeA: { nodeName: "RTX 4080 Super", nodePaused: false, workers: { one: { workerType: "transcodegpu", file: "/mnt/media/Films/Movie.mkv", percentage: 42.5, fps: 88, ETA: "3m", status: "Encoding", startTime: 1_750_000_000_000, sourcefileSizeInGbytes: 4.2, outputFileSizeInGbytes: 1.1 }, two: {} }, workerLimits: { transcodegpu: 1, transcodecpu: 0, healthcheckgpu: 1 } } }))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265/", apiKey: "secret", pathMappings: [], fetchImpl });

    const status = await client.checkConnection();

    expect(status).toMatchObject({ reachable: true, version: "2.86.01", libraries: [{ id: "movies", folder: "/mnt/media/Films" }], nodes: [{ name: "RTX 4080 Super", workers: 1, activeWorkers: 2, gpuWorkers: 1, healthCheckWorkers: 1 }], qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1 } });
    expect(status.nodes[0]?.active?.[0]).toMatchObject({ type: "transcodegpu", file: "/mnt/media/Films/Movie.mkv", progress: 42.5, fps: 88, eta: "3m", stage: "Encoding", sourceSizeBytes: 4_200_000_000, outputSizeBytes: 1_100_000_000 });
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("x-api-key")).toBe("secret");
  });

  it("does not present contradictory Tdarr progress and ETA as a trustworthy percentage", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ status: "good", version: "2.86.01" }))
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films/", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse({ nodeA: { nodeName: "RTX 4080 Super", workers: { one: {
        workerType: "transcodegpu", file: "/mnt/media/Films/The Godfather.mkv", percentage: 0.03, fps: 53,
        ETA: "4780:28:41", status: "Execute", startTime: Date.now() - 70 * 60 * 1000,
        sourcefileSizeInGbytes: 8.285, outputFileSizeInGbytes: 6.128,
      } }, workerLimits: { transcodegpu: 1 } } }))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    const status = await client.checkConnection();

    expect(status.nodes[0]?.active?.[0]).toMatchObject({ progress: null, fps: 53, eta: null });
  });

  it("maps candidates to the most specific Tdarr library and queues exact files", async () => {
    const path = "/mnt/media/Series/Tdarr AV1 Test/Test.mkv";
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([
        { _id: "tv", name: "TV", folder: "/mnt/media/Series", flowId: "av1" },
        { _id: "test", name: "AV1 Test", folder: "/mnt/media/Series/Tdarr AV1 Test", flowId: "av1" },
      ]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ _id: path, DB: "test", TranscodeDecisionMaker: "Queued", video_codec_name: "h264" }));
    const client = createTdarrClient({
      baseUrl: "http://tdarr.local:8265",
      pathMappings: [{ from: "/Series", to: "/mnt/media/Series" }],
      fetchImpl,
      queueConfirmationDelayMs: 0,
    });

    const targets = await client.preflight([{ id: 7, title: "Test", path: "/Series/Tdarr AV1 Test/Test.mkv" }]);
    await client.queue(targets);

    expect(targets[0]).toMatchObject({ tdarrPath: path, libraryId: "test", libraryName: "AV1 Test", indexed: false });
    expect(JSON.parse(String(fetchImpl.mock.calls[4]?.[1]?.body))).toEqual({
      data: { scanConfig: { dbID: "test", mode: "scanFolderWatcher", arrayOrPath: [path] } },
    });
  });

  it("treats Tdarr's empty successful file lookup as a file that is not indexed yet", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 7, title: "New file", path: "/Films/New file.mkv" }])).resolves.toMatchObject([
      { id: 7, indexed: false, tdarrPath: "/mnt/media/Films/New file.mkv" },
    ]);
  });

  it("reports malformed Tdarr responses with endpoint context", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    await expect(client.checkConnection()).resolves.toMatchObject({
      reachable: false,
      error: "Tdarr status check returned invalid JSON",
    });
  });

  it("rejects an oversized Tdarr response before buffering it", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("{}", {
      status: 200,
      headers: { "content-length": String(6 * 1024 * 1024) },
    }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    await expect(client.checkConnection()).resolves.toMatchObject({
      reachable: false,
      error: "Tdarr response exceeds the size limit",
    });
  });

  it("uses Tdarr's exact requeue operation for an already indexed file", async () => {
    const path = "/mnt/media/Films/Movie.mkv";
    const previous = { _id: path, DB: "movies", TranscodeDecisionMaker: "Transcode success", video_codec_name: "hevc", lastTranscodeDate: 1 };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]))
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ ...previous, TranscodeDecisionMaker: "Queued" }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl, queueConfirmationDelayMs: 0 });

    const targets = await client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }]);
    await client.queue(targets);

    expect(targets[0]).toMatchObject({ indexed: true, tdarrDecision: "Transcode success" });
    expect(fetchImpl.mock.calls[4]?.[0]).toBe("http://tdarr.local:8265/api/v2/bulk-update-files");
    expect(JSON.parse(String(fetchImpl.mock.calls[4]?.[1]?.body))).toEqual({
      data: { fileIds: [path], updatedObj: { TranscodeDecisionMaker: "Queued" } },
    });
  });

  it("uses Tdarr's indexed DB as the authoritative library identity", async () => {
    const path = "/mnt/media/Series/Tdarr AV1 Test/Indexed.mkv";
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([
        { _id: "tv", name: "TV", folder: "/mnt/media/Series", flowId: "av1" },
        { _id: "test", name: "AV1 Test", folder: "/mnt/media/Series/Tdarr AV1 Test", flowId: "av1" },
      ]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]))
      .mockResolvedValueOnce(jsonResponse({ _id: path, DB: "tv", TranscodeDecisionMaker: "Transcode success", video_codec_name: "hevc" }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Series", to: "/mnt/media/Series" }], fetchImpl });

    await expect(client.preflight([{ id: 9, title: "Indexed", path: "/Series/Tdarr AV1 Test/Indexed.mkv" }])).resolves.toMatchObject([
      { id: 9, indexed: true, libraryId: "tv", libraryName: "TV" },
    ]);
  });

  it("rechecks queue ownership immediately before mutation", async () => {
    const path = "/mnt/media/Films/Race.mkv";
    const target = { id: 1, title: "Race", path: "/Films/Race.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode success" };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ _id: path, DB: "movies", TranscodeDecisionMaker: "Queued", video_codec_name: "hevc" }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).rejects.toMatchObject({
      name: "TdarrQueueHandoffError",
      deliveryState: "not-submitted",
      message: expect.stringContaining("became queued or processing"),
    } satisfies Partial<TdarrQueueHandoffError>);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses a Tdarr library ownership change between preflight and queue mutation", async () => {
    const path = "/mnt/media/Films/Library race.mkv";
    const target = { id: 1, title: "Library race", path: "/Films/Library race.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode success" };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({
      _id: path,
      DB: "unexpected-library",
      TranscodeDecisionMaker: "Transcode success",
      video_codec_name: "hevc",
    }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).rejects.toMatchObject({
      name: "TdarrQueueHandoffError",
      deliveryState: "not-submitted",
      message: expect.stringContaining("moved to Tdarr library"),
    } satisfies Partial<TdarrQueueHandoffError>);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not treat a stale pre-existing terminal state as proof of a new queue handoff", async () => {
    const path = "/mnt/media/Films/Stale.mkv";
    const previous = { _id: path, DB: "movies", TranscodeDecisionMaker: "Transcode success", video_codec_name: "hevc", lastTranscodeDate: 100 };
    const target = { id: 1, title: "Stale", path: "/Films/Stale.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode success" };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(jsonResponse(previous));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationAttempts: 2, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).rejects.toMatchObject({
      deliveryState: "indeterminate",
      message: expect.stringContaining("queue acceptance could not be confirmed"),
    });
    expect(fetchImpl.mock.calls.filter((call) => String(call[0]).endsWith("/api/v2/bulk-update-files"))).toHaveLength(1);
  });

  it("requires an unindexed scan to produce downstream file evidence", async () => {
    const path = "/mnt/media/Films/Missing.mkv";
    const target = { id: 1, title: "Missing", path: "/Films/Missing.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: false, tdarrDecision: null };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({}));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationAttempts: 2, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).rejects.toMatchObject({
      deliveryState: "indeterminate",
      message: expect.stringContaining("Waiting for Tdarr to index the file"),
    });
  });

  it("tolerates a transient confirmation lookup failure when Tdarr later shows the queue", async () => {
    const path = "/mnt/media/Films/Transient.mkv";
    const previous = { _id: path, DB: "movies", TranscodeDecisionMaker: "Transcode success", video_codec_name: "hevc", lastTranscodeDate: 10 };
    const target = { id: 1, title: "Transient", path: "/Films/Transient.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode success" };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ ...previous, TranscodeDecisionMaker: "Queued" }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationAttempts: 2, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).resolves.toBeUndefined();
  });

  it("accepts a new terminal failure as evidence that Tdarr received and processed the handoff", async () => {
    const path = "/mnt/media/Films/Fast failure.mkv";
    const previous = { _id: path, DB: "movies", TranscodeDecisionMaker: "Transcode success", video_codec_name: "hevc", lastTranscodeDate: 10 };
    const target = { id: 1, title: "Fast failure", path: "/Films/Fast failure.mkv", tdarrPath: path, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode success" };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(previous))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ ...previous, TranscodeDecisionMaker: "Transcode error", lastTranscodeDate: 11 }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl, queueConfirmationDelayMs: 0 });

    await expect(client.queue([target])).resolves.toBeUndefined();
  });

  it("refuses to claim a file that is already queued outside this dashboard", async () => {
    const path = "/mnt/media/Films/Already queued.mkv";
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]))
      .mockResolvedValueOnce(jsonResponse({ _id: path, DB: "movies", TranscodeDecisionMaker: "Queued", video_codec_name: "h264" }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Already queued", path: "/Films/Already queued.mkv" }]))
      .rejects.toThrow("already queued or processing");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("blocks unmapped files before any queue mutation", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([readyFlow()]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("No Tdarr path mapping");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("blocks preflight when an assigned Flow lacks the fail-safe quality reporter", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([{ _id: "av1", flowPlugins: [], flowEdges: [] }]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("blocks preflight when the Flow wiring is safe but its reporter code is stale", async () => {
    const staleFlow = readyFlow();
    staleFlow.flowPlugins = staleFlow.flowPlugins.map((plugin) => plugin.id === "reportMediaFidelityQuality"
      ? { ...plugin, inputsDB: { code: "media-fidelity-reporter-2026.08" } }
      : plugin);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([staleFlow]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
  });

  it("blocks preflight when the adaptive Flow lacks the current SDR color normalization", async () => {
    const staleFlow = readyFlow();
    staleFlow.flowPlugins = staleFlow.flowPlugins.map((plugin) => plugin.id === "adaptiveVmafCq97"
      ? { ...plugin, inputsDB: { code: "media-fidelity-adaptive-evidence-2026.09 media-fidelity-hdr10-fallback-2026.10" } }
      : plugin);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([staleFlow]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
  });

  it("blocks preflight when the final HDR validator lacks the current content-light policy", async () => {
    const staleFlow = readyFlow();
    staleFlow.flowPlugins = staleFlow.flowPlugins.map((plugin) => plugin.id === "validateAv1HdrMetadata"
      ? { ...plugin, inputsDB: { code: "legacy content-light validation" } }
      : plugin);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([staleFlow]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
  });

  it("blocks preflight when a size rejection can still enter the original-file remux branch", async () => {
    const staleFlow = withFlowEdge(
      readyFlow(),
      (edge) => edge.source === "abUXrdfpu" && edge.sourceHandle === "2",
      "wFa2GjtyQ",
    );
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([staleFlow]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
  });

  it("rejects a Flow that can still replace the original without passing the reporter", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([{ _id: "movies", name: "Movies", folder: "/mnt/media/Films", flowId: "av1" }]))
      .mockResolvedValueOnce(jsonResponse([{ _id: "av1", flowPlugins: [{ id: "reportMediaFidelityQuality" }], flowEdges: [
        { source: "finalCheck", target: "reportMediaFidelityQuality" },
        { source: "reportMediaFidelityQuality", sourceHandle: "1", target: "xG56Of7cp" },
        { source: "legacyBypass", sourceHandle: "1", target: "xG56Of7cp" },
        { source: "reportMediaFidelityQuality", sourceHandle: "4", target: "zf2We8yim" },
      ] }]));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [{ from: "/Films", to: "/mnt/media/Films" }], fetchImpl });

    await expect(client.preflight([{ id: 1, title: "Movie", path: "/Films/Movie.mkv" }])).rejects.toThrow("quality reporting is not ready for Movies");
  });

  it("maps a completed Tdarr record to completed processing state", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({
      _id: "/mnt/media/Films/Movie.mkv",
      TranscodeDecisionMaker: "Transcode success",
      video_codec_name: "av1",
    }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.getFileStatus("/mnt/media/Films/Movie.mkv")).resolves.toEqual({ status: "completed", detail: "Transcode success", codec: "av1" });
  });

  it("does not present a successful non-AV1 Tdarr verdict as completed", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({
      _id: "/mnt/media/Films/Movie.mkv",
      TranscodeDecisionMaker: "Not required",
      video_codec_name: "hevc",
    }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    await expect(client.getFileStatus("/mnt/media/Films/Movie.mkv")).resolves.toEqual({
      status: "failed",
      detail: "Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.",
      codec: "hevc",
      preservationReason: "legacy-unspecified",
    });
  });

  it("keeps a not-required verdict without codec evidence unresolved", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({
      _id: "/mnt/media/Films/Movie.mkv",
      TranscodeDecisionMaker: "Not required",
    }));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    await expect(client.getFileStatus("/mnt/media/Films/Movie.mkv")).resolves.toEqual({
      status: "unknown",
      detail: "Tdarr meldt dat omzetting niet nodig was, maar leverde geen codec om het eindresultaat te bevestigen.",
      codec: null,
    });
  });

  it.each([
    ["Media Fidelity preserve reporting failed; flow stops safely: Error: Media Fidelity webhook timed out\nFlow has failed", "webhook-timeout"],
    ["2026-11-26T17:19:31.906Z [hevc @ 0x1] Skipping invalid undecodable NALU: 1\nRunning FFmpeg failed", "source-damaged"],
    ["2026-11-25T02:39:57.767Z ffmpeg: ../src/cuda/common.c:166: vmaf_cuda_buffer_alloc: Assertion '0' failed.", "quality-analysis"],
    ["Media Fidelity rejected and recorded: quality-threshold-failed; XPSNR 40.8 < 42\nError: Forcing flow to fail!", "quality-threshold"],
    ["TypeError: Cannot read properties of undefined (reading flowPluginStates)\nError: Forcing flow to fail!", "unknown"],
    ["Adaptieve kwaliteitsanalyse mislukt: Error: Adaptieve kwaliteitsanalyse overschreed de limiet van 90 minuten; bronbestand behouden.\nMedia Fidelity failure recorded: quality-sample-failed; diagnostics\nError: Forcing flow to fail!", "quality-analysis"],
    ["Running FFmpeg\n2026-12-24T14:06:40.101Z Mzh8X9Kq:Node[RTX 4080 Super]:Worker[busy-bee]:Error: ENOSPC: no space left on device, rename '/mnt/media/Films/A.mkv' -> '/mnt/media/Films/A.mkv.partial.old'\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped\nError: Forcing flow to fail!", "storage-full"],
    ["[out#0/matroska @ 0x1] Error writing trailer: No space left on device\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "storage-full"],
    ["Media Fidelity failure recorded: ffmpeg-encode-failed; FFmpeg-transcode stopte met een fout\nError: Forcing flow to fail!", "encoder"],
    // The graphics card is full: nothing is wrong with the file, so this is not an ordinary encoder failure.
    ["2026-12-24T22:04:35.815Z [av1_nvenc @ 0x55ed8ddc0ec0] InitializeEncoder failed: out of memory (10): \n2026-12-24T22:04:35.815Z [vf#0:0 @ 0x55ed8ddc3b80] Error sending frames to consumers: Cannot allocate memory\n2026-12-24T22:04:35.815Z Conversion failed!\n2026-12-24T22:04:36.820Z 0WKCVlA:Node[Node Name]:Worker[cool-carp]:Running FFmpeg failed\n2026-12-24T22:04:36.820Z 0WKCVlA:Node[Node Name]:Worker[cool-carp]:Media Fidelity failure recorded: ffmpeg-encode-failed; FFmpeg-transcode stopte met een fout (controleer EBML/bitstream of muxing in het Tdarr job report).\nError: Forcing flow to fail!", "gpu-memory"],
    ["[av1_nvenc @ 0x1] OpenEncodeSessionEx failed: out of memory (10): (no details)\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "gpu-memory"],
    ["[hevc @ 0x1] decoder->cvdl->cuvidCreateDecoder(&decoder->decoder, params) failed -> CUDA_ERROR_OUT_OF_MEMORY: out of memory\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: ffmpeg-encode-failed; stopped", "gpu-memory"],
    // Main memory of the host, or the text inside plugin code, is something else.
    ["[vf#0:0 @ 0x1] Error sending frames to consumers: Cannot allocate memory\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: ffmpeg-encode-failed; stopped", "encoder"],
    ["{\"code\":\"[av1_nvenc @ 0x1] InitializeEncoder failed: out of memory\"}\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: ffmpeg-encode-failed; stopped", "encoder"],
    ["Media Fidelity failure recorded: source-corrupt; EBML header parsing failed\nError: Forcing flow to fail!", "source-damaged"],
    ["Media Fidelity failure webhook overgeslagen wegens GPU/CUDA-infrastructuurfout (gpu-infra-unavailable).\nError: Forcing flow to fail!", "encoder"],
    ["Media Fidelity failure recorded: replacement-failed; De omzetting was goedgekeurd, maar het origineel kon niet worden vervangen.\nError: Forcing flow to fail!", "unknown"],
    ["{\"code\":\"if (/ENOSPC: no space left on device/.test(text))\"}\nError: ffmpeg exited with code 1: NVENC out of memory", "encoder"],
    ["Cleanup helper reported: cancelled stale scratch work\nError: Forcing flow to fail!", "unknown"],
    ["Running ffmpeg -hwaccel cuda -c:v av1_nvenc\nconnect ECONNREFUSED 172.16.20.5:8989\nFlow has failed", "arr-notify"],
    ["Media Fidelity failure recorded: quality-reporting-failed; Error: Source generation changed during encoding; replacement is blocked", "source-changed"],
    ["Running ffmpeg -hwaccel cuda -c:v av1_nvenc\nError: Forcing flow to fail!", "unknown"],
    ["Error: ffmpeg exited with code 1: NVENC out of memory", "encoder"],
    ["2026-10-24T12:53:38.239Z [h264 @ 0x55c1fd7aa300] Error splitting the input into NAL units.\n[vist#0:0/h264 @ 0x1] Error submitting packet to decoder: Invalid data found when processing input\nConversion failed!\nRunning FFmpeg failed\nError: FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; De flow bereikte het foutpad zonder een specifieke plug-inmelding.\nError: Forcing flow to fail!", "source-damaged"],
    ["Media Fidelity rejected and recorded: post-encode-validation-failed; AV1=true; HDR=true; audio=true (1/1); subtitles=true (1/1); container=false; durationRatio=0.038102\nError: Forcing flow to fail!", "source-damaged"],
    ["[in#0/matroska @ 0x1] Error during demuxing: Invalid data found when processing input\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "source-damaged"],
    ["2026-10-24T12:53:38.239Z Mzh8X9Kq:Node[RTX 4080 Super]:Worker[busy-bee]:[h264 @ 0x55c1fd7aa300] Error splitting the input into NAL units.\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "source-damaged"],
    ["[hevc_cuvid @ 0x1] corrupt decoded frame in stream 0\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "source-damaged"],
    // A hardware encoder or a bitstream filter is not the source: "Invalid data" there is not source damage.
    ["[av1_nvenc @ 0x1] Error submitting frame: Invalid data found when processing input\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "encoder"],
    ["[h264_mp4toannexb @ 0x1] Invalid data found when processing input\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "encoder"],
    ["[dec:h264 @ 0x1] Error while decoding MB 12 34, bytestream -7\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "source-damaged"],
    ["[out#0/matroska @ 0x1] Terminating thread with return code -1094995529 (Invalid data found when processing input)\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "encoder"],
    ["{\"code\":\"[hevc @ 0x1] Invalid data found when processing input\"}\nConversion failed!\nRunning FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; flow stopped", "encoder"],
    ["Media Fidelity failure recorded: quality-reporting-failed; Error: Unreliable dist frame alignment (482/480); source preserved\nError: Forcing flow to fail!", "source-irregular"],
    ["Media Fidelity failure recorded: quality-reporting-failed; Error: Frame alignment requires matching constant frame rates; source preserved\nError: Forcing flow to fail!", "quality-gate"],
    ["Media Fidelity rejected and recorded: post-encode-validation-failed; AV1=true; HDR=false; durationRatio=1.000000\nError: Forcing flow to fail!", "quality-gate"],
    ["Running FFmpeg failed\n[aost#0:18/copy @ 0x1] Empty output stream\nConversion failed!\nError: FFmpeg failed\nMedia Fidelity failure recorded: tdarr-flow-failed; De flow bereikte het foutpad zonder een specifieke plug-inmelding.\nError: Forcing flow to fail!", "encoder"],
    ["Media Fidelity replacement confirmed and recorded.\n[Step W03] [C27] [AV1 ffmpeg] Running Community plugin: 2.0.0: notifyRadarrOrSonarr: Notify TV (Sonarr)\nAxiosError: Request failed with status code 500\nFlow has failed", "arr-notify"],
    ["Media Fidelity failure recorded: quality-retry-control-failed; Fresh sample analysis requires a different quality plan\nError: Forcing flow to fail!", "quality-gate"],
  ])("classifies executed Tdarr failure messages as %s", async (reportText, reasonCode) => {
    const job = {
      _id: "job-error", start: 1_750_000_002_000, end: 1_750_000_003_000, duration: 1_000,
      file: "/Films/Example.mkv", DB: "movies", nodeNames: ["RTX 4080 Super"], status: "Transcode error", job: { type: "transcode" },
    };
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v2/get-nodes")) return jsonResponse({});
      if (url.endsWith("/api/v2/client/jobs")) {
        const body = JSON.parse(String(init?.body)) as { data: { filters: unknown[] } };
        return jsonResponse({ array: body.data.filters.length > 0 ? [job] : [], totalCount: 1 });
      }
      if (url.includes("/api/v2/job-reports/job-error")) return jsonResponse({
        jobReportExists: true,
        text: reportText,
      });
      return jsonResponse({});
    });
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    const runtime = await client.getRuntime!();

    expect(runtime.problems).toHaveLength(1);
    expect(runtime.problems?.[0]).toMatchObject({
      jobId: "job-error",
      title: "Example.mkv",
      status: "error",
      reasonCode,
      nodeName: "RTX 4080 Super",
      reportAvailable: true,
    });
    if (reasonCode === "webhook-timeout") expect(runtime.problems?.[0]?.summary).toMatch(/kwaliteitsresultaat niet tijdig/i);
    if (reasonCode === "quality-threshold") expect(runtime.problems?.[0]?.technicalDetail).toContain("XPSNR 40.8 < 42");
    if (reportText.includes("limiet van 90")) expect(runtime.problems?.[0]?.technicalDetail).toContain("limiet van 90 minuten");
  });

  it("uses the paginated jobs API and includes only explicit cancellations", async () => {
    const errorJob = { _id: "error", start: 2_000, end: 2_500, duration: 500, file: "/Films/Error.mkv", status: "Transcode error", job: { type: "transcode" }, nodeNames: [] };
    const resolvedError = { _id: "resolved-error", start: 1_000, end: 1_500, duration: 500, file: "/Films/Recovered.mkv", status: "Transcode error", job: { type: "transcode" }, nodeNames: [] };
    const cancellation = { _id: "cancelled", start: 3_000, end: 0, duration: 0, file: "/Films/Cancelled.mkv", status: "Cancelled", job: { type: "transcode" }, nodeNames: [] };
    const placeholder = { ...cancellation, _id: "placeholder", file: "/Films/AlreadyAv1.mkv", status: "" };
    const laterSuccess = { _id: "later-success", start: 4_000, end: 4_500, duration: 500, file: "/Films/Recovered.mkv", status: "Transcode success", job: { type: "transcode" }, nodeNames: [] };
    const jobRequests: Array<{ data: { pageSize: number; filters: Array<{ id: string; value: string }> } }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v2/get-nodes")) return jsonResponse({});
      if (url.endsWith("/api/v2/client/jobs")) {
        const body = JSON.parse(String(init?.body));
        jobRequests.push(body);
        return jsonResponse({ array: body.data.filters.length > 0 ? [errorJob, resolvedError] : [laterSuccess, cancellation, placeholder], totalCount: 3 });
      }
      return jsonResponse({ jobReportExists: false });
    });
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    const runtime = await client.getRuntime!();

    expect(runtime.problems?.map(({ jobId, status }) => ({ jobId, status }))).toEqual([
      { jobId: "cancelled", status: "cancelled" },
      { jobId: "error", status: "error" },
    ]);
    expect(jobRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({ data: expect.objectContaining({ filters: [{ id: "status", value: "error" }] }) }),
      expect.objectContaining({ data: expect.objectContaining({ filters: [], pageSize: 1_000 }) }),
    ]));
  });

  it("coalesces concurrent jobs-history refreshes", async () => {
    let release: (() => void) | null = null;
    const jobsResponse = new Promise<Response>((resolve) => { release = () => resolve(jsonResponse({ array: [], totalCount: 0 })); });
    const fetchImpl = vi.fn<typeof fetch>(async (input) => String(input).endsWith("/api/v2/client/jobs") ? jobsResponse : jsonResponse({}));
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    const first = client.getRuntime!();
    const second = client.getRuntime!();
    await vi.waitFor(() => expect(fetchImpl.mock.calls.filter(([input]) => String(input).endsWith("/api/v2/client/jobs"))).toHaveLength(2));
    release!();
    await Promise.all([first, second]);

    expect(fetchImpl.mock.calls.filter(([input]) => String(input).endsWith("/api/v2/client/jobs"))).toHaveLength(2);
  });

  it("keeps the last good problem history when a stale background refresh fails", async () => {
    let clock = 1_000;
    let failJobs = false;
    const errorJob = { _id: "still-visible", start: 2_000, end: 2_500, duration: 500, file: "/Films/Error.mkv", status: "Transcode error", job: { type: "transcode" }, nodeNames: [] };
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v2/get-nodes")) return jsonResponse({});
      if (url.endsWith("/api/v2/client/jobs")) {
        if (failJobs) return new Response("unavailable", { status: 503 });
        const body = JSON.parse(String(init?.body));
        return jsonResponse({ array: body.data.filters.length > 0 ? [errorJob] : [], totalCount: 1 });
      }
      return jsonResponse({ jobReportExists: false });
    });
    const client = createTdarrClient({
      baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl,
      now: () => clock, problemCacheTtlMs: 10,
    } as Parameters<typeof createTdarrClient>[0]);

    expect((await client.getRuntime!()).problems?.map((item) => item.jobId)).toEqual(["still-visible"]);
    clock += 11;
    failJobs = true;
    expect((await client.getRuntime!()).problems?.map((item) => item.jobId)).toEqual(["still-visible"]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const retained = await client.getRuntime!();

    expect(retained.problems?.map((item) => item.jobId)).toEqual(["still-visible"]);
    expect(retained.problemDiagnostics).toMatchObject({ configured: true, available: true, error: expect.stringContaining("HTTP 503") });
  });
});

describe("GPU telemetry cache", () => {
  const telemetry = (utilization: number) => ({
    configured: true, available: true, updatedAt: "2026-08-29T12:00:00.000Z",
    devices: [{ id: "0", name: "RTX 4080 Super", utilization, memoryUsedMb: 1, memoryTotalMb: 2, temperatureC: 3, powerDrawW: 4, powerLimitW: 5, encoderUtilization: 6, decoderUtilization: 7, fanSpeed: 8 }],
    error: null,
  });

  it("reuses one reading for the whole cache window and refreshes after it expires", async () => {
    let clock = 1_000;
    let calls = 0;
    const read = vi.fn(async () => telemetry(calls++));
    const cache = createGpuTelemetryCache(read, { ttlMs: 10_000, now: () => clock });

    const first = await cache.read();
    const second = await cache.read();
    clock += 10_001;
    const third = await cache.read();

    expect(read).toHaveBeenCalledTimes(2);
    expect(second.devices[0]!.utilization).toBe(first.devices[0]!.utilization);
    expect(third.devices[0]!.utilization).not.toBe(first.devices[0]!.utilization);
  });

  it("collapses concurrent callers onto a single in-flight reading", async () => {
    let release: (() => void) | null = null;
    const read = vi.fn(() => new Promise<ReturnType<typeof telemetry>>((resolve) => {
      release = () => resolve(telemetry(1));
    }));
    const cache = createGpuTelemetryCache(read, { ttlMs: 10_000, now: () => 1_000 });

    const both = Promise.all([cache.read(), cache.read()]);
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    await both;

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("serves the last good reading when a later refresh fails", async () => {
    let clock = 1_000;
    let attempt = 0;
    const read = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return telemetry(42);
      throw new Error("GPU-monitor is niet bereikbaar");
    });
    const cache = createGpuTelemetryCache(read, { ttlMs: 10_000, now: () => clock });

    await cache.read();
    clock += 10_001;
    const stale = await cache.read();

    expect(stale.devices[0]!.utilization).toBe(42);
  });
});
