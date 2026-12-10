// Presentation of the Overzicht screen (Regiekamer slice 3). Everything here is
// derived from the existing projections; nothing decides alerts, readiness or
// counts on its own. Unknown stays unknown: a count that is not confirmed is
// null (and its element is left out), never 0.
import { formatCount } from "./formatters";
import { getLifecycleProjection } from "./lifecycleProjection";
import { ROUTE_PATHS } from "./navigation";
import { getOverviewAlerts } from "./overviewAlerts";
import { getOverviewTodo } from "./overviewTodo";
import { getProcessingProjection, getProcessingQueueRows, type ProcessingQueueRow } from "./processingProjection";
import { getReadinessHealthItems, getReadyDetail, getRunningIdle, getRunningTask, healthcheckLabel, type ReadinessHealthItem, type RunningIdle, type RunningTask } from "./regiePresentation";
import { getTdarrLiveCounts } from "./tdarrStatus";
import type { DashboardItem, DashboardShellSnapshot, LiveOperations, QualityControlWorkspace, TdarrWorkspace } from "./types";

export type OverviewStatusKind = "unreachable" | "unconfirmed" | "attention" | "off" | "active";

/**
 * The overall status, with the same precedence as the former status board:
 * system alerts and source warnings first, then reachability, then automation.
 * File diagnoses (problem/queue groups) do not change the operating status.
 */
export function getOverviewStatusKind(
  data: QualityControlWorkspace,
  live: LiveOperations | null | undefined,
  shell?: DashboardShellSnapshot,
): OverviewStatusKind {
  const tdarr = live?.tdarr;
  const automation = tdarr?.automation;
  const tdarrCounts = getTdarrLiveCounts(tdarr);
  const alerts = getOverviewAlerts(tdarr, data);
  const sourceWarnings = shell?.warnings ?? [];
  const systemAlerts = alerts.filter((alert) => !/^(?:group:)?(?:problem|queue):/.test(alert.id));
  const systemAttention = systemAlerts.length > 0 || sourceWarnings.length > 0;
  return systemAttention
    ? systemAlerts[0]?.id === "tdarr-unreachable"
        ? "unreachable"
        : systemAlerts[0]?.id === "tdarr-unknown"
          ? "unconfirmed"
          : "attention"
    : !tdarrCounts.reachable
      ? "unconfirmed"
      : !tdarr
        ? "unconfirmed"
        : automation?.enabled === false
          ? "off"
          : automation?.enabled
            ? "active"
            : "unconfirmed";
}

export type OverviewStatusSentence = { attention: string | null; lead: string; parts: string[] };

/**
 * One sentence: the operating status, what runs and waits, and what asks for
 * attention. The attention part is the number of lines in Te doen
 * (`getOverviewTodo`), so the sentence and the list can never disagree.
 */
export function getOverviewStatusSentence(
  data: QualityControlWorkspace,
  live: LiveOperations | null | undefined,
  shell?: DashboardShellSnapshot,
  /** The number of lines in Te doen; the screen passes the list it already built. */
  todoCount: number = getOverviewTodo(data, live, shell).length,
): OverviewStatusSentence {
  const counts = getTdarrLiveCounts(live?.tdarr);
  const kind = getOverviewStatusKind(data, live, shell);
  const lead = kind === "unreachable"
    ? "Tdarr niet bereikbaar."
    : kind === "unconfirmed"
      ? "Verwerkingsstatus nog niet bevestigd."
      : kind === "attention"
        ? "Aandacht nodig."
        : kind === "off"
          ? "Automatische verwerking uit."
          : counts.transcoding != null && counts.transcoding > 0
            ? "Verwerking loopt."
            : "Automatische verwerking actief.";
  const parts: string[] = [];
  if (counts.transcoding != null) parts.push(`${formatCount(counts.transcoding)} bezig`);
  else if (counts.reachable) parts.push("actieve taken nog niet bevestigd");
  if (counts.queued != null) parts.push(`${formatCount(counts.queued)} in wachtrij`);
  // One line in Te doen is one thing that asks for attention.
  const actionCount = todoCount;
  const attention = actionCount > 0 ? `${formatCount(actionCount)} ${actionCount === 1 ? "vraagt" : "vragen"} je aandacht` : null;
  return { attention, lead, parts };
}

