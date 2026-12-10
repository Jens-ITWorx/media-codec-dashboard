import type { MediaRecordInput, MediaSource } from "../repositories/mediaRepository";
import type { SyncStateRecord } from "../repositories/syncStateRepository";
import {
  createCoalescingWorkQueue,
  type SyncCoordinator,
} from "./scheduler";

type WebhookPayload = Record<string, unknown>;

type WebhookSyncClient = {
  listMedia: () => Promise<MediaRecordInput[]>;
  consumeSuccessfulInstances?: () => string[];
  consumeWarnings?: () => string[];
};

export type WebhookSyncServiceDeps = {
  sonarrClient: WebhookSyncClient;
  radarrClient: WebhookSyncClient;
  mediaRepository: {
    upsertMany: (records: MediaRecordInput[]) => number;
  };
  pruneSourceRecords: (source: MediaSource, retainedExternalIds: string[], instanceId?: string) => number;
  syncStateRepository: {
    get: () => SyncStateRecord | null;
    save: (record: SyncStateRecord) => void;
  };
  webhookEventRepository: {
    record: (input: {
      source: MediaSource;
      eventType: string;
      externalId: string;
      mediaTitle?: string | null;
      mediaPath?: string | null;
      receivedAt: string;
      processedAt: string | null;
      status: "failed" | "pending" | "processed";
    }) => { id: number };
    updateProcessingState: (
      id: number,
      update: {
        processedAt: string | null;
        status: "failed" | "processed";
      },
    ) => void;
  };
  onMediaChanged?: () => void;
  now?: () => string;
};

function defaultNow(): string {
  return new Date().toISOString();
}

function asRecord(payload: unknown): WebhookPayload {
  return typeof payload === "object" && payload !== null ? (payload as WebhookPayload) : {};
}

function getEventType(payload: WebhookPayload): string {
  const value = payload.eventType;
  return typeof value === "string" && value.trim() ? value.trim() : "unknown";
}

function isTestEvent(eventType: string): boolean {
  return eventType === "Test";
}

export function isTestWebhookPayload(payload: unknown): boolean {
  return isTestEvent(getEventType(asRecord(payload)));
}

function getNestedNumericIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }

    const id = (item as Record<string, unknown>).id;
    return typeof id === "number" || typeof id === "string" ? [String(id)] : [];
  });
}

function getExternalIds(source: MediaSource, payload: WebhookPayload): string[] {
  if (source === "radarr") {
    const movie = payload.movie;

    if (typeof movie === "object" && movie !== null) {
      const id = (movie as Record<string, unknown>).id;

      if (typeof id === "number" || typeof id === "string") {
        return [String(id)];
      }
    }

    return [];
  }

  const episodeIds = getNestedNumericIds(payload.episodes);

  if (episodeIds.length > 0) {
    return [...new Set(episodeIds)];
  }

  return [];
}

function getEventExternalId(source: MediaSource, payload: WebhookPayload, externalIds: string[]): string {
  if (externalIds.length > 0) {
    return externalIds.join(",");
  }

  if (source === "sonarr") {
    const series = payload.series;

    if (typeof series === "object" && series !== null) {
      const id = (series as Record<string, unknown>).id;

      if (typeof id === "number" || typeof id === "string") {
        return `series:${String(id)}`;
      }
    }
  }

  if (source === "radarr") {
    const movie = payload.movie;

    if (typeof movie === "object" && movie !== null) {
      const id = (movie as Record<string, unknown>).id;

      if (typeof id === "number" || typeof id === "string") {
        return `movie:${String(id)}`;
      }
    }
  }

  return "source-scope";
}

function nestedRecord(value: unknown): WebhookPayload | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as WebhookPayload : null;
}

