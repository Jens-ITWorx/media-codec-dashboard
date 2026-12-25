import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../app";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createRadarrClient } from "../integrations/radarrClient";
import { createSonarrClient } from "../integrations/sonarrClient";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createSyncStateRepository } from "../repositories/syncStateRepository";
import { createWebhookEventRepository } from "../repositories/webhookEventRepository";
import type { DashboardPayload } from "../routes/dashboard";
import { createDashboardLister, createPruneSourceRecords, createServerRuntime } from "../server";
import { createFullSyncService } from "../services/fullSyncService";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("createDashboardLister", () => {
  it("adds runtime and webhook operations data to the dashboard payload", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);

    const mediaRepository = createMediaRepository(database);
    const syncStateRepository = createSyncStateRepository(database);
    const webhookEventRepository = createWebhookEventRepository(database);

    mediaRepository.upsertMany([
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Andor",
        secondaryTitle: "S01E01",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        sizeBytes: 100,
        path: "/series/andor.s01e01.mkv",
        qualityProfile: "WEBDL-2160p",
        externalMediaId: "episode-1",
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:59:00.000Z",
      },
      {
        source: "radarr",
        mediaType: "movie",
        title: "Arrival",
        secondaryTitle: "2016",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 200,
        path: "/films/arrival.2016.mkv",
        qualityProfile: "Bluray-2160p",
        externalMediaId: "movie-42",
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:58:00.000Z",
      },
    ]);

    syncStateRepository.save({
      id: 1,
      status: "idle",
      lastFullSyncAt: "2026-07-09T18:55:00.000Z",
      lastEventAt: "2026-07-09T18:58:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T19:00:00.000Z",
      lastError: null,
    });

    const processedEvent = webhookEventRepository.record({
      source: "sonarr",
      eventType: "Download",
      externalId: "episode-1",
      mediaTitle: "Andor · Kassa",
      mediaPath: "/series/Andor/Season 01/Andor.S01E01.mkv",
      receivedAt: "2026-07-09T18:57:00.000Z",
      processedAt: null,
      status: "pending",
    });
    webhookEventRepository.updateProcessingState(processedEvent.id, {
      processedAt: "2026-07-09T18:57:03.000Z",
      status: "processed",
    });

    webhookEventRepository.record({
      source: "radarr",
      eventType: "MovieDelete",
      externalId: "movie:42",
      receivedAt: "2026-07-09T18:58:00.000Z",
      processedAt: "2026-07-09T18:58:04.000Z",
      status: "failed",
    });

    const listDashboard = createDashboardLister({
      mediaRepository,
      syncStateRepository,
      webhookEventRepository,
      frontendPollMs: 15000,
      fullResyncIntervalMs: 300000,
    });

    expect(listDashboard()).toEqual(
      expect.objectContaining({
        operations: {
          runtime: {
            frontendPollMs: 15000,
            fullResyncIntervalMs: 300000,
            webhookPaths: {
              radarr: "/api/webhooks/radarr",
              sonarr: "/api/webhooks/sonarr",
            },
          },
          sources: {
            radarr: {
              latestWebhookAt: "2026-07-09T18:58:00.000Z",
              latestWebhookEventType: "MovieDelete",
              latestWebhookStatus: "failed",
              trackedFiles: 1,
              webhookFailed: 1,
              webhookPending: 0,
              webhookProcessed: 0,
              webhookTotal: 1,
            },
            sonarr: {
              latestWebhookAt: "2026-07-09T18:57:00.000Z",
              latestWebhookEventType: "Download",
              latestWebhookStatus: "processed",
              trackedFiles: 1,
              webhookFailed: 0,
              webhookPending: 0,
              webhookProcessed: 1,
              webhookTotal: 1,
            },
          },
          webhooks: {
            failed: 1,
            pending: 0,
            processed: 1,
            recent: [
              {
                id: 2,
                source: "radarr",
                eventType: "MovieDelete",
                externalId: "movie:42",
                receivedAt: "2026-07-09T18:58:00.000Z",
                processedAt: "2026-07-09T18:58:04.000Z",
                processingDurationMs: 4000,
                status: "failed",
              },
              {
                id: 1,
                source: "sonarr",
                eventType: "Download",
                externalId: "episode-1",
                mediaTitle: "Andor · Kassa",
                mediaPath: "/series/Andor/Season 01/Andor.S01E01.mkv",
                receivedAt: "2026-07-09T18:57:00.000Z",
                processedAt: "2026-07-09T18:57:03.000Z",
                processingDurationMs: 3000,
                status: "processed",
              },
            ],
            total: 2,
          },
        },
      }),
    );

    database.close();
  });
});