export type OverviewHealthItem = ReadinessHealthItem;

/**
 * The admission gates as one line (shared with Verwerking, see
 * `getReadinessHealthItems`, including the Unraid array gate), then the source-sync warnings.
 */
export function getOverviewHealthItems(tdarr: TdarrWorkspace | null | undefined, sourceWarnings: string[]): OverviewHealthItem[] {
  const items: OverviewHealthItem[] = getReadinessHealthItems(tdarr);
  // Sonarr/Radarr sync warnings live under Bronnen & events in Instellingen.
  sourceWarnings.forEach((warning, index) => items.push({ href: `${ROUTE_PATHS.settings}#source-monitoring`, key: `source-sync-${index}`, label: `Bronnen: ${warning}`, tone: "warning" }));
  return items;
}

export { getReadyDetail };

export type OverviewStageKey = "library" | "ready" | "queue" | "processing" | "verification";
export type OverviewStage = { current?: boolean; href: string; key: OverviewStageKey; label: string; note?: string; value: number | null };

/** The pipeline stages. A stage without a confirmed count has value null and is left out by `Pipeline`. */
export function getOverviewStages(data: QualityControlWorkspace, live: LiveOperations | null | undefined, libraryHref: string): OverviewStage[] {
  const tdarr = live?.tdarr;
  const counts = getTdarrLiveCounts(tdarr);
  const automation = counts.reachable ? tdarr?.automation : null;
  const verification = getLifecycleProjection(data, live).find((stage) => stage.id === "verification")?.count ?? null;
  const healthChecking = counts.healthChecking ?? 0;
  const processingNote = healthChecking > 0
    ? `${healthcheckLabel(healthChecking)} actief${counts.transcoding === 0 ? " · geen omzetting" : ""}`
    : automation
      ? `${formatCount(automation.active)} van ${formatCount(automation.maxActive)} toegelaten`
      : undefined;
  return [
    { href: libraryHref, key: "library", label: "Bibliotheek", note: "bestanden", value: data.summary.total },
    { href: ROUTE_PATHS.processing, key: "ready", label: "Klaar", note: getReadyDetail(tdarr, true), value: data.summary.states?.["ready-to-encode"] ?? null },
    { href: ROUTE_PATHS.processing, key: "queue", label: "In wachtrij", note: "Aangeboden, nog niet actief", value: counts.queued },
    { current: counts.transcoding != null && counts.transcoding > 0, href: ROUTE_PATHS.processing, key: "processing", label: "Bezig", note: processingNote, value: counts.transcoding },
    { href: ROUTE_PATHS.processing, key: "verification", label: "Verifiëren", note: "wachten op eindcontrole", value: verification },
  ];
}

export type OverviewActiveTask = RunningTask;

/** The conversion that runs now; the same selection and path-match rule as Verwerking (`getRunningTask`). */
export function getOverviewActiveTask(data: QualityControlWorkspace | null, live: LiveOperations | null | undefined): OverviewActiveTask | null {
  return getRunningTask(getProcessingProjection(live?.tdarr, data), data);
}

export type OverviewIdle = RunningIdle;

/** Why no conversion is shown. Without confirmed live state it never claims that nothing runs. */
export const getOverviewIdle = getRunningIdle;

/** `known` is false while Tdarr is unreachable or any queue item has an unknown state: only then may nothing be claimed about emptiness. */
export type OverviewQueuePreview = { handoff: number; known: boolean; reachable: boolean; rows: ProcessingQueueRow[]; waiting: number };

/** The first waiting queue rows, in the order of the payload. No position is implied. */
export function getOverviewQueuePreview(data: QualityControlWorkspace, live: LiveOperations | null | undefined, limit = 3): OverviewQueuePreview {
  const projection = getProcessingProjection(live?.tdarr, data);
  if (!projection.reachable) return { handoff: 0, known: false, reachable: false, rows: [], waiting: 0 };
  const waiting = projection.groups.waiting;
  return { handoff: projection.groups.handoff.length, known: projection.groups.unknown.length === 0, reachable: true, rows: getProcessingQueueRows(waiting.slice(0, limit), data.processing ?? [], projection.workers), waiting: waiting.length };
}

