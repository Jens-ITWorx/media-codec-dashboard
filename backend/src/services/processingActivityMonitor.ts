import { createHash } from "node:crypto";
import type { TdarrConnection } from "../integrations/tdarrClient";

export type ActivityWarning = { id: string; title: string; message: string; severity: "warning"; workerId: string; nodeId: string; file: string; phase: string; observedSince: string; checkedAt: string; href: "/processing" };
type Observation = { identity: string; lastAt: number; unchangedSince: number; samples: number; progress: number | null; output: number | null };
const MAX_GAP_MS = 120_000;
const phaseOf = (stage: string | null) => {
  if (!stage) return null;
  if (/adaptive|quality.*probe|sample.*encod/i.test(stage)) return { label: "proefencodes", threshold: 30 * 60_000 };
  if (/validate|validation|report.*quality|verify/i.test(stage)) return { label: "eindcontrole", threshold: 15 * 60_000 };
  if (/execute|ffmpeg.*command/i.test(stage)) return { label: "definitieve encode", threshold: 30 * 60_000 };
  if (/probe|analyse|analyze/i.test(stage)) return { label: "bronanalyse", threshold: 15 * 60_000 };
  return null;
};
const numberOrNull = (value: number | null) => value !== null && Number.isFinite(value) && value >= 0 ? value : null;

/** Observational only. A process restart or missing runtime sample starts a new evidence window. */
export function createProcessingActivityMonitor(now: () => number = Date.now) {
  let previous = new Map<string, Observation>();
  let lastSampleAt: number | null = null;
  return {
    observe(input: { sampledAt: string; available: boolean; nodes: TdarrConnection["nodes"] }): ActivityWarning[] {
      const at = Date.parse(input.sampledAt);
      const age = now() - at;
      if (!input.available || !Number.isFinite(at) || age < 0 || age > MAX_GAP_MS) {
        previous.clear(); lastSampleAt = null; return [];
      }
      // Cached/reordered responses cannot advance the observation window.
      if (lastSampleAt !== null && at <= lastSampleAt) return [];
      lastSampleAt = at;
      const next = new Map<string, Observation>();
      const warnings: ActivityWarning[] = [];
      const workers = input.nodes.flatMap(node => (node.active ?? []).map(worker => ({ node, worker, key: JSON.stringify([node.id, worker.id]) })));
      const counts = new Map<string, number>();
      for (const { key } of workers) counts.set(key, (counts.get(key) ?? 0) + 1);
      for (const { node, worker, key } of workers) {
        const phase = phaseOf(worker.stage);
        const startedAt = worker.startedAt ? Date.parse(worker.startedAt) : NaN;
        if (counts.get(key) !== 1 || node.paused || /healthcheck/i.test(worker.type) || !phase || !worker.file
          || !Number.isFinite(startedAt) || startedAt > at || !(worker.sourceSizeBytes != null && worker.sourceSizeBytes > 0)) continue;
        const progress = numberOrNull(worker.progress);
        const output = numberOrNull(worker.outputSizeBytes);
        // Null FPS is absent evidence, never evidence of zero activity.
        if (worker.fps !== 0 || (progress === null && output === null)) continue;
        const identity = JSON.stringify([worker.file, worker.startedAt, worker.sourceSizeBytes, worker.type, worker.stage]);
        const old = previous.get(key);
        const continuous = old?.identity === identity && at - old.lastAt <= MAX_GAP_MS
          && progress === old.progress && output === old.output;
        const observation: Observation = { identity, lastAt: at, unchangedSince: continuous ? old.unchangedSince : at,
          samples: continuous ? old.samples + 1 : 1, progress, output };
        next.set(key, observation);
        if (observation.samples < 3 || at - observation.unchangedSince < phase.threshold) continue;
        warnings.push({ id: `activity:${createHash("sha256").update(`${key}:${identity}`).digest("hex").slice(0, 20)}`,
          severity: "warning", title: "Controleer ontbrekende voortgang", workerId: worker.id, nodeId: node.id,
          file: worker.file, phase: phase.label, observedSince: new Date(observation.unchangedSince).toISOString(), checkedAt: input.sampledAt, href: "/processing",
          message: `${node.name}: tijdens ${phase.label} is in opeenvolgende verse metingen minstens ${phase.threshold / 60_000} minuten geen voortgang waargenomen en is de gemelde snelheid 0 fps. Dit bewijst geen vastgelopen taak; controleer de worker en het taaklog.` });
      }
      previous = next;
      return warnings;
    },
  };
}
