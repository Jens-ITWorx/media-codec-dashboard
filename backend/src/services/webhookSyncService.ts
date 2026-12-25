import type { MediaRecordInput, MediaSource } from "../repositories/mediaRepository";
import type { SyncStateRecord } from "../repositories/syncStateRepository";
import { emptyAnswerWarning, type PruneSourceRecords, type SourceDeletion } from "../sourceRecordPruning";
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
  pruneSourceRecords: PruneSourceRecords;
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

/**
 * The titles a webhook reports as deleted, so that a source with nothing left can be told from one that lost sight of
 * its files. A file that is only missing from disk was not deleted by anyone.
 */
function getDeletion(source: MediaSource, eventType: string, payload: WebhookPayload, externalIds: string[]): SourceDeletion | null {
  if (payload.deleteReason === "missingFromDisk") return null;
  if (source === "sonarr" && eventType === "SeriesDelete") {
    const id = nestedRecord(payload.series)?.id;
    return typeof id === "number" || typeof id === "string" ? { externalMediaIds: [], seriesExternalId: String(id) } : null;
  }
  const deletes = source === "sonarr" ? eventType === "EpisodeFileDelete" : eventType === "MovieDelete" || eventType === "MovieFileDelete";
  return deletes ? { externalMediaIds: externalIds, seriesExternalId: null } : null;
}

/**
 * The stored sync state has one line for all errors. A webhook starts its error with the name of its source, so that the
 * next good webhook of that source takes exactly that part away. The rest was written by a full sync, which read both
 * sources, and stays until a full sync replaces the whole line.
 */
type StandingErrors = { fullSync: string | null } & Record<MediaSource, string | null>;
const WEBHOOK_LABELS: Record<MediaSource, string> = { sonarr: "Sonarr-webhook: ", radarr: "Radarr-webhook: " };

function readErrors(lastError: string | null): StandingErrors {
  const errors: StandingErrors = { fullSync: null, sonarr: null, radarr: null };
  for (const part of lastError?.split(/ \| (?=(?:Sonarr|Radarr)-webhook: )/) ?? []) {
    if (part.startsWith(WEBHOOK_LABELS.sonarr)) errors.sonarr = part;
    else if (part.startsWith(WEBHOOK_LABELS.radarr)) errors.radarr = part;
    else errors.fullSync = part;
  }
  return errors;
}

function toState(
  currentState: SyncStateRecord | null,
  receivedAt: string,
  errors: StandingErrors,
  outcome: { running?: boolean; updatedAt?: string } = {},
): SyncStateRecord {
  const lastError = [errors.fullSync, errors.sonarr, errors.radarr].filter((error) => error !== null).join(" | ") || null;
  return {
    id: 1,
    status: outcome.running ? "running" : lastError === null ? "idle" : "error",
    lastFullSyncAt: currentState?.lastFullSyncAt ?? null,
    lastEventAt: receivedAt,
    // While another source still fails, the library as a whole is no fresher than it was.
    lastSuccessfulUpdateAt: (lastError === null ? outcome.updatedAt : undefined) ?? currentState?.lastSuccessfulUpdateAt ?? null,
    lastError,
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

    const standing = readErrors(currentState?.lastError ?? null);

    deps.syncStateRepository.save(toState(currentState, receivedAt, standing, { running: true }));

    try {
      if (isTestEvent(eventType)) {
        const processedAt = getNow();

        deps.webhookEventRepository.updateProcessingState(event.id, {
          processedAt,
          status: "processed",
        });
        // A test reads nothing from the source: it neither updates the library nor solves an error.
        deps.syncStateRepository.save(toState(currentState, receivedAt, standing));
        return;
      }

      const client = source === "sonarr" ? deps.sonarrClient : deps.radarrClient;
      const allRecords = await client.listMedia();

      let changedRecords = allRecords.length > 0
        ? deps.mediaRepository.upsertMany(allRecords)
        : 0;
      const instances = client.consumeSuccessfulInstances?.() ?? ["default"];
      const deletion = getDeletion(source, eventType, normalizedPayload, externalIds);
      const warnings: string[] = [];
      for (const instanceId of instances) {
        const { removed, kept } = deps.pruneSourceRecords(
          source,
          allRecords.filter((record) => (record.instanceId ?? "default") === instanceId).map((record) => record.externalMediaId),
          instanceId,
          deletion,
        );
        changedRecords += removed;
        if (kept > 0) warnings.push(emptyAnswerWarning(source, instanceId, kept));
      }
      if (changedRecords > 0) deps.onMediaChanged?.();
      warnings.push(...client.consumeWarnings?.() ?? []);
      if (warnings.length > 0) throw new Error(warnings.join(" | "));

      const processedAt = getNow();
      deps.webhookEventRepository.updateProcessingState(event.id, {
        processedAt,
        status: "processed",
      });
      deps.syncStateRepository.save(toState(currentState, receivedAt, { ...standing, [source]: null }, { updatedAt: processedAt }));
    } catch (error) {
      const processedAt = getNow();
      const message = error instanceof Error ? error.message : "Unknown webhook sync error";

      deps.webhookEventRepository.updateProcessingState(event.id, {
        processedAt,
        status: "failed",
      });
      deps.syncStateRepository.save(toState(currentState, receivedAt, { ...standing, [source]: `${WEBHOOK_LABELS[source]}${message}` }));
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
