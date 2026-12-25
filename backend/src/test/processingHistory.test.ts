import { describe, expect, it } from "vitest";

import { createProcessingHistory } from "../services/processingHistory";

const worker = (fps: number | null, type = "transcodegpu") => ({ id: `w-${type}`, type, file: "/media/a.mkv", progress: 10, fps, eta: null, stage: "Execute", startedAt: null, sourceSizeBytes: 1, outputSizeBytes: 1 });
const node = (active: ReturnType<typeof worker>[]) => ({ id: "n", name: "Node", paused: false, workers: 1, activeWorkers: active.length, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active });
const gpu = (encoderUtilization: number, utilization = 50) => ({ configured: true, available: true, updatedAt: null, error: null,
  devices: [{ id: "0", name: "GPU", utilization, memoryUsedMb: 1, memoryTotalMb: 2, temperatureC: 40, powerDrawW: 50, powerLimitW: 300, encoderUtilization, decoderUtilization: 0, fanSpeed: 0 }] });

describe("processing history", () => {
  it("keeps one reading per 15 s, sums the speed of conversions and skips health checks", () => {
    let now = Date.parse("2026-12-19T10:00:00Z");
    const history = createProcessingHistory(() => now);
    history.record({ sampledAt: new Date(now).toISOString(), nodes: [node([worker(120), worker(30, "healthcheckcpu")])], gpu: gpu(64) });
    now += 5_000;
    history.record({ sampledAt: new Date(now).toISOString(), nodes: [node([worker(999)])], gpu: gpu(99) });
    now += 15_000;
    history.record({ sampledAt: new Date(now).toISOString(), nodes: [node([])], gpu: { configured: true, available: false, updatedAt: null, devices: [], error: "x" } });
    expect(history.snapshot()).toEqual({ windowMinutes: 60, samples: [
      { at: "2026-12-19T10:00:00.000Z", encoder: 64, gpu: 50, fps: 120, active: 1 },
      // No worker and no telemetry: absent readings, never zeros.
      { at: "2026-12-19T10:00:20.000Z", encoder: null, gpu: null, fps: null, active: 0 },
    ] });
  });

  it("forgets readings older than an hour and never goes back in time", () => {
    let now = Date.parse("2026-12-19T10:00:00Z");
    const history = createProcessingHistory(() => now);
    history.record({ sampledAt: new Date(now).toISOString(), nodes: [], gpu: gpu(10) });
    history.record({ sampledAt: new Date(now - 60_000).toISOString(), nodes: [], gpu: gpu(20) });
    expect(history.snapshot().samples.map(sample => sample.encoder)).toEqual([10]);
    now += 61 * 60_000;
    history.record({ sampledAt: new Date(now).toISOString(), nodes: [], gpu: gpu(30) });
    expect(history.snapshot().samples.map(sample => sample.encoder)).toEqual([30]);
  });
});