export type RecentImportGroup<T extends DashboardItem = DashboardItem> = {
  /** Episode code or range ("S03E15", "S03E15–E20"), "6 afleveringen", or the film's own second line. */
  code: string | null;
  items: T[];
  key: string;
  /** The most recent import of the group: its poster, its status and its dossier. */
  lead: T;
};

const EPISODE_CODE = /^S(\d{1,3})E(\d{1,4})$/i;

function episodeRange(items: DashboardItem[]): string {
  const codes = items.map((item) => EPISODE_CODE.exec(item.secondaryTitle ?? ""));
  if (codes.every((code) => code != null)) {
    const seasons = new Set(codes.map((code) => Number(code![1])));
    // An episode imported twice (a replaced file) is one episode.
    const episodes = [...new Set(codes.map((code) => Number(code![2])))].sort((left, right) => left - right);
    const contiguous = episodes.every((episode, index) => index === 0 || episode === episodes[index - 1]! + 1);
    if (seasons.size === 1 && contiguous) {
      const season = codes[0]![1]!.padStart(2, "0");
      const pad = (episode: number) => `E${String(episode).padStart(2, "0")}`;
      return episodes.length === 1 ? `S${season}${pad(episodes[0]!)}` : `S${season}${pad(episodes[0]!)}–${pad(episodes[episodes.length - 1]!)}`;
    }
    const count = new Set(items.map((item) => (item.secondaryTitle ?? "").toUpperCase())).size;
    return `${count} afleveringen`;
  }
  return `${items.length} afleveringen`;
}

/** The library id of an episode's series (`series:v1:sonarr:<instance>:<series id>`, as the backend builds it), or null. */
export function seriesIdFor(item: DashboardItem): string | null {
  const external = item.source === "sonarr" ? item.seriesExternalId?.trim() : null;
  return external && /^[1-9][0-9]*$/.test(external) ? `series:v1:sonarr:${item.instanceId ?? "default"}:${external}` : null;
}

/**
 * Net binnen per series: the episodes of one series (per Sonarr instance) in the recent imports become one item at
 * the place of its most recent import (the payload is newest first); films and anything without a series stay single.
 */
export function groupRecentImports<T extends DashboardItem>(items: T[]): RecentImportGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = item.source === "sonarr" ? `series:${item.instanceId ?? "default"}:${item.seriesExternalId ?? item.title}` : `item:${item.source}:${item.id}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.entries()].map(([key, members]) => ({
    code: members.length > 1 ? episodeRange(members) : members[0]!.secondaryTitle ?? null,
    items: members,
    key,
    lead: members[0]!,
  }));
}

const ATTENTION_LABELS = new Set(["Aandacht nodig", "Bronbeslissing nodig"]);
const UNKNOWN_STATUS = "Bewijs onbekend";

/** Lower is worse: asks for attention, unknown, on its way, done. */
function statusRank(item: DashboardItem): number {
  const pipeline = item.importPipeline;
  if (pipeline && ATTENTION_LABELS.has(pipeline.label)) return 0;
  if (!pipeline || pipeline.stage === "unknown") return 1;
  return pipeline.stage === "checked" || pipeline.stage === "retained" ? 3 : 2;
}

/**
 * The status a group shows: the one status its episodes share; when they differ, how many ask for attention, or
 * else the worst status. A good newest episode never hides an older one that needs a look.
 */
export function getRecentGroupStatus(group: RecentImportGroup): string {
  const label = (item: DashboardItem) => item.importPipeline?.label ?? UNKNOWN_STATUS;
  const labels = new Set(group.items.map(label));
  if (labels.size === 1) return label(group.lead);
  const attention = group.items.filter((item) => statusRank(item) === 0).length;
  if (attention > 0) return `${attention} ${attention === 1 ? "vraagt" : "vragen"} aandacht`;
  return label([...group.items].sort((left, right) => statusRank(left) - statusRank(right))[0]!);
}
