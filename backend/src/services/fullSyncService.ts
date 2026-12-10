import type { MediaSource, MediaRecordInput } from "../repositories/mediaRepository";
import type { SyncStateRecord } from "../repositories/syncStateRepository";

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
  pruneSourceRecords: (source: MediaSource, retainedExternalIds: string[], instanceId?: string) => number;
  syncStateRepository: {
    get: () => SyncStateRecord | null;
    save: (record: SyncStateRecord) => void;
  };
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
        lastError: null,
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

        const successfulInstances = source.client.consumeSuccessfulInstances?.() ?? ["default"];
        warnings.push(...(source.client.consumeWarnings?.() ?? []).map((message) => `${source.name === "sonarr" ? "Sonarr" : "Radarr"}-sync onvolledig: ${message}`));

        try {
          changedRecords += deps.mediaRepository.upsertMany(result.value);
          for (const instanceId of successfulInstances) {
            changedRecords += deps.pruneSourceRecords(source.name, result.value.filter((record) => (record.instanceId ?? "default") === instanceId).map((record) => record.externalMediaId), instanceId);
          }
          importedCount += result.value.length;
          if (successfulInstances.length > 0) successfulSourceCount += 1;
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
