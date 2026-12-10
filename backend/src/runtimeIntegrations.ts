import { readdir } from "node:fs/promises";
import { type Config } from "./config";
import { createIntegrationStatusService, hostOf, probeArr, type IntegrationDefinition } from "./services/integrationStatusService";
import type { DatabaseConnection } from "./db/connection";
import type { TdarrClient } from "./integrations/tdarrClient";

// Integration cards (UX roadmap 20): passive state from the database, plus an
// explicit read-only connection test per integration.
export function createRuntimeIntegrations({ database, config, readSecret, tdarrClient }: {
  database: DatabaseConnection;
  config: Config;
  readSecret: (path: string) => string;
  tdarrClient: TdarrClient | null;
}) {
  const lastSyncStatement = database.prepare(`SELECT status, completed_at AS completedAt, error FROM sync_runs WHERE status != 'running' ORDER BY id DESC LIMIT 1`);
  const lastGoodSyncStatement = database.prepare(`SELECT MAX(completed_at) AS at FROM sync_runs WHERE status IN ('succeeded', 'degraded')`);
  const lastWebhookStatement = database.prepare(`SELECT MAX(received_at) AS at FROM webhook_events WHERE source = ? AND status = 'processed'`);
  const lastScanStatement = database.prepare(`SELECT MAX(imported_at) AS at FROM quality_scan_runs`);
  const arrIntegration = (kind: "sonarr" | "radarr", instance: Config["sonarrInstances"][number]): IntegrationDefinition => ({
    id: `${kind}-${instance.id}`,
    kind,
    // "Sonarr · Sonarr" says nothing extra; only a distinct instance label is shown.
    label: instance.label.trim().toLowerCase() === kind ? (kind === "sonarr" ? "Sonarr" : "Radarr") : `${kind === "sonarr" ? "Sonarr" : "Radarr"} · ${instance.label}`,
    explanation: kind === "sonarr" ? "Levert de series en afleveringen; het dashboard leest alleen." : "Levert de films; het dashboard leest alleen.",
    configured: true,
    host: hostOf(instance.url),
    passive: () => {
      const last = lastSyncStatement.get() as { status: string; completedAt: string | null; error: string | null } | undefined;
      const good = (lastGoodSyncStatement.get() as { at: string | null }).at;
      const webhook = (lastWebhookStatement.get(kind) as { at: string | null }).at;
      const lastSuccessAt = [good, webhook].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      if (!last) return { state: "untested", lastSuccessAt };
      return last.status === "failed"
        ? { state: "attention", lastSuccessAt, detail: "De laatste volledige synchronisatie mislukte." }
        : { state: "connected", lastSuccessAt };
    },
    probe: () => probeArr(instance.url, readSecret(instance.apiKeyFile)),
  });
  return createIntegrationStatusService({ integrations: [
    ...config.sonarrInstances.map((instance) => arrIntegration("sonarr", instance)),
    ...config.radarrInstances.map((instance) => arrIntegration("radarr", instance)),
    {
      id: "tdarr", kind: "tdarr", label: "Tdarr", configured: Boolean(tdarrClient), host: hostOf(config.tdarrUrl),
      explanation: "Voert de omzettingen uit; het dashboard biedt alleen goedgekeurde bestanden aan.",
      probe: tdarrClient ? async () => {
        const connection = await tdarrClient.checkConnection();
        return connection.reachable
          ? { ok: true, detail: connection.version ? `Bereikbaar, versie ${connection.version}.` : "Bereikbaar.", version: connection.version }
          : { ok: false, detail: connection.error ?? "Niet bereikbaar." };
      } : undefined,
    },
    {
      id: "gpu", kind: "gpu", label: "GPU-telemetrie", configured: Boolean(tdarrClient?.getRuntime && config.gpuTelemetryWsUrl), host: hostOf(config.gpuTelemetryWsUrl),
      explanation: "Toont belasting en temperatuur van de encoder-GPU; alleen lezen.",
      probe: tdarrClient?.getRuntime ? async () => {
        const gpu = (await tdarrClient.getRuntime!()).gpu;
        if (!gpu) return { ok: false, detail: "Tdarr meldt geen GPU-telemetrie." };
        return gpu.available
          ? { ok: true, detail: `${gpu.devices.length} GPU('s) gemeld${gpu.updatedAt ? `, laatste meting ${gpu.updatedAt}` : ""}.` }
          : { ok: false, detail: gpu.error ?? "Geen actuele GPU-meting." };
      } : undefined,
    },
    {
      id: "quality-audit", kind: "quality-audit", label: "Kwaliteitsaudit", configured: true, host: null,
      explanation: "De periodieke bronanalyse waarop de kwaliteitsbesluiten rusten.",
      passive: () => {
        const at = (lastScanStatement.get() as { at: string | null }).at;
        const fresh = at !== null && Date.now() - Date.parse(at) < 26 * 60 * 60 * 1000;
        return { state: at === null ? "untested" : fresh ? "connected" : "attention", lastSuccessAt: at, detail: at !== null && !fresh ? "Het laatste auditrapport is ouder dan een dag." : null };
      },
      probe: async () => {
        const entries = await readdir(config.qualityRuntimeDir);
        return { ok: true, detail: `Auditmap leesbaar (${entries.length} bestanden).` };
      },
    },
    {
      id: "ollama", kind: "ollama", label: "Ollama", configured: Boolean(config.ollamaUrl), host: hostOf(config.ollamaUrl),
      explanation: "Optionele AI-toelichting bij kwaliteitsrapporten; geen besluitvorming.",
      probe: config.ollamaUrl ? async () => {
        const response = await fetch(`${config.ollamaUrl!.replace(/\/$/, "")}/api/tags`, { redirect: "error" });
        if (!response.ok) return { ok: false, detail: `Antwoord HTTP ${response.status}.` };
        const body = await response.json().catch(() => null) as { models?: unknown[] } | null;
        return { ok: true, detail: `Bereikbaar, ${Array.isArray(body?.models) ? body.models.length : 0} model(len).` };
      } : undefined,
    },
  ] });
}
