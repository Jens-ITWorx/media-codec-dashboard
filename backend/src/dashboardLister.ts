import { createMediaRepository, type MediaSource } from "./repositories/mediaRepository";
import { createSyncStateRepository } from "./repositories/syncStateRepository";
import { createWebhookEventRepository } from "./repositories/webhookEventRepository";
import type { DashboardPayload, DashboardSourceOperations, DashboardSyncStatus, DashboardWebhookEvent, DashboardWebhookStatus } from "./routes/dashboard";
import { toProcessingDurationMs } from "./serverRuntimeSupport";

export function mapDashboardSyncStatus(input: {
  status: "error" | "idle" | "running";
  lastFullSyncAt: string | null;
  lastSuccessfulUpdateAt: string | null;
}): DashboardSyncStatus {
  if (
    input.status === "error" &&
    input.lastFullSyncAt !== null &&
    input.lastSuccessfulUpdateAt === input.lastFullSyncAt
  ) {
    return "degraded";
  }

  return input.status;
}

export function createDashboardLister(deps: {
  mediaRepository: ReturnType<typeof createMediaRepository>;
  syncStateRepository: ReturnType<typeof createSyncStateRepository>;
  webhookEventRepository: ReturnType<typeof createWebhookEventRepository>;
  frontendPollMs: number;
  fullResyncIntervalMs: number;
}): () => DashboardPayload {
  return () => {
    const items = deps.mediaRepository.listAll();
    const webhookEvents = deps.webhookEventRepository.listAll();
    const syncState = deps.syncStateRepository.get() ?? {
      id: 1,
      status: "idle" as const,
      lastFullSyncAt: null,
      lastEventAt: null,
      lastSuccessfulUpdateAt: null,
      lastError: null,
    };
    const summary = items.reduce(
      (accumulator, item) => {
        accumulator.total += 1;

        if (item.status === "av1") {
          accumulator.av1 += 1;
        } else if (item.status === "non-av1") {
          accumulator.nonAv1 += 1;
        } else {
          accumulator.unknown += 1;
        }

        return accumulator;
      },
      {
        total: 0,
        av1: 0,
        nonAv1: 0,
        unknown: 0,
      },
    );
    const warnings = syncState.lastError ? [syncState.lastError] : [];
    const trackedFilesBySource = items.reduce(
      (counts, item) => {
        counts[item.source] += 1;
        return counts;
      },
      { radarr: 0, sonarr: 0 },
    );
    const sortedWebhookEvents = [...webhookEvents]
      .sort((left, right) => {
        const receivedComparison = right.receivedAt.localeCompare(left.receivedAt);
        return receivedComparison !== 0 ? receivedComparison : right.id - left.id;
      });
    const recentWebhookEvents = sortedWebhookEvents.slice(0, 8);
    const mapWebhookStatusCount = (status: DashboardWebhookStatus) =>
      webhookEvents.filter((event) => event.status === status).length;
    const sourceOperations = (["radarr", "sonarr"] as MediaSource[]).reduce<
      Record<MediaSource, DashboardSourceOperations>
    >((accumulator, source) => {
      const sourceEvents = sortedWebhookEvents.filter((event) => event.source === source);
      const latestEvent = sourceEvents[0] ?? null;

      accumulator[source] = {
        trackedFiles: trackedFilesBySource[source],
        webhookTotal: webhookEvents.filter((event) => event.source === source).length,
        webhookPending: webhookEvents.filter((event) => event.source === source && event.status === "pending").length,
        webhookProcessed: webhookEvents.filter((event) => event.source === source && event.status === "processed").length,
        webhookFailed: webhookEvents.filter((event) => event.source === source && event.status === "failed").length,
        latestWebhookAt: latestEvent?.receivedAt ?? null,
        latestWebhookEventType: latestEvent?.eventType ?? null,
        latestWebhookStatus: latestEvent?.status ?? null,
      };

      return accumulator;
    }, {
      radarr: {
        trackedFiles: 0,
        webhookTotal: 0,
        webhookPending: 0,
        webhookProcessed: 0,
        webhookFailed: 0,
        latestWebhookAt: null,
        latestWebhookEventType: null,
        latestWebhookStatus: null,
      },
      sonarr: {
        trackedFiles: 0,
        webhookTotal: 0,
        webhookPending: 0,
        webhookProcessed: 0,
        webhookFailed: 0,
        latestWebhookAt: null,
        latestWebhookEventType: null,
        latestWebhookStatus: null,
      },
    });
    const recentOperations: DashboardWebhookEvent[] = recentWebhookEvents.map((event) => ({
      id: event.id,
      source: event.source,
      eventType: event.eventType,
      externalId: event.externalId,
      ...(event.mediaTitle ? { mediaTitle: event.mediaTitle } : {}),
      ...(event.mediaPath ? { mediaPath: event.mediaPath } : {}),
      receivedAt: event.receivedAt,
      processedAt: event.processedAt,
      processingDurationMs: toProcessingDurationMs(event.receivedAt, event.processedAt),
      status: event.status,
    }));

    return {
      summary,
      items,
      fetchedAt: syncState.lastSuccessfulUpdateAt,
      syncState: {
        status: mapDashboardSyncStatus(syncState),
        lastFullSyncAt: syncState.lastFullSyncAt,
        lastSuccessfulUpdateAt: syncState.lastSuccessfulUpdateAt,
        lastError: syncState.lastError,
      },
      operations: {
        runtime: {
          frontendPollMs: deps.frontendPollMs,
          fullResyncIntervalMs: deps.fullResyncIntervalMs,
          webhookPaths: {
            radarr: "/api/webhooks/radarr",
            sonarr: "/api/webhooks/sonarr",
          },
        },
        sources: sourceOperations,
        webhooks: {
          total: webhookEvents.length,
          pending: mapWebhookStatusCount("pending"),
          processed: mapWebhookStatusCount("processed"),
          failed: mapWebhookStatusCount("failed"),
          recent: recentOperations,
        },
      },
      warnings,
    };
  };
}
