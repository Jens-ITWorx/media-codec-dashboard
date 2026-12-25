import type { TdarrConnection } from "../integrations/tdarrClient";

/**
 * One reading of the processing machine: how hard the GPU encoder worked, the GPU overall and the speed the running
 * conversions reported. `null` is an absent reading (no telemetry, no worker), never a zero.
 */
export type ProcessingSample = { at: string; encoder: number | null; gpu: number | null; fps: number | null; active: number };
export type ProcessingHistorySnapshot = { windowMinutes: number; samples: ProcessingSample[] };
export type ProcessingHistory = {
  record(input: { sampledAt: string; nodes: TdarrConnection["nodes"]; gpu: TdarrConnection["gpu"] | null }): void;
  snapshot(): ProcessingHistorySnapshot;
};

const WINDOW_MS = 60 * 60_000;
/** Readings closer together than this add nothing to a line over an hour; the page polls more often than this. */
const MIN_GAP_MS = 15_000;
const MAX_SAMPLES = Math.ceil(WINDOW_MS / MIN_GAP_MS) + 1;

const percent = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(100, value) : null;
const highest = (values: Array<number | null>): number | null => {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? Math.max(...known) : null;
};

/**
 * The last hour of readings, kept in memory only (observational; a restart starts a new hour). Fed by the background
 * Tdarr read and by every fresh runtime read of the operations page, so the line is there when a page opens.
 */
export function createProcessingHistory(now: () => number = Date.now): ProcessingHistory {
  let samples: Array<ProcessingSample & { time: number }> = [];
  const prune = () => {
    const from = now() - WINDOW_MS;
    samples = samples.filter(sample => sample.time >= from).slice(-MAX_SAMPLES);
  };
  return {
    record({ sampledAt, nodes, gpu }) {
      const time = Date.parse(sampledAt);
      if (!Number.isFinite(time) || time > now() + 5_000) return;
      const last = samples.at(-1);
      // Cached or reordered reads never go back in time, and a burst of polls is one reading.
      if (last && time < last.time + MIN_GAP_MS) return;
      const workers = (nodes ?? []).flatMap(node => node.active ?? []).filter(worker => !/healthcheck/i.test(worker.type ?? ""));
      const speeds = workers.map(worker => typeof worker.fps === "number" && Number.isFinite(worker.fps) && worker.fps >= 0 ? worker.fps : null);
      const known = speeds.filter((value): value is number => value !== null);
      const devices = gpu?.available ? gpu.devices ?? [] : [];
      samples.push({
        time,
        at: new Date(time).toISOString(),
        encoder: highest(devices.map(device => percent(device.encoderUtilization))),
        gpu: highest(devices.map(device => percent(device.utilization))),
        fps: known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) * 10) / 10 : null,
        active: workers.length,
      });
      prune();
    },
    snapshot() {
      prune();
      return { windowMinutes: WINDOW_MS / 60_000, samples: samples.map(({ time: _time, ...sample }) => sample) };
    },
  };
}
