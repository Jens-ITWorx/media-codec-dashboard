import { explainRefusedRedirect } from "../integrations/redirectRefusal";

// One card per external integration: a human state (connected / attention / off /
// untested), the last successful activity, a plain explanation and an explicit,
// read-only connection test. Probes never write to the integration and never
// return credentials; details carry only hosts and versions.

export type IntegrationState = "connected" | "attention" | "off" | "untested";

export type IntegrationProbeResult = { ok: boolean; detail: string; version?: string | null };

export type IntegrationDefinition = {
  id: string;
  kind: "sonarr" | "radarr" | "tdarr" | "gpu" | "quality-audit" | "ollama";
  label: string;
  explanation: string;
  configured: boolean;
  host?: string | null;
  // Cheap, local knowledge (database, caches); never a network call.
  passive?: () => { state?: IntegrationState; lastSuccessAt?: string | null; detail?: string | null };
  probe?: () => Promise<IntegrationProbeResult>;
};

export type IntegrationTest = { ok: boolean; detail: string; version: string | null; latencyMs: number; checkedAt: string };

export type IntegrationCard = {
  id: string;
  kind: IntegrationDefinition["kind"];
  label: string;
  explanation: string;
  state: IntegrationState;
  lastSuccessAt: string | null;
  detail: string | null;
  host: string | null;
  testable: boolean;
  lastTest: IntegrationTest | null;
};

export class IntegrationTestThrottledError extends Error {
  override name = "IntegrationTestThrottledError";
}

export function createIntegrationStatusService(deps: {
  integrations: IntegrationDefinition[];
  timeoutMs?: number;
  minIntervalMs?: number;
  now?: () => number;
}) {
  const timeoutMs = deps.timeoutMs ?? 8_000;
  const minIntervalMs = deps.minIntervalMs ?? 3_000;
  const now = deps.now ?? Date.now;
  const lastTests = new Map<string, IntegrationTest>();
  const startedAt = new Map<string, number>();

  function card(definition: IntegrationDefinition): IntegrationCard {
    const passive = definition.passive?.() ?? {};
    const lastTest = lastTests.get(definition.id) ?? null;
    const state: IntegrationState = !definition.configured ? "off"
      : lastTest ? (lastTest.ok ? "connected" : "attention")
        : passive.state ?? "untested";
    const lastSuccessCandidates = [passive.lastSuccessAt ?? null, lastTest?.ok ? lastTest.checkedAt : null].filter((value): value is string => Boolean(value));
    return {
      id: definition.id,
      kind: definition.kind,
      label: definition.label,
      explanation: definition.explanation,
      state,
      lastSuccessAt: lastSuccessCandidates.sort().at(-1) ?? null,
      detail: lastTest && !lastTest.ok ? lastTest.detail : passive.detail ?? lastTest?.detail ?? null,
      host: definition.host ?? null,
      testable: definition.configured && Boolean(definition.probe),
      lastTest,
    };
  }

  return {
    list(): IntegrationCard[] {
      return deps.integrations.map(card);
    },
    async test(id: string): Promise<IntegrationCard | null> {
      const definition = deps.integrations.find((candidate) => candidate.id === id);
      if (!definition) return null;
      if (!definition.configured || !definition.probe) return card(definition);
      const previous = startedAt.get(id);
      if (previous !== undefined && now() - previous < minIntervalMs) throw new IntegrationTestThrottledError("Wacht even voor een nieuwe test van deze verbinding.");
      startedAt.set(id, now());
      const began = now();
      let result: IntegrationProbeResult;
      try {
        result = await Promise.race([
          definition.probe(),
          new Promise<IntegrationProbeResult>((resolve) => setTimeout(() => resolve({ ok: false, detail: `Geen antwoord binnen ${Math.round(timeoutMs / 1000)} s.` }), timeoutMs)),
        ]);
      } catch (error) {
        result = { ok: false, detail: error instanceof Error ? error.message : "Onbekende fout" };
      }
      lastTests.set(id, { ok: result.ok, detail: result.detail, version: result.version ?? null, latencyMs: Math.max(0, Math.round(now() - began)), checkedAt: new Date(now()).toISOString() });
      return card(definition);
    },
  };
}

export type IntegrationStatusService = ReturnType<typeof createIntegrationStatusService>;

// Read-only Sonarr/Radarr reachability check (v3 API system status).
export async function probeArr(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<IntegrationProbeResult> {
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/v3/system/status`, { headers: { "x-api-key": apiKey, accept: "application/json" }, redirect: "error" })
    .catch((error: unknown) => { throw explainRefusedRedirect(error, "Deze verbinding"); });
  if (response.status === 401 || response.status === 403) return { ok: false, detail: "Bereikbaar, maar de API-sleutel wordt geweigerd." };
  if (!response.ok) return { ok: false, detail: `Antwoord HTTP ${response.status}.` };
  const body = await response.json().catch(() => null) as { version?: unknown; appName?: unknown } | null;
  const version = typeof body?.version === "string" ? body.version : null;
  return { ok: true, detail: version ? `Bereikbaar, versie ${version}.` : "Bereikbaar.", version };
}

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).host; } catch { return null; }
}
