import { getProcessingProjection } from "./processingProjection";
import { getTdarrLiveCounts } from "./tdarrStatus";
import type { LiveOperations, QualityControlWorkspace } from "./types";

export type LifecycleState = "idle" | "waiting" | "active" | "attention" | "complete" | "unknown" | "stale";

export type LifecycleStage = {
  count: number | null;
  id: "analyse" | "decide" | "ready" | "queue" | "processing" | "verification" | "verified" | "preserved" | "existing";
  label: string;
  state: LifecycleState;
};

/**
 * The files that wait for a decision in Kwaliteit: source review, exceptions and failed verification. The one
 * definition behind both "Beslissen" in the strip and "Bronbeslissingen in Kwaliteit" in Te doen.
 */
export function getDecisionCount(data: QualityControlWorkspace): number {
  const states = data.summary.states;
  return (states["source-review"] ?? 0) + (states.exception ?? 0) + (states["qc-failed"] ?? 0);
}

/** The decision count only while the quality read is current: a stale read shows "—" on every page, never its old number. */
export function getCurrentDecisionCount(data: QualityControlWorkspace | null | undefined, stale: boolean | undefined): number | null {
  return data && !stale ? getDecisionCount(data) : null;
}

function stateForCount(count: number, idle: LifecycleState = "idle"): LifecycleState {
  return count > 0 ? "waiting" : idle;
}

/**
 * One lifecycle definition for Overview and Quality/Processing. It keeps the
 * live Tdarr proof separate from persisted quality counts: a missing live
 * snapshot is unknown, never an empty queue or active worker.
 */
export function getLifecycleProjection(
  data: QualityControlWorkspace | null | undefined,
  live: LiveOperations | null | undefined,
): LifecycleStage[] {
  const states = data?.summary.states;
  const projection = getProcessingProjection(live?.tdarr, data);
  const transcodes = getTdarrLiveCounts(live?.tdarr).transcoding;
  const pending = states?.["assessment-pending"] ?? 0;
  const decisions = data ? getDecisionCount(data) : 0;
  const ready = states?.["ready-to-encode"] ?? 0;
  const verification = states?.["qc-pending"] ?? 0;
  const verified = states?.verified ?? 0;
  const preserved = states?.preserved ?? 0;
  const existing = states?.["av1-existing"] ?? 0;
  const audit = live?.audit;

  const analyseState: LifecycleState = data == null || audit == null
    ? "unknown"
    : audit.status === "failed"
      ? "attention"
      : audit.status === "stale"
        ? "stale"
        : audit.status === "running"
          ? "active"
          : pending > 0
            ? "waiting"
            : audit.status === "completed"
              ? "complete"
              : "idle";
  const queueState: LifecycleState = !projection.reachable || projection.groups.unknown.length > 0
    ? "unknown"
    : projection.groups.handoff.length > 0
      ? "active"
      : stateForCount(projection.groups.waiting.length);
  const processingState: LifecycleState = projection.reachable && transcodes != null
    ? transcodes > 0
      ? "active"
      : projection.groups.processing.length > 0
        ? "waiting"
        : "idle"
    : "unknown";

  const stages: LifecycleStage[] = [
    { count: pending, id: "analyse", label: "Analyse", state: analyseState },
    { count: decisions, id: "decide", label: "Beslissen", state: decisions > 0 ? "attention" : "complete" },
    { count: ready, id: "ready", label: "Klaar", state: stateForCount(ready, "complete") },
    // A row of unknown status makes the whole queue count unknown: one unknown task could be waiting too.
    { count: projection.reachable && projection.groups.unknown.length === 0 ? projection.groups.waiting.length : null, id: "queue", label: "In wachtrij", state: queueState },
    { count: transcodes, id: "processing", label: "Bezig", state: processingState },
    { count: verification, id: "verification", label: "Verifiëren", state: stateForCount(verification, "complete") },
    { count: verified, id: "verified", label: "Geverifieerd", state: verified > 0 ? "complete" : "idle" },
    { count: preserved, id: "preserved", label: "Behouden", state: preserved > 0 ? "complete" : "idle" },
    { count: existing, id: "existing", label: "AV1 aanwezig", state: "idle" },
  ];
  return stages.map(stage => !data && stage.id !== "queue" && stage.id !== "processing"
    ? { ...stage, count: null, state: "unknown" } : stage);
}

/** Exclusive physical-file snapshot, distinct from overlapping live transport. */
export function getLibraryLifecycleProjection(data: QualityControlWorkspace | null | undefined): LifecycleStage[] {
  const stages = getLifecycleProjection(data, null).filter(stage => stage.id !== "queue");
  return stages.map(stage => stage.id === "processing"
    ? { ...stage, count: data?.summary.states.processing ?? null, state: data ? stateForCount(data.summary.states.processing) : "unknown" }
    : stage);
}
