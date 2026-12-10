import { afterEach, describe, expect, it, vi } from "vitest";
import { createTdarrClient } from "../integrations/tdarrClient";

afterEach(() => vi.unstubAllGlobals());

const device = {
  name: "RTX 4080 SUPER", utilization: 0, memory_used: 255, memory_total: 16376,
  temperature: 51, power_draw: 20, power_limit: 320, encoder_utilization: 0, decoder_utilization: 0,
};

async function telemetry(gpus: Record<string, unknown>) {
  vi.stubGlobal("WebSocket", class {
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ gpus }) })); }
    close() { /* No transport remains open in this fixture. */ }
  });
  const fetchImpl = vi.fn<typeof fetch>(async (url) => new Response(
    JSON.stringify(String(url).endsWith("/api/v2/get-nodes") ? {} : { array: [], totalCount: 0 }),
    { headers: { "content-type": "application/json" } },
  ));
  const client = createTdarrClient({ baseUrl: "http://tdarr.test", pathMappings: [], gpuTelemetryWsUrl: "ws://gpu.test", fetchImpl });
  return (await client.getRuntime!()).gpu;
}

describe("GPU monitor device availability", () => {
  it.each([undefined, "N/A"])("keeps a valid GPU available when fan speed is %s", async (fan_speed) => {
    const result = await telemetry({ "0": { ...device, fan_speed } });
    expect(result).toMatchObject({ available: true, error: null, devices: [{ name: device.name, fanSpeed: null }] });
    expect(result?.devices[0]?.memoryTotalMb).toBe(device.memory_total);
  });
  it("preserves a measured zero fan speed", async () => {
    expect(await telemetry({ "0": { ...device, fan_speed: 0 } })).toMatchObject({ available: true, devices: [{ fanSpeed: 0 }] });
  });
  it("still rejects a device missing required memory telemetry", async () => {
    expect(await telemetry({ "0": { ...device, memory_total: undefined, fan_speed: 0 } })).toMatchObject({ available: false, devices: [] });
  });
  it("still blocks when the monitor reports no devices", async () => {
    expect(await telemetry({})).toMatchObject({ available: false, devices: [] });
  });
});
