// "Te doen" on Overzicht (Afwerking slice 5): the one action list, built only from
// data the screen already has (quality workspace, live Tdarr state, the shell)
// plus the existing source-problems list. Each line names one underlying cause
// once, with a count and the place where it is solved. Nothing here performs an
// action: every target is a navigation.
import { getArrayAttention } from "./arrayStatus";
import { getDecisionCount } from "./lifecycleProjection";
import { getOverviewAlerts } from "./overviewAlerts";
import { getProcessingProjection, isSourceProblemIssue } from "./processingProjection";
import type { DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "./types";

export type TodoSeverity = "danger" | "warning" | "info";

export type TodoTarget =
  | { route: "processing"; tab: "problemen" | "beheer" }
  | { route: "quality" }
  | { route: "settings"; section: "source-monitoring" };

export type TodoItem = {
  /**
   * How many there are: a number, null when the count is unknown ("onbekend", never 0), or undefined for a
   * single blocker where a count says nothing (one gate is one gate).
   */
  count?: number | null;
  /** The full message, for the tooltip; the line itself stays one short title. */
  detail?: string;
  key: string;
  severity: TodoSeverity;
  target: TodoTarget;
  title: string;
};

const SEVERITY_ORDER: Record<TodoSeverity, number> = { danger: 0, warning: 1, info: 2 };
const isFileDiagnosis = (id: string) => /^(?:group:)?(?:problem|queue):/.test(id);
/** Blockers that are lifted where the Tdarr nodes are managed (Verwerking, Beheer). */
const NODE_BLOCKERS = new Set(["worker-unavailable", "platform-pause", "platform-pause-unknown"]);

/**
 * The lines of Te doen, most severe first (danger, warning, info); within a severity in the order of the sources:
 * the Unraid array, platform blockers, files that need a new source, failed conversions, source decisions, then Instellingen (source
 * warnings, waiting events).
 *
 * Dedupe rules:
 * - A platform blocker (a gate, a backend alert) is one line, however many places show it (HealthLine shows it too).
 * - A failed job whose cause lies in the source is counted on the "Nieuwe bron nodig" line only, never also as a
 *   failed conversion (the same rule as the Problemen tab of Verwerking, `getProblemCount`).
 * - Source decisions are one line with the count of the Beslissen stage, not one line per file.
 *
 * `sourceProblemCount` is the length of the source-problems list: undefined while it loads, null when it could not
 * be read. While it loads, the files of the source-cause job groups are counted (no line when there are none); when
 * it could not be read, the line is always there with the count unknown ("onbekend"), never 0.
 */
export function getOverviewTodo(
  data: QualityControlWorkspace,
  live: LiveOperations | null | undefined,
  shell?: DashboardShellSnapshot,
  sourceProblemCount?: number | null,
): TodoItem[] {
  const tdarr = live?.tdarr;
  const alerts = getOverviewAlerts(tdarr, data);
  const issues = getProcessingProjection(tdarr, data).issues;
  const sourceIssueIds = new Set(issues.filter(isSourceProblemIssue).map((issue) => issue.id));
  const items: TodoItem[] = [];

  // A downed Unraid data disk comes first: files on it look gone until it is back, and no new conversion starts
  // (the "array" admission gate). Verwerking, Problemen holds the recovery review that it guards.
  const array = getArrayAttention(tdarr?.arrayState);
  if (array) {
    items.push({ count: array.count, detail: array.detail ?? undefined, key: "array-state", severity: "danger", target: { route: "processing", tab: "problemen" }, title: array.title });
  }

  for (const alert of alerts.filter((item) => !isFileDiagnosis(item.id))) {
    const occurrences = alert.occurrences ?? 1;
    items.push({
      count: occurrences > 1 ? occurrences : undefined,
      detail: alert.message,
      key: `platform:${alert.id}`,
      severity: alert.severity === "critical" ? "danger" : alert.severity === "warning" ? "warning" : "info",
      target: { route: "processing", tab: NODE_BLOCKERS.has(alert.id) ? "beheer" : "problemen" },
      title: alert.title,
    });
  }

  const fileAlerts = alerts.filter((item) => isFileDiagnosis(item.id));
  const sourceAlerts = fileAlerts.filter((item) => sourceIssueIds.has(item.id));
  const failedAlerts = fileAlerts.filter((item) => !sourceIssueIds.has(item.id));
  const sourceFilesFromJobs = sourceAlerts.reduce((total, item) => total + (item.occurrences ?? 1), 0);
  const sourceCount = typeof sourceProblemCount === "number"
    ? sourceProblemCount
    : sourceProblemCount === null
      ? null
      : sourceFilesFromJobs > 0 ? sourceFilesFromJobs : 0;
  if (sourceCount === null || sourceCount > 0) {
    items.push({
      count: sourceCount,
      detail: sourceCount === null ? "De lijst met bronproblemen kon niet worden gelezen." : undefined,
      key: "source-problems",
      severity: sourceCount === null ? "info" : "warning",
      target: { route: "processing", tab: "problemen" },
      title: sourceCount === null ? "Bronproblemen niet bevestigd" : "Nieuwe bron nodig",
    });
  }
  if (failedAlerts.length > 0) {
    // The titles, each once: a problem with several files is itself named after its category.
    const failedIds = new Set(failedAlerts.map((item) => item.id));
    const titles = [...new Set(issues.filter((issue) => failedIds.has(issue.id)).flatMap((issue) => issue.members.map((member) => member.title)))];
    const others = titles.length - 3;
    items.push({
      count: failedAlerts.reduce((total, item) => total + (item.occurrences ?? 1), 0),
      detail: `${titles.slice(0, 3).join(", ")}${others > 0 ? ` en ${others} ${others === 1 ? "andere titel" : "andere titels"}` : ""}`,
      key: "failed-conversions",
      severity: failedAlerts.some((item) => item.severity === "critical") ? "danger" : "warning",
      target: { route: "processing", tab: "problemen" },
      title: "Verwerking mislukt",
    });
  }

  // The same count as "Beslissen" in the strip: one number for one notion.
  const decisions = getDecisionCount(data);
  if (decisions > 0) {
    items.push({ count: decisions, key: "quality-decisions", severity: "warning", target: { route: "quality" }, title: "Bronbeslissingen in Kwaliteit" });
  }

  const warnings = shell?.warnings ?? [];
  if (warnings.length > 0) {
    items.push({ count: warnings.length, detail: warnings.join(" · "), key: "source-warnings", severity: "warning", target: { route: "settings", section: "source-monitoring" }, title: "Bronnen vragen aandacht" });
  }
  // A failing source sync without a named warning (the route header used to show it as a banner): said in words,
  // blocked as a blocking line, degraded as a warning. Sonarr and Radarr live under Bronnen & events.
  const sync = shell?.syncState;
  if (warnings.length === 0 && (sync?.status === "error" || sync?.status === "degraded")) {
    const blocked = sync.status === "error";
    items.push({
      detail: sync.lastError ?? (blocked ? "Controleer de bronnen voordat de bibliotheek weer als actueel geldt." : "De bibliotheek blijft beschikbaar; een of meer bronnen vragen aandacht."),
      key: "source-sync",
      severity: blocked ? "danger" : "warning",
      target: { route: "settings", section: "source-monitoring" },
      title: blocked ? "Bronsynchronisatie geblokkeerd" : "Bronsynchronisatie vraagt aandacht",
    });
  }
  // Waiting events are what Instellingen flags (Bronnen & events, "N wachtend"). Failed events are not: the count
  // covers every retained event, also long-settled ones (158 live on 19 November 2026), so it would never clear.
  const webhooks = shell?.operations?.webhooks;
  if (typeof webhooks?.pending === "number" && webhooks.pending > 0) {
    items.push({ count: webhooks.pending, key: "events-pending", severity: "info", target: { route: "settings", section: "source-monitoring" }, title: "Bronevents wachten op verwerking" });
  }

  // Array.prototype.sort is stable: within one severity the order of the sources above stays.
  return items.sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]);
}
