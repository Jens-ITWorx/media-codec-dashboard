import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../app";
import { createSyncCoordinator } from "../services/scheduler";
import {
  createWebhookSyncDispatcher,
  createWebhookSyncService,
  getWebhookMediaContext,
} from "../services/webhookSyncService";

describe("webhook media context", () => {
  it("extracts the concrete imported episode file and human title", () => {
    expect(getWebhookMediaContext("sonarr", {
      series: { title: "Severance" },
      episodes: [{ title: "Good News About Hell" }],
      episodeFile: { path: "/tv/Severance/Season 01/Severance - S01E01.mkv" },
    })).toEqual({
      mediaTitle: "Severance · Good News About Hell",
      mediaPath: "/tv/Severance/Season 01/Severance - S01E01.mkv",
    });
  });
});

describe("POST /api/webhooks", () => {
  it("accepts a Radarr webhook payload and calls the injected handler", async () => {
    const handleRadarrWebhook = vi.fn().mockResolvedValue(undefined);
    const payload = {
      eventType: "Download",
      movie: {
        id: 42,
      },
    };
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook,
    });

    const response = await request(app).post("/api/webhooks/radarr").send(payload);

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      accepted: true,
      source: "radarr",
    });
    expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
    expect(handleRadarrWebhook).toHaveBeenCalledWith(payload);
  });

  it("accepts a Sonarr webhook payload and calls the injected handler", async () => {
    const handleSonarrWebhook = vi.fn().mockResolvedValue(undefined);
    const payload = {
      eventType: "Download",
      episodes: [
        {
          id: 7,
        },
      ],
      series: {
        id: 8,
      },
    };
    const app = createApp({
      health: {
        status: "starting",
      },
      handleSonarrWebhook,
    });

    const response = await request(app).post("/api/webhooks/sonarr").send(payload);

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      accepted: true,
      source: "sonarr",
    });
    expect(handleSonarrWebhook).toHaveBeenCalledTimes(1);
    expect(handleSonarrWebhook).toHaveBeenCalledWith(payload);
  });

  it("accepts a webhook test payload without media ids", async () => {
    const handleRadarrWebhook = vi.fn().mockResolvedValue(undefined);
    const handleSonarrWebhook = vi.fn().mockResolvedValue(undefined);
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook,
      handleSonarrWebhook,
    });

    const radarrResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });
    const sonarrResponse = await request(app).post("/api/webhooks/sonarr").send({
      eventType: "Test",
    });

    expect(radarrResponse.status).toBe(202);
    expect(sonarrResponse.status).toBe(202);
    expect(handleRadarrWebhook).toHaveBeenCalledWith({
      eventType: "Test",
    });
    expect(handleSonarrWebhook).toHaveBeenCalledWith({
      eventType: "Test",
    });
  });

  it("rejects malformed webhook payloads with 400", async () => {
    const handleRadarrWebhook = vi.fn();
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook,
    });

    const response = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Download",
    });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "Invalid radarr webhook payload",
    });
    expect(handleRadarrWebhook).not.toHaveBeenCalled();
  });

  it("returns 202 before a slow webhook handler resolves", async () => {
    let resolveHandler: (() => void) | undefined;
    const handlerFinished = new Promise<void>((resolve) => {
      resolveHandler = resolve;
    });
    const handleRadarrWebhook = vi.fn(() => handlerFinished);
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook,
    });

    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        request(app).post("/api/webhooks/radarr").send({
          eventType: "Download",
          movie: {
            id: 42,
          },
        }),
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(() => {
            reject(new Error("Webhook acknowledgement waited for handler resolution"));
          }, 2_000);
        }),
      ]);

      expect(response.status).toBe(202);
      expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
    } finally {
      if (watchdog) {
        clearTimeout(watchdog);
      }
      resolveHandler?.();
    }
    await handlerFinished;
  });

  it.each([
    {
      path: "/api/webhooks/radarr",
      payload: { eventType: "Test" },
      source: "radarr",
    },
    {
      path: "/api/webhooks/sonarr",
      payload: { eventType: "Test" },
      source: "sonarr",
    },
  ])("returns a retryable 503 when $source intake rejects work", async ({
    path,
    payload,
    source,
  }) => {
    const rejectWebhook = vi.fn().mockReturnValue(false);
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook: rejectWebhook,
      handleSonarrWebhook: rejectWebhook,
    });

    const response = await request(app).post(path).send(payload);

    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
    expect(response.body).toEqual({
      accepted: false,
      error: "Webhook intake temporarily unavailable",
      source,
    });
    expect(rejectWebhook).toHaveBeenCalledTimes(1);
  });

  it("propagates dispatcher Test saturation as 503 instead of acknowledging it", async () => {
    let releaseHandler: (() => void) | undefined;
    const handlerGate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    const handleRadarrWebhook = vi.fn(() => handlerGate);
    const coordinator = createSyncCoordinator();
    const dispatcher = createWebhookSyncDispatcher({
      coordinator,
      maxPendingTestEvents: 1,
      service: {
        handleRadarrWebhook,
        handleSonarrWebhook: vi.fn(),
      } as unknown as ReturnType<typeof createWebhookSyncService>,
    });
    const app = createApp({
      health: {
        status: "starting",
      },
      handleRadarrWebhook: (payload) => dispatcher.dispatch("radarr", payload),
    });

    const acceptedResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });
    await vi.waitFor(() => {
      expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
    });
    const saturatedResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });

    expect(acceptedResponse.status).toBe(202);
    expect(saturatedResponse.status).toBe(503);
    expect(saturatedResponse.headers["retry-after"]).toBe("1");

    releaseHandler?.();
    await coordinator.waitForIdle();
    expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
  });
});

