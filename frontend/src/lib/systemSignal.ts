// The one source of truth for the system status (Nachtvenster): the lifecycle stages, the overall status, the one
// event worth naming and the Te doen list, computed once in App for every route. Everything is derived from the
// existing projections; nothing here decides on its own. Unknown stays unknown: a count that is not confirmed is
// null, never 0.
import { getLifecycleProjection, type LifecycleStage } from "./lifecycleProjection";
import { getOverviewStatusKind, type OverviewStatusKind } from "./overviewPresentation";
import { getOverviewTodo, type TodoItem } from "./overviewTodo";
import type { DashboardRoute, DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "./types";

/** The same states as the Overzicht status ("active" | "attention" | "off" | "unconfirmed" | "unreachable"). */
export type SystemStatus = OverviewStatusKind;
export type SignalStage = { id: LifecycleStage["id"]; label: string; count: number | null; current: boolean; tone: "default" | "yield" | "danger"; route: DashboardRoute };
export type SignalEvent = { key: string; title: string; detail?: string; route: DashboardRoute };
export type SystemSignal = { status: SystemStatus; stages: SignalStage[]; event: SignalEvent | null; todo: TodoItem[] };

const STAGE_ROUTES: Record<LifecycleStage["id"], DashboardRoute> = {
  analyse: "quality",
  decide: "quality",
  ready: "processing",
  queue: "processing",
  processing: "processing",
  verification: "processing",
  verified: "statistics",
  preserved: "statistics",
  existing: "statistics",
};

/**
 * Per source of the signal: the last read failed after an earlier success, so what it said is old. A first failure
 * without any data is not stale but unknown, and already reads as such (no snapshot, no data).
 */
export type SignalStaleness = { tdarr?: boolean; quality?: boolean; sourceProblems?: boolean };

/** How fresh a read is: whether it is stale and when it last succeeded (ms since the epoch). */
export type Freshness = { lastSuccessfulAt: number | null; stale: boolean };

/** The stages counted from the quality read; the other two (queue, processing) come from Tdarr. */
const LIVE_STAGES = new Set<LifecycleStage["id"]>(["queue", "processing"]);

/** The live payload as far as it is current: a stale Tdarr snapshot counts as no snapshot at all. */
export function withoutStaleTdarr(live: LiveOperations | null | undefined, tdarrStale: boolean | undefined): LiveOperations | null | undefined {
  return tdarrStale && live ? { ...live, tdarr: null } : live;
}

/**
 * The freshness the live dot shows: stale as soon as the activity read or any other source of the strip is stale,
 * with the time of the oldest last success among them; otherwise the time of the last activity read.
 */
export function getLiveFreshness(activity: Freshness, others: Freshness[]): Freshness {
  const stale = [activity, ...others].filter((source) => source.stale);
  if (stale.length === 0) return { lastSuccessfulAt: activity.lastSuccessfulAt, stale: false };
  const times = stale.map((source) => source.lastSuccessfulAt).filter((time): time is number => time != null);
  return { lastSuccessfulAt: times.length > 0 ? Math.min(...times) : null, stale: true };
}

export function getSystemSignal(
  data: QualityControlWorkspace | null,
  rawLive: LiveOperations | null | undefined,
  shell?: DashboardShellSnapshot,
  sourceProblemCount?: number | null,
  stale: SignalStaleness = {},
): SystemSignal {
  // A Tdarr read that failed after a success: its last snapshot proves nothing now, so the signal reads without it
  // (Tdarr counts unknown, "Tdarr-status onbekend" in Te doen, no pulse).
  const live = withoutStaleTdarr(rawLive, stale.tdarr);
  const problems = stale.sourceProblems ? null : sourceProblemCount;
  const todo = (data ? getOverviewTodo(data, live, shell, problems) : [])
    // A stale quality read still names the decisions, but not with its old number.
    .map((item) => stale.quality && item.key === "quality-decisions" ? { ...item, count: null } : item);
  const danger = todo.filter((item) => item.severity === "danger");
  const qualityDanger = danger.some((item) => item.target.route === "quality");

  const stages: SignalStage[] = getLifecycleProjection(data, live)
    .filter((stage) => stage.id !== "existing")
    .map((stage) => {
      // Without quality data nothing is confirmed, also not the live counts the projection keeps; a stale quality
      // read leaves the live counts, but its own counts are old.
      const count = data && (LIVE_STAGES.has(stage.id) || !stale.quality) ? stage.count : null;
      return {
        id: stage.id,
        label: stage.label,
        count,
        current: stage.id === "processing" && count != null && count > 0,
        tone: stage.id === "verified" ? "yield" : stage.id === "decide" && qualityDanger ? "danger" : "default",
        route: STAGE_ROUTES[stage.id],
      };
    });

  const kind: SystemStatus = data && !stale.tdarr ? getOverviewStatusKind(data, live, shell) : "unconfirmed";
  const status: SystemStatus = kind === "unreachable" || kind === "unconfirmed" || danger.length === 0 ? kind : "attention";

  // File diagnoses remain actionable in Te doen and Problemen. They do not halt
  // admission for other sources and must never permanently replace the live stages. A blocked source sync does not
  // halt admission either: it stays a blocking line in Voor jou, not the event of every route.
  const NOT_EVENTS = new Set(["failed-conversions", "source-sync"]);
  const first = danger.find((item) => !NOT_EVENTS.has(item.key));
  const event: SignalEvent | null = first
    ? { key: first.key, title: first.title, ...(first.detail !== undefined ? { detail: first.detail } : {}), route: first.target.route }
    : null;

  return { status, stages, event, todo };
}
