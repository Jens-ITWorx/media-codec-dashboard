import { formatCount } from "./formatters";
import type { TdarrWorkspace } from "./types";

export type GpuStatus = { label: string; fps: number | null; state: "busy" | "idle" | "unknown" };

/**
 * The top bar's GPU line (Hybride v3): the frames per second Tdarr reports for its running GPU transcodes, summed. Only
 * what Tdarr reports now: an unreachable or stale read says "onbekend", never a remembered number.
 */
export function getGpuStatus(tdarr: TdarrWorkspace | null | undefined, stale: boolean): GpuStatus {
  if (!tdarr || !tdarr.reachable || stale) return { label: "GPU · onbekend", fps: null, state: "unknown" };
  const workers = (tdarr.nodes ?? []).flatMap((node) => node.active ?? []).filter((worker) => worker.type.toLowerCase().startsWith("transcodegpu"));
  const fps = workers.reduce((sum, worker) => sum + (worker.fps != null && Number.isFinite(worker.fps) && worker.fps > 0 ? worker.fps : 0), 0);
  if (workers.length === 0) return { label: "GPU · vrij", fps: null, state: "idle" };
  if (fps <= 0) return { label: "GPU · bezig", fps: null, state: "busy" };
  return { label: `GPU · ${formatCount(Math.round(fps))} fps`, fps, state: "busy" };
}