describe("server module composition", () => {
  it("can be imported without executing config parsing or startup side effects", async () => {
    const originalEnv = process.env;
    process.env = {};

    try {
      await expect(import("../server")).resolves.toMatchObject({
        createDashboardLister: expect.any(Function),
        createServerRuntime: expect.any(Function),
        startServer: expect.any(Function),
      });
    } finally {
      process.env = originalEnv;
    }
  });

  it("prunes a large retained-id set without exceeding SQLite variable limits", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    const mediaRepository = createMediaRepository(database);
    const pruneSourceRecords = createPruneSourceRecords(database);
    const retainedExternalIds = Array.from({ length: 1100 }, (_, index) => `episode-${index + 1}`);

    mediaRepository.upsertMany([
      ...retainedExternalIds.map((externalMediaId, index) => ({
        source: "sonarr" as const,
        mediaType: "episode" as const,
        title: `Series ${index + 1}`,
        secondaryTitle: `S01E${String(index + 1).padStart(2, "0")}`,
        codecRaw: "AV1",
        codecNormalized: "av1" as const,
        status: "av1" as const,
        resolution: "1080p",
        sizeBytes: 1000 + index,
        path: `/series/${externalMediaId}.mkv`,
        qualityProfile: "Bluray-1080p",
        externalMediaId,
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:59:00.000Z",
      })),
      {
        source: "sonarr",
        mediaType: "episode",
        title: "Stale Episode",
        secondaryTitle: "S99E99",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "1080p",
        sizeBytes: 1,
        path: "/series/stale.mkv",
        qualityProfile: "Bluray-1080p",
        externalMediaId: "stale-episode",
        updatedAt: "2026-07-09T19:00:00.000Z",
        lastImportedAt: "2026-07-09T18:59:00.000Z",
      },
    ]);

    expect(pruneSourceRecords("sonarr", retainedExternalIds)).toEqual({ removed: 1, kept: 0 });
    expect(pruneSourceRecords("sonarr", retainedExternalIds)).toEqual({ removed: 0, kept: 0 });

    const records = mediaRepository.listAll();

    expect(records).toHaveLength(1100);
    expect(records.some((record) => record.externalMediaId === "stale-episode")).toBe(false);
  });
});