describe("webhook sync service", () => {
  it("reconciles the full Sonarr source for series-level events", async () => {
    const sonarrRecords = [
      {
        source: "sonarr" as const,
        mediaType: "episode" as const,
        title: "Severance",
        secondaryTitle: "S01E01",
        codecRaw: "AV1",
        codecNormalized: "av1" as const,
        status: "av1" as const,
        resolution: "2160p",
        sizeBytes: 100,
        path: "/tv/severance/s01e01.mkv",
        qualityProfile: "HD",
        externalMediaId: "episode-1",
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:59:00.000Z",
      },
      {
        source: "sonarr" as const,
        mediaType: "episode" as const,
        title: "Severance",
        secondaryTitle: "S01E02",
        codecRaw: "HEVC",
        codecNormalized: "h265" as const,
        status: "non-av1" as const,
        resolution: "2160p",
        sizeBytes: 110,
        path: "/tv/severance/s01e02.mkv",
        qualityProfile: "HD",
        externalMediaId: "episode-2",
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:58:00.000Z",
      },
    ];
    const upsertMany = vi.fn().mockReturnValue(sonarrRecords.length);
    const pruneSourceRecords = vi.fn().mockReturnValue({ removed: 0, kept: 0 });
    const save = vi.fn();
    const record = vi.fn().mockReturnValue({ id: 44 });
    const updateProcessingState = vi.fn();
    const onMediaChanged = vi.fn();
    const service = createWebhookSyncService({
      sonarrClient: {
        listMedia: vi.fn().mockResolvedValue(sonarrRecords),
      },
      radarrClient: {
        listMedia: vi.fn(),
      },
      mediaRepository: {
        upsertMany,
      },
      pruneSourceRecords,
      syncStateRepository: {
        get: vi.fn().mockReturnValue(null),
        save,
      },
      webhookEventRepository: {
        record,
        updateProcessingState,
      },
      onMediaChanged,
      now: vi
        .fn()
        .mockReturnValueOnce("2026-07-09T19:00:00.000Z")
        .mockReturnValueOnce("2026-07-09T19:00:10.000Z"),
    });

    await service.handleSonarrWebhook({
      eventType: "SeriesDelete",
      series: {
        id: 8,
      },
    });

    expect(upsertMany).toHaveBeenCalledWith(sonarrRecords);
    expect(pruneSourceRecords).toHaveBeenCalledWith("sonarr", ["episode-1", "episode-2"], "default", { externalMediaIds: [], seriesExternalId: "8" });
    expect(onMediaChanged).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith({
      source: "sonarr",
      eventType: "SeriesDelete",
      externalId: "series:8",
      mediaTitle: null,
      mediaPath: null,
      receivedAt: "2026-07-09T19:00:00.000Z",
      processedAt: null,
      status: "pending",
    });
    expect(updateProcessingState).toHaveBeenCalledWith(44, {
      processedAt: "2026-07-09T19:00:10.000Z",
      status: "processed",
    });
    expect(save).toHaveBeenLastCalledWith({
      id: 1,
      status: "idle",
      lastFullSyncAt: null,
      lastEventAt: "2026-07-09T19:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T19:00:10.000Z",
      lastError: null,
    });
  });

  it("prunes stale Radarr records even when the refreshed source returns no matching records", async () => {
    const upsertMany = vi.fn();
    const pruneSourceRecords = vi.fn().mockReturnValue({ removed: 1, kept: 0 });
    const updateProcessingState = vi.fn();
    const service = createWebhookSyncService({
      sonarrClient: {
        listMedia: vi.fn(),
      },
      radarrClient: {
        listMedia: vi.fn().mockResolvedValue([]),
      },
      mediaRepository: {
        upsertMany,
      },
      pruneSourceRecords,
      syncStateRepository: {
        get: vi.fn().mockReturnValue({
          id: 1,
          status: "idle",
          lastFullSyncAt: "2026-07-09T18:00:00.000Z",
          lastEventAt: null,
          lastSuccessfulUpdateAt: "2026-07-09T18:00:00.000Z",
          lastError: null,
        }),
        save: vi.fn(),
      },
      webhookEventRepository: {
        record: vi.fn().mockReturnValue({ id: 9 }),
        updateProcessingState,
      },
      now: vi
        .fn()
        .mockReturnValueOnce("2026-07-09T19:05:00.000Z")
        .mockReturnValueOnce("2026-07-09T19:05:05.000Z"),
    });

    await service.handleRadarrWebhook({
      eventType: "MovieDelete",
      movie: {
        id: 42,
      },
    });

    expect(upsertMany).not.toHaveBeenCalled();
    expect(pruneSourceRecords).toHaveBeenCalledWith("radarr", [], "default", { externalMediaIds: ["42"], seriesExternalId: null });
    expect(updateProcessingState).toHaveBeenCalledWith(9, {
      processedAt: "2026-07-09T19:05:05.000Z",
      status: "processed",
    });
  });

  it("does not invalidate quality projections for an unchanged source reconciliation", async () => {
    const onMediaChanged = vi.fn();
    const service = createWebhookSyncService({
      sonarrClient: {
        listMedia: vi.fn().mockResolvedValue([{
          source: "sonarr",
          mediaType: "episode",
          title: "Severance",
          secondaryTitle: "S01E01",
          codecRaw: "HEVC",
          codecNormalized: "h265",
          status: "non-av1",
          resolution: "1080p",
          sizeBytes: 100,
          path: "/tv/severance/s01e01.mkv",
          qualityProfile: "HD",
          externalMediaId: "episode-1",
          updatedAt: "2026-07-09T19:00:00.000Z",
          lastImportedAt: "2026-07-09T18:59:00.000Z",
        }]),
      },
      radarrClient: { listMedia: vi.fn() },
      mediaRepository: { upsertMany: vi.fn().mockReturnValue(0) },
      pruneSourceRecords: vi.fn().mockReturnValue({ removed: 0, kept: 0 }),
      syncStateRepository: {
        get: vi.fn().mockReturnValue(null),
        save: vi.fn(),
      },
      webhookEventRepository: {
        record: vi.fn().mockReturnValue({ id: 45 }),
        updateProcessingState: vi.fn(),
      },
      onMediaChanged,
      now: vi
        .fn()
        .mockReturnValueOnce("2026-07-09T19:00:00.000Z")
        .mockReturnValueOnce("2026-07-09T19:00:01.000Z"),
    });

    await service.handleSonarrWebhook({ eventType: "EpisodeFileDelete" });

    expect(onMediaChanged).not.toHaveBeenCalled();
  });

  it("records a webhook test event without running a source sync", async () => {
    const sonarrListMedia = vi.fn();
    const radarrListMedia = vi.fn();
    const upsertMany = vi.fn();
    const pruneSourceRecords = vi.fn();
    const save = vi.fn();
    const record = vi.fn().mockReturnValue({ id: 77 });
    const updateProcessingState = vi.fn();
    const service = createWebhookSyncService({
      sonarrClient: {
        listMedia: sonarrListMedia,
      },
      radarrClient: {
        listMedia: radarrListMedia,
      },
      mediaRepository: {
        upsertMany,
      },
      pruneSourceRecords,
      syncStateRepository: {
        get: vi.fn().mockReturnValue(null),
        save,
      },
      webhookEventRepository: {
        record,
        updateProcessingState,
      },
      now: vi
        .fn()
        .mockReturnValueOnce("2026-07-09T19:10:00.000Z")
        .mockReturnValueOnce("2026-07-09T19:10:01.000Z"),
    });

    await service.handleRadarrWebhook({
      eventType: "Test",
    });

    expect(sonarrListMedia).not.toHaveBeenCalled();
    expect(radarrListMedia).not.toHaveBeenCalled();
    expect(upsertMany).not.toHaveBeenCalled();
    expect(pruneSourceRecords).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith({
      source: "radarr",
      eventType: "Test",
      externalId: "source-scope",
      mediaTitle: null,
      mediaPath: null,
      receivedAt: "2026-07-09T19:10:00.000Z",
      processedAt: null,
      status: "pending",
    });
    expect(updateProcessingState).toHaveBeenCalledWith(77, {
      processedAt: "2026-07-09T19:10:01.000Z",
      status: "processed",
    });
    expect(save).toHaveBeenLastCalledWith({
      id: 1,
      status: "idle",
      lastFullSyncAt: null,
      lastEventAt: "2026-07-09T19:10:00.000Z",
      lastSuccessfulUpdateAt: null,
      lastError: null,
    });
  });
});

