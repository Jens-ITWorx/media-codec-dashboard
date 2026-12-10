import type { Config } from "./config";
import type { MediaRecordInput, MediaSource } from "./repositories/mediaRepository";
import type { FullSyncClient } from "./services/fullSyncService";

// One client over all configured Sonarr or Radarr instances. A failing instance
// becomes a warning as long as another instance answered; records carry the
// instance id so identities stay stable across instances.
export function createCompositeSourceClient(
  source: MediaSource,
  instances: Config["sonarrInstances"],
  factory: (options: { baseUrl: string; apiKey: string; timeoutMs?: number }) => FullSyncClient,
  deps: { readSecret: (path: string) => string; timeoutMs: number },
): FullSyncClient {
  const clients = instances.map((instance) => ({
    instance,
    client: factory({ baseUrl: instance.url, apiKey: deps.readSecret(instance.apiKeyFile), timeoutMs: deps.timeoutMs }),
  }));
  let warnings: string[] = [];
  let successfulInstances: string[] = [];
  return {
    async listMedia(): Promise<MediaRecordInput[]> {
      warnings = [];
      successfulInstances = [];
      const results = await Promise.allSettled(clients.map(async ({ client, instance }) => {
        const records = await client.listMedia();
        return {
          records: records.map((record) => ({ ...record, instanceId: instance.id })),
          warnings: client.consumeWarnings?.() ?? [],
        };
      }));
      const records: MediaRecordInput[] = [];
      results.forEach((result, index) => {
        const instance = clients[index].instance;
        const warningPrefix = `[${source}/${instance.id}] `;
        if (result.status === "fulfilled") {
          records.push(...result.value.records.map((record) => ({ ...record, instanceId: clients[index].instance.id })));
          warnings.push(...result.value.warnings.map((warning) => `${warningPrefix}${warning}`));
          if (result.value.warnings.length === 0) successfulInstances.push(clients[index].instance.id);
        } else {
          warnings.push(`${warningPrefix}${result.reason instanceof Error ? result.reason.message : "Unknown connector error"}`);
        }
      });
      if (!results.some((result) => result.status === "fulfilled")) throw new Error(warnings.join(" | ") || "All connector instances failed");
      return records;
    },
    consumeWarnings: () => { const current = warnings; warnings = []; return current; },
    consumeSuccessfulInstances: () => [...successfulInstances],
    async searchMedia(externalMediaId: string, instanceId = "default") {
      const target = clients.find(({ instance }) => instance.id === instanceId);
      if (!target?.client.searchMedia) throw new Error(`${source === "sonarr" ? "Sonarr" : "Radarr"}-instantie ${instanceId} ondersteunt geen zoekopdracht`);
      return target.client.searchMedia(externalMediaId, instanceId);
    },
  };
}
