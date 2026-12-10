import { describe, expect, it } from "vitest";

import { buildLibraryViews } from "../lib/libraryViews";
import type { DashboardItem, DashboardPayload } from "../lib/types";

function createPayload(): DashboardPayload {
  return {
    summary: { total: 4, av1: 1, nonAv1: 2, unknown: 1 },
    items: [
      {
        id: 10,
        title: "Andor",
        secondaryTitle: "S01E01",
        source: "sonarr",
        mediaType: "episode",
        codecNormalized: "av1",
        codecRaw: "AV1",
        status: "av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        instanceId: "default",
        seriesExternalId: "100",
      },
      {
        id: 11,
        title: "Andor",
        secondaryTitle: "S01E02",
        source: "sonarr",
        mediaType: "episode",
        codecNormalized: "h265",
        codecRaw: "HEVC",
        status: "non-av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        instanceId: "default",
        seriesExternalId: "100",
      },
      {
        id: 20,
        title: "Dune: Part Two",
        secondaryTitle: "2024",
        source: "radarr",
        mediaType: "movie",
        codecNormalized: "h265",
        codecRaw: "HEVC",
        status: "non-av1",
        resolution: "2160p",
        qualityProfile: "Bluray-2160p",
      },
      {
        id: 21,
        title: "Arrival",
        secondaryTitle: "2016",
        source: "radarr",
        mediaType: "movie",
        codecNormalized: "unknown",
        codecRaw: "MPEG4",
        status: "unknown",
        resolution: "1080p",
        qualityProfile: "WEBDL-1080p",
      },
    ],
    fetchedAt: "2026-07-09T10:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: {
      runtime: {
        frontendPollMs: 15_000,
        fullResyncIntervalMs: 300_000,
        webhookPaths: {
          radarr: "/api/webhooks/radarr",
          sonarr: "/api/webhooks/sonarr",
        },
      },
      sources: {
        radarr: {
          latestWebhookAt: null,
          latestWebhookEventType: null,
          latestWebhookStatus: null,
          trackedFiles: 2,
          webhookFailed: 0,
          webhookPending: 0,
          webhookProcessed: 0,
          webhookTotal: 0,
        },
        sonarr: {
          latestWebhookAt: null,
          latestWebhookEventType: null,
          latestWebhookStatus: null,
          trackedFiles: 2,
          webhookFailed: 0,
          webhookPending: 0,
          webhookProcessed: 0,
          webhookTotal: 0,
        },
      },
      webhooks: {
        total: 0,
        pending: 0,
        processed: 0,
        failed: 0,
        recent: [],
      },
    },
    warnings: [],
  };
}

function episode(overrides: Partial<DashboardItem> & Pick<DashboardItem, "id">): DashboardItem {
  return {
    source: "sonarr",
    mediaType: "episode",
    title: "Same title",
    status: "av1",
    instanceId: "primary",
    seriesExternalId: "10",
    ...overrides,
  };
}

describe("buildLibraryViews", () => {
  it("separates films and series while deriving backlog priorities", () => {
    const result = buildLibraryViews(createPayload());

    expect(result.overview.seriesCount).toBe(1);
    expect(result.overview.filmCount).toBe(2);
    expect(result.series).toHaveLength(1);
    expect(result.films).toHaveLength(2);
    expect(result.series[0]).toMatchObject({
      title: "Andor",
      episodeCount: 2,
      backlogCount: 1,
      av1Count: 1,
    });
    expect(result.films.map((film) => film.title)).toEqual(["Arrival", "Dune: Part Two"]);
    expect(result.priorities.map((item) => item.id)).toEqual([20, 21, 11]);
  });

  it("keeps same-title series separate by upstream identity even when paths match", () => {
    const payload = createPayload();
    payload.items = [
      episode({ id: 1, seriesExternalId: "201", title: "Ghosts", path: "/tv/Ghosts/a.mkv" }),
      episode({ id: 2, seriesExternalId: "202", title: "Ghosts", path: "/tv/Ghosts/a.mkv" }),
    ];

    const result = buildLibraryViews(payload);

    expect(result.series).toHaveLength(2);
  });

  it("keeps a series grouped across renames and moved season folders", () => {
    const payload = createPayload();
    payload.items = [
      episode({
        id: 1,
        instanceId: "default",
        seriesExternalId: "300",
        title: "#LikeMe",
        path: "/tv/#LikeMe/Season 01/a.mkv",
        codecNormalized: "h265",
        codecRaw: "HEVC",
        status: "non-av1",
      }),
      episode({
        id: 2,
        instanceId: "default",
        seriesExternalId: "300",
        title: "Like Me",
        path: "/library/archive/#LikeMe/Specials/b.mkv",
      }),
    ];

    const result = buildLibraryViews(payload);

    expect(result.series).toHaveLength(1);
    expect(result.series[0]).toMatchObject({
      id: "series:v1:sonarr:default:300",
      title: "#LikeMe",
      episodeCount: 2,
      av1Count: 1,
      backlogCount: 1,
    });
  });

  it("separates identical upstream ids by instance and isolates legacy null identities", () => {
    const payload = createPayload();
    payload.items = [
      episode({ id: 1, instanceId: "primary", seriesExternalId: "10" }),
      episode({ id: 2, instanceId: "secondary", seriesExternalId: "10" }),
      episode({ id: 5, instanceId: "default", seriesExternalId: null, title: "Legacy" }),
      episode({ id: 6, instanceId: "default", seriesExternalId: null, title: "Legacy" }),
    ];

    const result = buildLibraryViews(payload);

    expect(result.series).toHaveLength(4);
    expect(result.series.map((series) => series.id)).toEqual(expect.arrayContaining([
      "series:v1:sonarr:primary:10",
      "series:v1:sonarr:secondary:10",
      "series:v1:sonarr:default:legacy-media-5",
      "series:v1:sonarr:default:legacy-media-6",
    ]));
  });
});