describe("runtime health transitions", () => {
  it("keeps healthy instance data and reports a degraded multi-instance sync", async () => {
    const runtime = createServerRuntime({
      env: {
        PORT: "4000", SQLITE_PATH: ":memory:", SONARR_URL: "http://sonarr-one.test", SONARR_API_KEY_FILE: "one",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr", FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
        SONARR_INSTANCES_JSON: JSON.stringify([
          { id: "primary", label: "Primary", url: "http://sonarr-one.test", apiKeyFile: "one" },
          { id: "secondary", label: "Secondary", url: "http://sonarr-two.test", apiKeyFile: "two" },
        ]),
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: ({ baseUrl }) => ({ listMedia: async () => {
        if (baseUrl.includes("two")) throw new Error("secondary unavailable");
        return [{ source: "sonarr", mediaType: "episode", title: "Healthy", secondaryTitle: null, codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 1, path: "/healthy.mkv", qualityProfile: null, externalMediaId: "1", updatedAt: new Date().toISOString(), lastImportedAt: null }];
      } }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });
    await runtime.runStartupSync();
    expect(runtime.health.status).toBe("degraded");
    expect(runtime.health.warnings.join(" ")).toContain(
      "[sonarr/secondary] secondary unavailable",
    );
    const dashboard = await request(runtime.app).get("/api/platform/settings");
    expect(dashboard.body.summary.total).toBe(1);
    await runtime.shutdown();
  });

  it("propagates connector warnings and does not prune cached Sonarr data after a partial detail sync", async () => {
    let sonarrCallCount = 0;
    let sonarrWarnings: string[] = [];
    const createRecord = (externalMediaId: string) => ({
      source: "sonarr" as const,
      mediaType: "episode" as const,
      title: `Series ${externalMediaId}`,
      secondaryTitle: "S01E01",
      codecRaw: "AV1",
      codecNormalized: "av1" as const,
      status: "av1" as const,
      resolution: "1080p",
      sizeBytes: 1,
      path: `/series/${externalMediaId}.mkv`,
      qualityProfile: null,
      externalMediaId,
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: null,
    });
    const runtime = createServerRuntime({
      env: {
        PORT: "4000", SQLITE_PATH: ":memory:", SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr", FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({
        async listMedia() {
          sonarrCallCount += 1;
          sonarrWarnings = sonarrCallCount === 2 ? ["Afleveringsdetails mislukt voor serie 2"] : [];
          return sonarrCallCount === 1
            ? [createRecord("1"), createRecord("2")]
            : [createRecord("1")];
        },
        consumeWarnings: () => {
          const currentWarnings = sonarrWarnings;
          sonarrWarnings = [];
          return currentWarnings;
        },
      }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });

    await runtime.runStartupSync();
    await runtime.runStartupSync();

    const dashboard = await request(runtime.app).get("/api/platform/settings");
    expect(dashboard.body.summary.total).toBe(2);
    expect(runtime.health.status).toBe("degraded");
    expect(runtime.health.warnings).toEqual([
      "Sonarr-sync onvolledig: [sonarr/default] Afleveringsdetails mislukt voor serie 2",
    ]);
    await runtime.shutdown();
  });

  it("fails fast when a production profile lacks auth, webhook protection, or HTTPS", () => {
    expect(() => createServerRuntime({
      env: {
        APP_ENV: "production", PORT: "4000", SQLITE_PATH: ":memory:",
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    })).toThrow(/production requires APP_ACCESS_TOKEN_FILE and WEBHOOK_SHARED_SECRET_FILE/i);
  });

  it.each([
    ["trusted-lan", "app", 15, 16],
    ["production", "app", 31, 32],
    ["development", "app", 31, 32],
    ["trusted-lan", "webhook", 31, 32],
    ["production", "webhook", 31, 32],
    ["development", "webhook", 31, 32],
  ])("rejects a short %s %s credential", (appEnv, shortSecret, length, minimum) => {
    expect(() => createServerRuntime({
      env: {
        APP_ENV: appEnv, PORT: "4000", SQLITE_PATH: ":memory:",
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        APP_ACCESS_TOKEN_FILE: "app", WEBHOOK_SHARED_SECRET_FILE: "webhook",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: (path) => path === shortSecret ? "s".repeat(Number(length)) : path.repeat(32),
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    })).toThrow(new RegExp(`at least ${minimum} characters`, "i"));
  });

  it("supports a 16-character operator passphrase only in the trusted LAN profile", async () => {
    const passphrase = "test-lan-access!";
    const runtime = createServerRuntime({
      env: {
        APP_ENV: "trusted-lan", PORT: "4000", SQLITE_PATH: ":memory:",
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        APP_ACCESS_TOKEN_FILE: "app", WEBHOOK_SHARED_SECRET_FILE: "webhook",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: (path) => path === "app" ? passphrase : path.repeat(32),
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });
    try {
      await request(runtime.app).post("/api/auth/login").send({ token: "incorrect-token" }).expect(401);
      const agent = request.agent(runtime.app);
      const login = await agent.post("/api/auth/login").send({ token: passphrase }).expect(200);
      expect(login.body).toMatchObject({ authenticated: true, csrfToken: expect.any(String) });
      const session = await agent.get("/api/auth/session").expect(200);
      expect(session.body.authenticated).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });

  it("requires a trusted TLS proxy and encrypted integrations in production", () => {
    const env = {
      APP_ENV: "production", PORT: "4000", SQLITE_PATH: ":memory:",
      SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
      RADARR_URL: "https://radarr.test", RADARR_API_KEY_FILE: "radarr",
      APP_ACCESS_TOKEN_FILE: "app", WEBHOOK_SHARED_SECRET_FILE: "webhook",
      PUBLIC_BASE_URL: "https://media.example.test",
      TRUST_PROXY_HOPS: "1",
      FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
    };
    const readSecretFileImpl = (path: string) => path === "app" ? "a".repeat(32) : path === "webhook" ? "b".repeat(32) : "connector";
    const factories = {
      readSecretFileImpl,
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    };

    expect(() => createServerRuntime({ ...factories, env: { ...env, TRUST_PROXY_HOPS: "0" } }))
      .toThrow(/TRUST_PROXY_HOPS/i);
    expect(() => createServerRuntime({ ...factories, env }))
      .toThrow(/Sonarr URL to use https:/i);
  });

  it("moves to ready after a successful startup sync", async () => {
    const runtime = createServerRuntime({
      env: {
        PORT: "4000",
        SQLITE_PATH: ":memory:",
        SONARR_URL: "http://sonarr.test",
        SONARR_API_KEY_FILE: "ignored-sonarr",
        RADARR_URL: "http://radarr.test",
        RADARR_API_KEY_FILE: "ignored-radarr",
        FULL_RESYNC_INTERVAL_MS: "60000",
        FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({
        listMedia: async () => [
          {
            source: "sonarr",
            mediaType: "episode",
            title: "Severance",
            secondaryTitle: "S01E01",
            codecRaw: "AV1",
            codecNormalized: "av1",
            status: "av1",
            resolution: "2160p",
            sizeBytes: 100,
            path: "/tv/severance/s01e01.mkv",
            qualityProfile: "HD",
            externalMediaId: "episode-1",
            updatedAt: "2026-07-09T19:00:00.000Z",
            lastImportedAt: "2026-07-09T18:59:00.000Z",
          },
        ],
      }),
      radarrClientFactory: () => ({
        listMedia: async () => [],
      }),
    });

    expect(runtime.health.status).toBe("starting");

    await runtime.runStartupSync();

    expect(runtime.health.status).toBe("ready");
    expect(runtime.health.lastSyncAt).toBeTruthy();
    expect(runtime.health.lastError).toBeNull();
    expect(runtime.health.warnings).toEqual([]);
    await runtime.shutdown();
  });

  it("moves to degraded after a partial-warning startup sync", async () => {
    const runtime = createServerRuntime({
      env: {
        PORT: "4000",
        SQLITE_PATH: ":memory:",
        SONARR_URL: "http://sonarr.test",
        SONARR_API_KEY_FILE: "ignored-sonarr",
        RADARR_URL: "http://radarr.test",
        RADARR_API_KEY_FILE: "ignored-radarr",
        FULL_RESYNC_INTERVAL_MS: "60000",
        FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({
        listMedia: async () => [
          {
            source: "sonarr",
            mediaType: "episode",
            title: "Severance",
            secondaryTitle: "S01E01",
            codecRaw: "AV1",
            codecNormalized: "av1",
            status: "av1",
            resolution: "2160p",
            sizeBytes: 100,
            path: "/tv/severance/s01e01.mkv",
            qualityProfile: "HD",
            externalMediaId: "episode-1",
            updatedAt: "2026-07-09T19:00:00.000Z",
            lastImportedAt: "2026-07-09T18:59:00.000Z",
          },
        ],
      }),
      radarrClientFactory: () => ({
        listMedia: async () => {
          throw new Error("Radarr unavailable");
        },
      }),
    });

    await runtime.runStartupSync();

    expect(runtime.health.status).toBe("degraded");
    expect(runtime.health.lastSyncAt).toBeTruthy();
    expect(runtime.health.lastError).toBe(
      "Radarr-sync mislukt: [radarr/default] Radarr unavailable",
    );
    expect(runtime.health.warnings).toEqual([
      "Radarr-sync mislukt: [radarr/default] Radarr unavailable",
    ]);
    await runtime.shutdown();
  });
});

describe("integration client payload validation", () => {
  it("loads Sonarr episodes per series when the API requires a seriesId", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 1,
            title: "Arrow",
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://images.example.test/arrow-poster.jpg",
                url: "/MediaCover/1/poster.jpg",
              },
              {
                coverType: "fanart",
                remoteUrl: "https://images.example.test/arrow-fanart.jpg",
                url: "/MediaCover/1/fanart.jpg",
              },
            ],
            statistics: {
              episodeFileCount: 1,
            },
          },
        ],
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 9,
            seriesId: 1,
            seasonNumber: 1,
            episodeNumber: 1,
            title: "Pilot",
            episodeFile: {
              id: 76626,
              path: "/Series/Arrow/Arrow - S01E01 - Pilot.mkv",
              size: 1493228214,
              dateAdded: "2023-08-06T10:27:08Z",
              quality: {
                quality: {
                  name: "Bluray-1080p",
                  resolution: 1080,
                },
              },
              mediaInfo: {
                videoCodec: "AV1",
              },
            },
          },
        ],
        text: async () => "",
      });
    const client = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl,
      now: () => "2026-07-09T19:00:00.000Z",
    });

    const result = await client.listMedia();

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "http://sonarr.test/api/v3/series",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Api-Key": "secret",
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "http://sonarr.test/api/v3/episode?seriesId=1&includeEpisodeFile=true",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Api-Key": "secret",
        }),
      }),
    );
    expect(result).toEqual([
      expect.objectContaining({
        source: "sonarr",
        mediaType: "episode",
        title: "Arrow",
        secondaryTitle: "S01E01",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "1080p",
        path: "/Series/Arrow/Arrow - S01E01 - Pilot.mkv",
        externalMediaId: "9",
        seriesExternalId: "1",
        posterUrl: "https://images.example.test/arrow-poster.jpg",
        backdropUrl: "https://images.example.test/arrow-fanart.jpg",
      }),
    ]);
  });

  it("limits concurrent Sonarr episode-detail requests", async () => {
    let activeDetailRequests = 0;
    let maxActiveDetailRequests = 0;
    const series = Array.from({ length: 18 }, (_, index) => ({
      id: index + 1,
      title: `Series ${index + 1}`,
      statistics: { episodeFileCount: 1 },
    }));
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/api/v3/series")) {
        return {
          ok: true,
          status: 200,
          json: async () => series,
          text: async () => "",
        };
      }

      activeDetailRequests += 1;
      maxActiveDetailRequests = Math.max(maxActiveDetailRequests, activeDetailRequests);
      await new Promise((resolve) => setTimeout(resolve, 5));
      activeDetailRequests -= 1;
      return {
        ok: true,
        status: 200,
        json: async () => [],
        text: async () => "",
      };
    });
    const client = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.listMedia()).resolves.toEqual([]);

    expect(maxActiveDetailRequests).toBe(8);
    expect(fetchImpl).toHaveBeenCalledTimes(19);
  });

  it("returns partial Sonarr results and a warning when one series detail request fails", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/api/v3/series")) {
        return {
          ok: true,
          status: 200,
          json: async () => [1, 2, 3].map((id) => ({
            id,
            title: `Series ${id}`,
            statistics: { episodeFileCount: 1 },
          })),
          text: async () => "",
        };
      }

      const seriesId = Number(new URL(input).searchParams.get("seriesId"));
      if (seriesId === 2) {
        return {
          ok: false,
          status: 503,
          json: async () => ({}),
          text: async () => "temporarily unavailable",
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => [{
          id: 100 + seriesId,
          seriesId,
          seasonNumber: 1,
          episodeNumber: seriesId,
          episodeFile: {
            id: 200 + seriesId,
            path: `/series/${seriesId}.mkv`,
            mediaInfo: { videoCodec: "AV1" },
          },
        }],
        text: async () => "",
      };
    });
    const client = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl,
      now: () => "2026-07-09T19:00:00.000Z",
    });

    const result = await client.listMedia();

    expect(result.map((record) => record.externalMediaId)).toEqual(["101", "103"]);
    expect(client.consumeWarnings()).toEqual([
      "Afleveringsdetails mislukt voor serie 2: Sonarr request failed with status 503",
    ]);
    expect(client.consumeWarnings()).toEqual([]);
  });

  it("fetches Sonarr episode details when optional series statistics are absent", async () => {
    const fetchImpl = vi.fn(async (input: string) => ({
      ok: true,
      status: 200,
      json: async () => input.endsWith("/api/v3/series")
        ? [{ id: 7, title: "Schema-safe series" }]
        : [{
            id: 70,
            seriesId: 7,
            seasonNumber: 1,
            episodeNumber: 1,
            episodeFile: {
              id: 700,
              path: "/series/schema-safe.mkv",
              mediaInfo: { videoCodec: "AV1" },
            },
          }],
      text: async () => "",
    }));
    const client = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.listMedia()).resolves.toEqual([
      expect.objectContaining({ externalMediaId: "70", seriesExternalId: "7", title: "Schema-safe series" }),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects non-positive upstream media IDs", async () => {
    const sonarr = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl: vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [{ id: 1, title: "Invalid episode", statistics: { episodeFileCount: 1 } }],
          text: async () => "",
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [{ id: 0, seriesId: 1, episodeFile: { path: "/invalid.mkv" } }],
          text: async () => "",
        }),
    });
    const radarr = createRadarrClient({
      baseUrl: "http://radarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [{ id: 0, movieFile: { path: "/invalid.mkv" } }],
        text: async () => "",
      }),
    });

    await expect(sonarr.listMedia()).resolves.toEqual([]);
    expect(sonarr.consumeWarnings()).toEqual([
      "Afleveringsdetails mislukt voor serie 1: Sonarr episode response contained an invalid item",
    ]);
    await expect(radarr.listMedia()).rejects.toThrow(/invalid item/i);
  });

  it("does not expose upstream response bodies in connector errors", async () => {
    const sentinel = "upstream-secret-token";
    const sonarrText = vi.fn(async () => sentinel);
    const radarrText = vi.fn(async () => sentinel);
    const sonarr = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: false,
        status: 502,
        json: async () => ({}),
        text: sonarrText,
      }),
    });
    const radarr = createRadarrClient({
      baseUrl: "http://radarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: false,
        status: 502,
        json: async () => ({}),
        text: radarrText,
      }),
    });

    const sonarrError = await sonarr.listMedia().catch((error: unknown) => error);
    const radarrError = await radarr.listMedia().catch((error: unknown) => error);

    expect(sonarrError).toEqual(expect.objectContaining({ message: "Sonarr request failed with status 502" }));
    expect(radarrError).toEqual(expect.objectContaining({ message: "Radarr request failed with status 502" }));
    expect(String(sonarrError)).not.toContain(sentinel);
    expect(String(radarrError)).not.toContain(sentinel);
    expect(sonarrText).toHaveBeenCalledOnce();
    expect(radarrText).toHaveBeenCalledOnce();
  });

  it("cancels native-style connector error streams instead of buffering them", async () => {
    const sonarrCancel = vi.fn(async () => undefined);
    const radarrCancel = vi.fn(async () => undefined);
    const sonarrText = vi.fn(async () => "should-not-be-read");
    const radarrText = vi.fn(async () => "should-not-be-read");
    const sonarr = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        body: { cancel: sonarrCancel },
        json: async () => ({}),
        text: sonarrText,
      }),
    });
    const radarr = createRadarrClient({
      baseUrl: "http://radarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        body: { cancel: radarrCancel },
        json: async () => ({}),
        text: radarrText,
      }),
    });

    await expect(sonarr.listMedia()).rejects.toThrow("Sonarr request failed with status 503");
    await expect(radarr.listMedia()).rejects.toThrow("Radarr request failed with status 503");
    expect(sonarrCancel).toHaveBeenCalledOnce();
    expect(radarrCancel).toHaveBeenCalledOnce();
    expect(sonarrText).not.toHaveBeenCalled();
    expect(radarrText).not.toHaveBeenCalled();
  });

  it("maps Radarr artwork URLs into the cached media records", async () => {
    const client = createRadarrClient({
      baseUrl: "http://radarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 42,
            title: "Arrival",
            year: 2016,
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://images.example.test/arrival-poster.jpg",
                url: "/MediaCover/42/poster.jpg",
              },
              {
                coverType: "fanart",
                remoteUrl: "https://images.example.test/arrival-fanart.jpg",
                url: "/MediaCover/42/fanart.jpg",
              },
            ],
            movieFile: {
              id: 7,
              path: "/Films/Arrival (2016)/Arrival (2016).mkv",
              size: 456,
              dateAdded: "2026-07-09T18:58:00.000Z",
              quality: {
                quality: {
                  name: "Bluray-2160p",
                  resolution: 2160,
                },
              },
              mediaInfo: {
                videoCodec: "AV1",
              },
            },
          },
        ],
        text: async () => "",
      }),
      now: () => "2026-07-09T19:00:00.000Z",
    });

    await expect(client.listMedia()).resolves.toEqual([
      expect.objectContaining({
        source: "radarr",
        mediaType: "movie",
        title: "Arrival",
        secondaryTitle: "2016",
        posterUrl: "https://images.example.test/arrival-poster.jpg",
        backdropUrl: "https://images.example.test/arrival-fanart.jpg",
      }),
    ]);
  });

  it("rejects non-array Sonarr payloads", async () => {
    const client = createSonarrClient({
      baseUrl: "http://sonarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ records: [] }),
        text: async () => "",
      }),
      now: () => "2026-07-09T19:00:00.000Z",
    });

    await expect(client.listMedia()).rejects.toThrow("Sonarr response payload was not an array");
  });

  it("rejects non-array Radarr payloads", async () => {
    const client = createRadarrClient({
      baseUrl: "http://radarr.test",
      apiKey: "secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ records: [] }),
        text: async () => "",
      }),
      now: () => "2026-07-09T19:00:00.000Z",
    });

    await expect(client.listMedia()).rejects.toThrow("Radarr response payload was not an array");
  });
});