function textField(record: WebhookPayload | null, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function firstRecord(value: unknown): WebhookPayload | null {
  if (!Array.isArray(value)) return null;
  return value.map(nestedRecord).find((item): item is WebhookPayload => item !== null) ?? null;
}

export function getWebhookMediaContext(source: MediaSource, payload: unknown): { mediaTitle: string | null; mediaPath: string | null } {
  const root = asRecord(payload);
  const series = nestedRecord(root.series);
  const movie = nestedRecord(root.movie);
  const directFile = nestedRecord(source === "sonarr" ? root.episodeFile : root.movieFile);
  const renamedFile = firstRecord(source === "sonarr" ? root.renamedEpisodeFiles : root.renamedMovieFiles);
  const importedFile = directFile ?? renamedFile ?? nestedRecord(root.file);
  const mediaPath = textField(importedFile, "path", "newPath", "relativePath")
    ?? textField(source === "sonarr" ? series : movie, "path", "folderPath");
  const episode = firstRecord(root.episodes);
  const primaryTitle = textField(source === "sonarr" ? series : movie, "title");
  const secondaryTitle = source === "sonarr" ? textField(episode, "title") : null;
  const mediaTitle = [primaryTitle, secondaryTitle].filter(Boolean).join(" · ") || null;
  return { mediaTitle, mediaPath };
}

function toPendingState(
  currentState: SyncStateRecord | null,
  receivedAt: string,
): SyncStateRecord {
  return {
    id: 1,
    status: "running",
    lastFullSyncAt: currentState?.lastFullSyncAt ?? null,
    lastEventAt: receivedAt,
    lastSuccessfulUpdateAt: currentState?.lastSuccessfulUpdateAt ?? null,
    lastError: null,
  };
}

function toCompletedState(
  currentState: SyncStateRecord | null,
  receivedAt: string,
  processedAt: string,
): SyncStateRecord {
  return {
    id: 1,
    status: "idle",
    lastFullSyncAt: currentState?.lastFullSyncAt ?? null,
    lastEventAt: receivedAt,
    lastSuccessfulUpdateAt: processedAt,
    lastError: null,
  };
}

function toFailedState(
  currentState: SyncStateRecord | null,
  receivedAt: string,
  message: string,
): SyncStateRecord {
  return {
    id: 1,
    status: "error",
    lastFullSyncAt: currentState?.lastFullSyncAt ?? null,
    lastEventAt: receivedAt,
    lastSuccessfulUpdateAt: currentState?.lastSuccessfulUpdateAt ?? null,
    lastError: message,
  };
}

export function createWebhookSyncService(deps: WebhookSyncServiceDeps) {
  const getNow = deps.now ?? defaultNow;

  async function handleWebhook(source: MediaSource, payload: unknown): Promise<void> {
    const currentState = deps.syncStateRepository.get();
    const normalizedPayload = asRecord(payload);
    const receivedAt = getNow();
    const eventType = getEventType(normalizedPayload);
    const externalIds = getExternalIds(source, normalizedPayload);
    const externalId = getEventExternalId(source, normalizedPayload, externalIds);
    const mediaContext = getWebhookMediaContext(source, normalizedPayload);
    const event = deps.webhookEventRepository.record({
      source,
      eventType,
      externalId,
      ...mediaContext,
      receivedAt,
      processedAt: null,
      status: "pending",
    });

    deps.syncStateRepository.save(toPendingState(currentState, receivedAt));

    try {
      if (isTestEvent(eventType)) {
        const processedAt = getNow();

        deps.webhookEventRepository.updateProcessingState(event.id, {
          processedAt,
          status: "processed",
        });
        deps.syncStateRepository.save(toCompletedState(currentState, receivedAt, processedAt));
        return;
      }

      const client = source === "sonarr" ? deps.sonarrClient : deps.radarrClient;
      const allRecords = await client.listMedia();

      let changedRecords = allRecords.length > 0
        ? deps.mediaRepository.upsertMany(allRecords)
        : 0;
      const instances = client.consumeSuccessfulInstances?.() ?? ["default"];
      for (const instanceId of instances) {
        changedRecords += deps.pruneSourceRecords(
          source,
          allRecords.filter((record) => (record.instanceId ?? "default") === instanceId).map((record) => record.externalMediaId),
          instanceId,
        );
      }
      if (changedRecords > 0) deps.onMediaChanged?.();
      const connectorWarnings = client.consumeWarnings?.() ?? [];
      if (connectorWarnings.length > 0) throw new Error(connectorWarnings.join(" | "));

      const processedAt = getNow();
      deps.webhookEventRepository.updateProcessingState(event.id, {
        processedAt,
        status: "processed",
      });
      deps.syncStateRepository.save(toCompletedState(currentState, receivedAt, processedAt));
    } catch (error) {
      const processedAt = getNow();
      const message = error instanceof Error ? error.message : "Unknown webhook sync error";

      deps.webhookEventRepository.updateProcessingState(event.id, {
        processedAt,
        status: "failed",
      });
      deps.syncStateRepository.save(toFailedState(currentState, receivedAt, message));
      throw error;
    }
  }

  return {
    handleRadarrWebhook(payload: unknown): Promise<void> {
      return handleWebhook("radarr", payload);
    },

    handleSonarrWebhook(payload: unknown): Promise<void> {
      return handleWebhook("sonarr", payload);
    },
  };
}

export type WebhookSyncDispatcherDeps = {
  coordinator: SyncCoordinator;
  service: ReturnType<typeof createWebhookSyncService>;
  maxPendingTestEvents?: number;
  onError?: (source: MediaSource, error: unknown) => void;
};

export type WebhookSyncDispatcher = {
  dispatch: (source: MediaSource, payload: unknown) => boolean;
  stopAccepting: () => void;
};

/**
 * Test events remain individual audit events, while natural webhook bursts are
 * collapsed to one current and one latest pending source refresh. A source
 * refresh reconciles every configured instance for that source, so source is
 * the smallest correct bounded key for the current webhook contract.
 */
export function createWebhookSyncDispatcher(
  deps: WebhookSyncDispatcherDeps,
): WebhookSyncDispatcher {
  const maxPendingTestEvents = deps.maxPendingTestEvents ?? 8;

  if (!Number.isInteger(maxPendingTestEvents) || maxPendingTestEvents <= 0) {
    throw new Error("Webhook Test event cap must be a positive integer");
  }

  let accepting = true;
  let pendingTestEvents = 0;
  const naturalWebhookQueue = createCoalescingWorkQueue<MediaSource>({
    coordinator: deps.coordinator,
    maxKeys: 2,
  });

  function reportError(source: MediaSource, error: unknown): void {
    try {
      deps.onError?.(source, error);
    } catch {
      // Observability hooks must not interrupt a queued source reconciliation.
    }
  }

  async function execute(source: MediaSource, payload: unknown): Promise<void> {
    try {
      if (source === "sonarr") {
        await deps.service.handleSonarrWebhook(payload);
      } else {
        await deps.service.handleRadarrWebhook(payload);
      }
    } catch (error) {
      reportError(source, error);
    }
  }

  return {
    dispatch(source, payload) {
      if (!accepting) {
        return false;
      }

      if (isTestWebhookPayload(payload)) {
        if (pendingTestEvents >= maxPendingTestEvents) {
          return false;
        }

        pendingTestEvents += 1;
        let started = false;
        void deps.coordinator
          .runExclusive(async () => {
            started = true;
            try {
              await execute(source, payload);
            } finally {
              pendingTestEvents -= 1;
            }
          })
          .catch((error) => {
            if (!started) {
              pendingTestEvents -= 1;
            }
            reportError(source, error);
          });
        return true;
      }

      return naturalWebhookQueue.enqueue(source, () => execute(source, payload));
    },

    stopAccepting() {
      accepting = false;
      naturalWebhookQueue.stopAccepting();
    },
  };
}
