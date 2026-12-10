import { formatCount } from "./formatters";
import type { TdarrWorkspace } from "./types";

type NamedNode = { id: string; name?: string | null };

/** Tdarr ships "Node Name" as its default: that placeholder (or an empty name) is not a name. */
const isPlaceholderNodeName = (name: string | null | undefined): boolean => !name?.trim() || name.trim().toLowerCase() === "node name";

/** The name of a node, or its stable id when Tdarr only reports its default placeholder. */
export function tdarrNodeName(node: NamedNode): string {
  return isPlaceholderNodeName(node.name) ? node.id : node.name!.trim();
}

/** How a node is shown on its own: its name, or "Tdarr-node <id>" when it has none. */
export function tdarrNodeLabel(node: NamedNode): string {
  const name = tdarrNodeName(node);
  return name === node.id ? `Tdarr-node ${node.id}` : name;
}

/** A node name that arrives without its id (a reported problem): the placeholder is dropped, never shown as a name. */
export function tdarrReportedNodeName(name: string | null | undefined): string | null {
  return isPlaceholderNodeName(name) ? null : name!.trim();
}

export type TdarrLiveCounts = {
  reachable: boolean;
  queued: number | null;
  processing: number | null;
  transcoding: number | null;
  healthChecking: number | null;
};

/**
 * A queue payload is evidence only when the connector was reachable for the
 * same snapshot. An empty fallback array must never turn an unavailable
 * connector into a known-empty queue.
 */
export function getTdarrLiveCounts(
  tdarr: TdarrWorkspace | null | undefined,
): TdarrLiveCounts {
  if (tdarr?.reachable !== true) {
    return { reachable: false, queued: null, processing: null, transcoding: null, healthChecking: null };
  }

  const queue = tdarr.queue ?? [];
  const nodes = tdarr.nodes ?? [];
  const activeWorkers = nodes.reduce((total, node) => total + Math.max(0, node.activeWorkers ?? 0), 0);
  const activeJobs = nodes.flatMap((node) => node.active ?? []);
  // Worker counts include healthchecks. An incomplete active-job list cannot
  // prove how many actual conversions are running.
  const jobsIdentified = tdarr.nodes != null && activeWorkers === activeJobs.length
    && activeJobs.every((job) => typeof job.type === "string" && job.type.length > 0);
  return {
    reachable: true,
    // Submitted/scanning are handoff states. A visible wait count must only
    // describe items actually waiting for a worker, while processing comes
    // from Tdarr's live worker telemetry rather than a persisted queue row.
    queued: queue.filter((item) => item.status === "queued").length,
    processing: activeWorkers,
    transcoding: jobsIdentified ? activeJobs.filter((job) => !job.type.toLowerCase().startsWith("healthcheck")).length : null,
    healthChecking: jobsIdentified ? activeJobs.filter((job) => job.type.toLowerCase().startsWith("healthcheck")).length : null,
  };
}

export function formatUnknownCount(value: number | null): string {
  return value == null ? "—" : formatCount(value);
}
