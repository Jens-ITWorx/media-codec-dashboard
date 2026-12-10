import { describe, expect, it, vi } from "vitest";
import { createIntegrationStatusService, hostOf, IntegrationTestThrottledError, probeArr } from "../services/integrationStatusService";

describe("integration status service", () => {
  it("derives a human state from configuration, passive knowledge and the last explicit test", async () => {
    let clock = Date.parse("2026-10-23T10:00:00Z");
    const probe = vi.fn().mockResolvedValueOnce({ ok: false, detail: "Antwoord HTTP 502." }).mockResolvedValueOnce({ ok: true, detail: "Bereikbaar, versie 4.0.", version: "4.0" });
    const service = createIntegrationStatusService({ now: () => clock, minIntervalMs: 3_000, integrations: [
      { id: "sonarr-default", kind: "sonarr", label: "Sonarr", explanation: "x", configured: true, host: "sonarr:8989", passive: () => ({ state: "connected", lastSuccessAt: "2026-10-23T09:00:00.000Z" }), probe },
      { id: "ollama", kind: "ollama", label: "Ollama", explanation: "x", configured: false },
      { id: "tdarr", kind: "tdarr", label: "Tdarr", explanation: "x", configured: true, probe: async () => ({ ok: true, detail: "ok" }) },
    ] });
    expect(service.list().map((card) => [card.id, card.state, card.testable])).toEqual([["sonarr-default", "connected", true], ["ollama", "off", false], ["tdarr", "untested", true]]);

    const failed = await service.test("sonarr-default");
    expect(failed).toMatchObject({ state: "attention", detail: "Antwoord HTTP 502.", lastSuccessAt: "2026-10-23T09:00:00.000Z" });
    await expect(service.test("sonarr-default")).rejects.toBeInstanceOf(IntegrationTestThrottledError);
    clock += 3_000;
    const ok = await service.test("sonarr-default");
    expect(ok).toMatchObject({ state: "connected", lastTest: { ok: true, version: "4.0" }, lastSuccessAt: "2026-10-23T10:00:03.000Z" });
    expect(await service.test("does-not-exist")).toBeNull();
    // An unconfigured integration is never probed.
    expect((await service.test("ollama"))?.state).toBe("off");
  });

  it("turns a hanging probe into a readable timeout instead of waiting forever", async () => {
    vi.useFakeTimers();
    try {
      const service = createIntegrationStatusService({ timeoutMs: 8_000, integrations: [
        { id: "tdarr", kind: "tdarr", label: "Tdarr", explanation: "x", configured: true, probe: () => new Promise(() => undefined) },
      ] });
      const pending = service.test("tdarr");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await pending).toMatchObject({ state: "attention", lastTest: { ok: false, detail: "Geen antwoord binnen 8 s." } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks Sonarr/Radarr read-only and reports a rejected key without echoing it", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("http://sonarr.local:8989/api/v3/system/status");
      expect(init?.method ?? "GET").toBe("GET");
      return (init?.headers as Record<string, string>)["x-api-key"] === "good"
        ? new Response(JSON.stringify({ version: "4.0.9", appName: "Sonarr" }), { status: 200 })
        : new Response("", { status: 401 });
    });
    expect(await probeArr("http://sonarr.local:8989/", "good", fetchImpl)).toEqual({ ok: true, detail: "Bereikbaar, versie 4.0.9.", version: "4.0.9" });
    const rejected = await probeArr("http://sonarr.local:8989", "secret-wrong-key", fetchImpl);
    expect(rejected).toEqual({ ok: false, detail: "Bereikbaar, maar de API-sleutel wordt geweigerd." });
    expect(JSON.stringify(rejected)).not.toContain("secret-wrong-key");
    expect(hostOf("http://user:pass@172.16.20.5:8989/api?apikey=x")).toBe("172.16.20.5:8989");
    expect(hostOf(null)).toBeNull();
  });
});
