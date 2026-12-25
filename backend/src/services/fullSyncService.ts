import type { MediaRecordInput } from "../repositories/mediaRepository";
import type { SyncStateRecord } from "../repositories/syncStateRepository";
import { emptyAnswerWarning, type PruneSourceRecords } from "../sourceRecordPruning";

export type FullSyncClient = {
  listMedia: () => Promise<MediaRecordInput[]>;
  searchMedia?: (externalMediaId: string, instanceId?: string) => Promise<{ commandId: number | null }>;
  consumeWarnings?: () => string[];
  consumeSuccessfulInstances?: () => string[];
};

export type FullSyncServiceDeps = {
  sonarrClient: FullSyncClient;
  radarrClient: FullSyncClient;
  mediaRepository: {
    upsertMany: (records: MediaRecordInput[]) => number;
  };
  pruneSourceRecords: PruneSourceRecords;
  syncStateRepository: {
    get: () => SyncStateRecord | null;
    save: (record: SyncStateRecord) => void;
  };
  webhookEventRepository?: { finishInterrupted: (source: "sonarr" | "radarr", before: string, processedAt: string) => number };
  onMediaChanged?: () => void;
  now?: () => string;
};

export type FullSyncResult = {
  fetchedAt: string;
  importedCount: number;
  warnings: string[];
};

function defaultNow(): string {
  return new Date().toISOString();
}

export function createFullSyncService(deps: FullSyncServiceDeps) {
  const getNow = deps.now ?? defaultNow;

  return {
    async run(): Promise<FullSyncResult> {
      const startedAt = getNow();
      const currentState = deps.syncStateRepository.get();

      deps.syncStateRepository.save({
        id: 1,
        status: "running",
        lastFullSyncAt: currentState?.lastFullSyncAt ?? null,
        lastEventAt: currentState?.lastEventAt ?? null,
        lastSuccessfulUpdateAt: currentState?.lastSuccessfulUpdateAt ?? null,
        // Still the last known truth until this sync has read every source.
        lastError: currentState?.lastError ?? null,
      });

      const sources = [
        { name: "sonarr" as const, client: deps.sonarrClient },
        { name: "radarr" as const, client: deps.radarrClient },
      ];
      const settledResults = await Promise.allSettled(sources.map((source) => source.client.listMedia()));
      const warnings: string[] = [];
      let importedCount = 0;
      let changedRecords = 0;
      let successfulSourceCount = 0;

      for (const [index, result] of settledResults.entries()) {
        const source = sources[index];

        if (result.status === "rejected") {
          const message = result.reason instanceof Error ? result.reason.message : "Onbekende syncfout";
          warnings.push(`${source.name === "sonarr" ? "Sonarr" : "Radarr"}-sync mislukt: ${message}`);
          continue;
        }

        const warningsBefore = warnings.length;
        const successfulInstances = source.client.consumeSuccessfulInstances?.() ?? ["default"];
        warnings.push(...(source.client.consumeWarnings?.() ?? []).map((message) => `${source.name === "sonarr" ? "Sonarr" : "Radarr"}-sync onvolledig: ${message}`));

        try {
          changedRecords += deps.mediaRepository.upsertMany(result.value);
          let readInstances = 0;
          for (const instanceId of successfulInstances) {
            const { removed, kept } = deps.pruneSourceRecords(source.name, result.value.filter((record) => (record.instanceId ?? "default") === instanceId).map((record) => record.externalMediaId), instanceId);
            changedRecords += removed;
            if (kept > 0) warnings.push(`${source.name === "sonarr" ? "Sonarr" : "Radarr"}-sync onvolledig: ${emptyAnswerWarning(source.name, instanceId, kept)}`);
            else readInstances += 1;
          }
          importedCount += result.value.length;
          if (readInstances > 0) successfulSourceCount += 1;
          if (readInstances > 0 && warnings.length === warningsBefore) deps.webhookEventRepository?.finishInterrupted(source.name, startedAt, getNow());
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unknown persistence error";
          warnings.push(`${source.name === "sonarr" ? "Sonarr" : "Radarr"}-sync mislukt: ${message}`);
        }
      }

      const hadSuccessfulSource = successfulSourceCount > 0;
      const lastError = warnings.length > 0
        ? warnings.join(" | ")
        : hadSuccessfulSource
          ? null
          : "Volledige sync mislukt";

      deps.syncStateRepository.save({
        id: 1,
        status: lastError === null ? "idle" : "error",
        lastFullSyncAt: startedAt,
        lastEventAt: currentState?.lastEventAt ?? null,
        lastSuccessfulUpdateAt: hadSuccessfulSource ? startedAt : currentState?.lastSuccessfulUpdateAt ?? null,
        lastError,
      });

      if (!hadSuccessfulSource) {
        throw new Error(lastError ?? "Volledige sync mislukt");
      }
      if (changedRecords > 0) deps.onMediaChanged?.();

      return {
        fetchedAt: startedAt,
        importedCount,
        warnings,
      };
    },
  };
}