describe("full sync service", () => {
  it("keeps successful source data and returns warnings when the other source fails", async () => {
    const sonarrRecord = {
      source: "sonarr" as const,
      mediaType: "episode" as const,
      title: "Severance",
      secondaryTitle: "S01E01",
      codecRaw: "AV1",
      codecNormalized: "av1" as const,
      status: "av1" as const,
      resolution: "2160p",
      sizeBytes: 123,
      path: "/tv/severance/s01e01.mkv",
      qualityProfile: "HD",
      externalMediaId: "episode-1",
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: "2026-07-09T18:59:00.000Z",
    };
    const upsertMany = vi.fn().mockReturnValue(0);
    const pruneSourceRecords = vi.fn().mockReturnValue({ removed: 0, kept: 0 });
    const onMediaChanged = vi.fn();
    const save = vi.fn();
    const service = createFullSyncService({
      sonarrClient: {
        listMedia: vi.fn().mockResolvedValue([sonarrRecord]),
      },
      radarrClient: {
        listMedia: vi.fn().mockRejectedValue(new Error("Radarr unavailable")),
      },
      mediaRepository: {
        upsertMany,
      },
      pruneSourceRecords,
      onMediaChanged,
      syncStateRepository: {
        get: vi.fn().mockReturnValue(null),
        save,
      },
      now: () => "2026-07-09T19:00:00.000Z",
    });

    const result = await service.run();

    expect(result).toEqual({
      fetchedAt: "2026-07-09T19:00:00.000Z",
      importedCount: 1,
      warnings: ["Radarr-sync mislukt: Radarr unavailable"],
    });
    expect(upsertMany).toHaveBeenCalledWith([sonarrRecord]);
    expect(pruneSourceRecords).toHaveBeenCalledWith("sonarr", ["episode-1"], "default");
    expect(onMediaChanged).not.toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith({
      id: 1,
      status: "error",
      lastFullSyncAt: "2026-07-09T19:00:00.000Z",
      lastEventAt: null,
      lastSuccessfulUpdateAt: "2026-07-09T19:00:00.000Z",
      lastError: "Radarr-sync mislukt: Radarr unavailable",
    });
  });

  it("prunes stale source records using the retained external ids from each successful source", async () => {
    const sonarrRecord = {
      source: "sonarr" as const,
      mediaType: "episode" as const,
      title: "Severance",
      secondaryTitle: "S01E01",
      codecRaw: "AV1",
      codecNormalized: "av1" as const,
      status: "av1" as const,
      resolution: "2160p",
      sizeBytes: 123,
      path: "/tv/severance/s01e01.mkv",
      qualityProfile: "HD",
      externalMediaId: "episode-1",
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: "2026-07-09T18:59:00.000Z",
    };
    const radarrRecord = {
      source: "radarr" as const,
      mediaType: "movie" as const,
      title: "Arrival",
      secondaryTitle: "2016",
      codecRaw: "HEVC",
      codecNormalized: "h265" as const,
      status: "non-av1" as const,
      resolution: "2160p",
      sizeBytes: 456,
      path: "/movies/arrival.mkv",
      qualityProfile: "UHD",
      externalMediaId: "movie-7",
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: "2026-07-09T18:58:00.000Z",
    };
    const upsertMany = vi.fn().mockReturnValue(2);
    const pruneSourceRecords = vi.fn().mockReturnValue({ removed: 0, kept: 0 });
    const onMediaChanged = vi.fn();
    const service = createFullSyncService({
      sonarrClient: {
        listMedia: vi.fn().mockResolvedValue([sonarrRecord]),
      },
      radarrClient: {
        listMedia: vi.fn().mockResolvedValue([radarrRecord]),
      },
      mediaRepository: {
        upsertMany,
      },
      pruneSourceRecords,
      onMediaChanged,
      syncStateRepository: {
        get: vi.fn().mockReturnValue(null),
        save: vi.fn(),
      },
      now: () => "2026-07-09T19:00:00.000Z",
    });

    await service.run();

    expect(upsertMany).toHaveBeenNthCalledWith(1, [sonarrRecord]);
    expect(upsertMany).toHaveBeenNthCalledWith(2, [radarrRecord]);
    expect(pruneSourceRecords).toHaveBeenNthCalledWith(1, "sonarr", ["episode-1"], "default");
    expect(pruneSourceRecords).toHaveBeenNthCalledWith(2, "radarr", ["movie-7"], "default");
    expect(onMediaChanged).toHaveBeenCalledOnce();
  });

  it("fails and preserves the last successful timestamp when every source persistence path fails", async () => {
    const sonarrRecord = {
      source: "sonarr" as const,
      mediaType: "episode" as const,
      title: "Severance",
      secondaryTitle: "S01E01",
      codecRaw: "AV1",
      codecNormalized: "av1" as const,
      status: "av1" as const,
      resolution: "2160p",
      sizeBytes: 123,
      path: "/tv/severance/s01e01.mkv",
      qualityProfile: "HD",
      externalMediaId: "episode-1",
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: "2026-07-09T18:59:00.000Z",
    };
    const radarrRecord = {
      source: "radarr" as const,
      mediaType: "movie" as const,
      title: "Arrival",
      secondaryTitle: "2016",
      codecRaw: "HEVC",
      codecNormalized: "h265" as const,
      status: "non-av1" as const,
      resolution: "2160p",
      sizeBytes: 456,
      path: "/movies/arrival.mkv",
      qualityProfile: "UHD",
      externalMediaId: "movie-7",
      updatedAt: "2026-07-09T19:00:00.000Z",
      lastImportedAt: "2026-07-09T18:58:00.000Z",
    };
    const upsertMany = vi.fn((records: Array<{ source: "sonarr" | "radarr" }>) => {
      if (records[0]?.source === "sonarr") throw new Error("Sonarr write failed");
      return 0;
    });
    const pruneSourceRecords = vi.fn((source: "sonarr" | "radarr") => {
      if (source === "radarr") throw new Error("Radarr prune failed");
      return { removed: 0, kept: 0 };
    });
    const save = vi.fn();
    const service = createFullSyncService({
      sonarrClient: { listMedia: vi.fn().mockResolvedValue([sonarrRecord]) },
      radarrClient: { listMedia: vi.fn().mockResolvedValue([radarrRecord]) },
      mediaRepository: { upsertMany },
      pruneSourceRecords,
      syncStateRepository: {
        get: vi.fn().mockReturnValue({
          id: 1,
          status: "idle",
          lastFullSyncAt: "2026-07-08T19:00:00.000Z",
          lastEventAt: null,
          lastSuccessfulUpdateAt: "2026-07-08T19:00:00.000Z",
          lastError: null,
        }),
        save,
      },
      now: () => "2026-07-09T19:00:00.000Z",
    });

    await expect(service.run()).rejects.toThrow(
      "Sonarr-sync mislukt: Sonarr write failed | Radarr-sync mislukt: Radarr prune failed",
    );
    expect(save).toHaveBeenLastCalledWith({
      id: 1,
      status: "error",
      lastFullSyncAt: "2026-07-09T19:00:00.000Z",
      lastEventAt: null,
      lastSuccessfulUpdateAt: "2026-07-08T19:00:00.000Z",
      lastError: "Sonarr-sync mislukt: Sonarr write failed | Radarr-sync mislukt: Radarr prune failed",
    });
  });
});