describe("sync coordinator", () => {
  it("serializes overlapping work in FIFO order", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const coordinator = createSyncCoordinator();
    const events: string[] = [];

    const firstRun = coordinator.runExclusive(async () => {
      events.push("first:start");
      await firstGate;
      events.push("first:end");
    });
    const secondRun = coordinator.runExclusive(async () => {
      events.push("second:start");
      events.push("second:end");
    });

    await Promise.resolve();
    expect(events).toEqual(["first:start"]);

    releaseFirst?.();
    await firstRun;
    await secondRun;

    expect(events).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
  });
});

it('requires webhook authentication and validates the read-only quality retry plan request', async () => {
  const handleTdarrRetryPlan = vi.fn(() => ({ attempt: 1, parentRunId: null, cq: null }));
  const app = createApp({ health: { status: 'ready' }, handleTdarrRetryPlan, security: { webhookSharedSecret: 'retry-test-secret' } });
  const payload = { sourcePath: '/Films/example.mkv', sourceFingerprint: 'a'.repeat(64), sourceSizeBytes: 1000 };
  await request(app).post('/api/webhooks/tdarr-quality/retry-plan').send(payload).expect(401);
  expect(handleTdarrRetryPlan).not.toHaveBeenCalled();
  await request(app).post('/api/webhooks/tdarr-quality/retry-plan').set('x-media-codec-webhook-secret', 'retry-test-secret').send({ ...payload, sourceFingerprint: 'bad' }).expect(400);
  expect(handleTdarrRetryPlan).not.toHaveBeenCalled();
  await request(app).post('/api/webhooks/tdarr-quality/retry-plan').set('x-media-codec-webhook-secret', 'retry-test-secret').send(payload).expect(200);
  expect(handleTdarrRetryPlan).toHaveBeenCalledWith(payload);
  for (const reanalysisPolicy of ['bluray-hdr10-2026.19', 'quality-search-2026.22']) {
    const versioned = { ...payload, reanalysisPolicy };
    await request(app).post('/api/webhooks/tdarr-quality/retry-plan').set('x-media-codec-webhook-secret', 'retry-test-secret').send(versioned).expect(200);
    expect(handleTdarrRetryPlan).toHaveBeenLastCalledWith(versioned);
  }
  await request(app).post('/api/webhooks/tdarr-quality/retry-plan').set('x-media-codec-webhook-secret', 'retry-test-secret').send({ ...payload, reanalysisPolicy: 'unknown-policy' }).expect(400);
  handleTdarrRetryPlan.mockImplementation(() => { throw new Error('Paused'); });
  await request(app).post('/api/webhooks/tdarr-quality/retry-plan').set('x-media-codec-webhook-secret', 'retry-test-secret').send(payload).expect(409);
});
