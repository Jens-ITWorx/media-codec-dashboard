import type {
  QualityControlItem,
  QualityControlWorkspace,
  TdarrQueueItem,
  TdarrWorkspace,
} from "./types";
import { getProcessingQueueStatus, type ProcessingQueueStatus } from "./statusDictionary";
import { tdarrNodeLabel, tdarrReportedNodeName } from "./tdarrStatus";

export { getProcessingQueueStatus, type ProcessingQueueStatus };

export type ProcessingActiveWorker = NonNullable<TdarrWorkspace["nodes"]>[number]["active"][number] & {
  nodeName: string;
};

type ActiveWorker = ProcessingActiveWorker;

export type ProcessingQueueGroups = {
  handoff: TdarrQueueItem[];
  waiting: TdarrQueueItem[];
  processing: TdarrQueueItem[];
  terminal: TdarrQueueItem[];
  unknown: TdarrQueueItem[];
};

export type ProcessingHero =
  | {
      kind: "correlated";
      worker: ActiveWorker;
      queueItem: TdarrQueueItem;
      qualityItem: QualityControlItem | null;
    }
  | { kind: "worker-only"; worker: ActiveWorker }
  | {
      kind: "queue-only";
      queueItem: TdarrQueueItem;
      qualityItem: QualityControlItem | null;
    }
  | { kind: "worker-count-only"; activeWorkerCount: number }
  | { kind: "none" };

export type OperationalIssue = {
  action: string;
  category: string;
  causeCode: string;
  detail: string | null;
  members: Array<{
    id: string;
    title: string;
    filePath: string | null;
    nodeName: string | null;
    detail: string | null;
    mediaId: number | null;
    reportItemId: string | null;
    externalRunId: string | null;
  }>;
  id: string;
  severity: "info" | "warning" | "critical";
  source: "alert" | "problem" | "queue" | "quality";
  title: string;
};

export function getOperationalIssueCounts(issues: OperationalIssue[]) {
  const informational = issues.filter(issue => issue.severity === "info").length;
  return { actionable: issues.length - informational, informational };
}

/** A failed queue row or Tdarr job whose cause lies in the source: the source-problems list names each of these files. */
const SOURCE_PROBLEM_CAUSE = /^(?:queue|tdarr):source-(?:damaged|irregular)$/;

/** True for an issue group whose cause lies in the source file: the source-problems list names each of its files. */
export function isSourceProblemIssue(issue: Pick<OperationalIssue, "causeCode">): boolean {
  return SOURCE_PROBLEM_CAUSE.test(issue.causeCode);
}

/**
 * The count on the Problemen tab of Verwerking: the actionable issue groups plus every file that needs a new source.
 * A group whose cause is a source problem is left out once the list of those files is known, so a file is not counted
 * twice. Unknown (null) while Tdarr is unknown or the list could not be read; undefined means the list is still loading.
 */
export function getProblemCount(issues: OperationalIssue[], sourceProblemCount: number | null | undefined, statusUnknown: boolean): number | null {
  if (statusUnknown || sourceProblemCount === null) return null;
  const actionable = issues.filter((issue) => issue.severity !== "info");
  if (!sourceProblemCount) return actionable.length;
  return actionable.filter((issue) => !SOURCE_PROBLEM_CAUSE.test(issue.causeCode)).length + sourceProblemCount;
}

const ISSUE_SEVERITY_RANK: Record<OperationalIssue["severity"], number> = { critical: 0, warning: 1, info: 2 };

function groupOperationalIssues(issues: OperationalIssue[]): OperationalIssue[] {
  const groups = new Map<string, OperationalIssue>();
  for (const issue of issues) {
    // Cause, category, and prescribed next step define a group; titles never do.
    const key = JSON.stringify([issue.source, issue.causeCode, issue.category, issue.action]);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { ...issue, id: `group:${issue.source}:${issue.causeCode}:${groups.size}`, members: [...issue.members] });
      continue;
    }
    group.members.push(...issue.members);
    if (group.detail !== issue.detail) group.detail = null;
    if (group.members.length > 1) group.title = group.category;
    if (ISSUE_SEVERITY_RANK[issue.severity] < ISSUE_SEVERITY_RANK[group.severity]) group.severity = issue.severity;
  }
  return [...groups.values()].map((issue) => ({
    ...issue,
    members: issue.members.filter((member, index, all) => all.findIndex((candidate) => candidate.id === member.id) === index),
  })).sort((left, right) => ISSUE_SEVERITY_RANK[left.severity] - ISSUE_SEVERITY_RANK[right.severity] || left.id.localeCompare(right.id));
}

const RETRY_UNDER_WAY = "Een nieuwe poging voor dit bestand wacht of loopt al. Je hoeft niets te doen.";

export type ProcessingProjection = {
  activeWorkerCount: number | null;
  groups: ProcessingQueueGroups;
  hero: ProcessingHero;
  issues: OperationalIssue[];
  reachable: boolean;
  workers: ActiveWorker[];
};



export type ProcessingQueueRow = {
  item: TdarrQueueItem;
  posterUrl: string | null;
  priority: { detail: string; label: string } | null;
  qualityItem: QualityControlItem | null;
  status: ProcessingQueueStatus;
  submittedAt: string | null;
  waitLabel: string | null;
  worker: ProcessingActiveWorker | null;
};

/**
 * Normalise only path separators and redundant separators. Case, basename and
 * partial-path comparisons are deliberately not used: an operation view may
 * only associate different payloads when the full durable path is identical.
 */
export function normalizeOperationalPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const normalized = path.trim().replaceAll("\\", "/").replace(/\/{2,}/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/$/, "") : normalized;
}

function exactlyOne<T>(items: T[]): T | null {
  return items.length === 1 ? items[0]! : null;
}

function pathsMatch(left: string | null | undefined, right: string | null | undefined): boolean {
  const normalizedLeft = normalizeOperationalPath(left);
  const normalizedRight = normalizeOperationalPath(right);
  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

export function groupTdarrQueue(queue: TdarrQueueItem[]): ProcessingQueueGroups {
  return {
    handoff: queue.filter((item) => item.status === "submitted" || item.status === "scanning"),
    waiting: queue.filter((item) => item.status === "queued"),
    processing: queue.filter((item) => item.status === "processing"),
    terminal: queue.filter((item) => item.status === "completed" || item.status === "failed"),
    unknown: queue.filter((item) => item.status === "unknown"),
  };
}

function qualityForQueue(
  queueItem: TdarrQueueItem,
  qualityItems: QualityControlItem[],
): QualityControlItem | null {
  const matchingRun = exactlyOne(qualityItems.filter((item) =>
    item.latestRun?.externalRunId === queueItem.externalRunId
      && item.mediaId === queueItem.mediaId
      && pathsMatch(item.path, queueItem.sourcePath)
      && (queueItem.sourceSizeBytes == null || item.latestRun.sourceSizeBytes == null
        || item.latestRun.sourceSizeBytes === queueItem.sourceSizeBytes),
  ));
  // A media id or path can outlive a file replacement. Only the exact run
  // identity, on the queued path, can safely carry QC metadata into this row.
  return matchingRun ?? null;
}

function queueForWorker(worker: ActiveWorker, queue: TdarrQueueItem[]): TdarrQueueItem | null {
  return exactlyOne(queue.filter((item) => pathsMatch(item.tdarrPath, worker.file)));
}

function workerForQueue(queueItem: TdarrQueueItem, workers: ProcessingActiveWorker[]): ProcessingActiveWorker | null {
  return exactlyOne(workers.filter((worker) => pathsMatch(queueItem.tdarrPath, worker.file)));
}

function isKnown(value: string | null | undefined): value is string {
  return Boolean(value && !/^(unknown|onbekend|n\/a|-)$/i.test(value.trim()));
}


/**
 * Explain the saving-oriented scheduler without inventing a queue rank.
 * This is explanatory copy, not a client-side rank or queue position.
 */
function getSchedulerPriorityExplanation(sourceCodec: string | null): { detail: string; label: string } | null {
  const codec = sourceCodec?.trim().toLowerCase();
  if (codec === "h264" || codec === "avc") {
    return {
      label: "H.264/AVC-prioriteit",
      detail: "H.264/AVC biedt doorgaans meer besparingskans. De automatische selectie weegt verwachte ruimtebesparing en kwaliteit; dit is geen bevestigde Tdarr-wachtrijpositie.",
    };
  }
  if (codec === "h265" || codec === "hevc") {
    return {
      label: "HEVC-besparingskans",
      detail: "HEVC wordt geselecteerd op verwachte ruimtebesparing binnen de kwaliteitsgrenzen. Er geldt geen film/seriequotum; Tdarr heeft geen betrouwbare huidige positie gemeld.",
    };
  }
  return null;
}

export function getQueueWaitLabel(
  item: TdarrQueueItem,
  now = Date.now(),
): string | null {
  if (item.status !== "queued") return null;
  const submittedAt = Date.parse(item.submittedAt);
  if (!Number.isFinite(submittedAt) || now < submittedAt) return null;
  const elapsedMinutes = Math.floor((now - submittedAt) / 60_000);
  if (elapsedMinutes < 1) return "minder dan 1 min";
  if (elapsedMinutes < 60) return `${elapsedMinutes} min`;
  const hours = Math.floor(elapsedMinutes / 60);
  const minutes = elapsedMinutes % 60;
  return minutes === 0 ? `${hours} u` : `${hours} u ${minutes} min`;
}

/**
 * Builds display-only detail from durable queue identity. It deliberately does
 * not use titles to associate quality data, invent a Tdarr position, or sort
 * rows independently of the backend payload.
 */
export function getProcessingQueueRows(
  queue: TdarrQueueItem[],
  qualityItems: QualityControlItem[],
  workers: ProcessingActiveWorker[],
  now = Date.now(),
): ProcessingQueueRow[] {
  return queue.map((item) => ({
    item,
    // The backend verifies the current generation and resolves alias ambiguity.
    // Do not reuse artwork from a title or a quality/run-only association.
    posterUrl: item.artwork != null && item.mediaId != null && item.artwork.mediaId === item.mediaId && pathsMatch(item.artwork.path, item.sourcePath)
      ? item.artwork.posterUrl.trim() || null : null,
    priority: getSchedulerPriorityExplanation(item.sourceCodec ?? null),
    qualityItem: qualityForQueue(item, qualityItems),
    status: getProcessingQueueStatus(item),
    submittedAt: isKnown(item.submittedAt) ? item.submittedAt : null,
    waitLabel: getQueueWaitLabel(item, now),
    worker: workerForQueue(item, workers),
  }));
}

/**
 * Produces the one shared operational projection for the processing workspace.
 * A worker is associated only through a full exact Tdarr path; quality context
 * then follows the persisted run id, media id, or exact source path. Any
 * missing or ambiguous link remains partial instead of borrowing another job's
 * telemetry or evidence.
 */
export function getProcessingProjection(
  tdarr: TdarrWorkspace | null | undefined,
  data: QualityControlWorkspace | null | undefined,
): ProcessingProjection {
  if (tdarr?.reachable !== true) {
    return {
      activeWorkerCount: null,
      groups: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [] },
      hero: { kind: "none" },
      issues: [],
      reachable: false,
      workers: [],
    };
  }

  const queue = tdarr.queue ?? [];
  const groups = groupTdarrQueue(queue);
  const workers = (tdarr.nodes ?? []).flatMap((node) =>
    (node.active ?? []).map((worker) => ({ ...worker, nodeName: tdarrNodeLabel(node) })),
  );
  const activeWorkerCount = (tdarr.nodes ?? []).reduce(
    (total, node) => total + Math.max(0, node.activeWorkers ?? 0),
    0,
  );
  const qualityItems = data?.processing ?? [];
  const correlatedWorker = workers
    .map((worker) => ({ worker, queueItem: queueForWorker(worker, queue) }))
    .find((item) => item.queueItem !== null);
  const hero: ProcessingHero = correlatedWorker?.queueItem
    ? {
        kind: "correlated",
        worker: correlatedWorker.worker,
        queueItem: correlatedWorker.queueItem,
        qualityItem: qualityForQueue(correlatedWorker.queueItem, qualityItems),
      }
    : workers[0]
      ? { kind: "worker-only", worker: workers[0] }
      : groups.processing[0]
        ? {
            kind: "queue-only",
            queueItem: groups.processing[0],
            qualityItem: qualityForQueue(groups.processing[0], qualityItems),
          }
        : activeWorkerCount > 0
          ? { kind: "worker-count-only", activeWorkerCount }
          : { kind: "none" };

  const problems = tdarr.problems ?? [];
  const qualityFailures = (data?.processing ?? []).filter(
    (item) => item.workflowState === "qc-failed",
  );
  const hasProblemForPath = (path: string | null | undefined) =>
    problems.some((problem) => pathsMatch(problem.file, path));
  const hasProblemForQualityFailure = (item: QualityControlItem) =>
    hasProblemForPath(item.path) || groups.terminal.some((queueItem) =>
      qualityForQueue(queueItem, [item]) === item
      && (hasProblemForPath(queueItem.tdarrPath) || hasProblemForPath(queueItem.sourcePath)),
    );
  // A file with an open attempt after its failure asks for nothing: that attempt decides. It stays listed, as information.
  const openPaths = new Set([...groups.handoff, ...groups.waiting, ...groups.processing]
    .flatMap((item) => [normalizeOperationalPath(item.tdarrPath), normalizeOperationalPath(item.sourcePath)])
    .filter((path) => path !== null));
  const unlessRetrying = (action: string, reasonCode: string | undefined, ...paths: Array<string | null | undefined>) =>
    paths.some((path) => { const normalized = normalizeOperationalPath(path); return normalized !== null && openPaths.has(normalized); })
      ? { action: RETRY_UNDER_WAY, severity: "info" as const }
      : { action, severity: reasonCode === "quality-threshold" ? "info" as const : "critical" as const };
  const rawIssues: OperationalIssue[] = [
    ...(tdarr.alerts ?? [])
      // queue-failed and qc-failed are aggregates. Stable, per-item entries
      // below replace them so an aggregate can never inflate Action needed.
      .filter((alert) => alert.id !== "qc-failed" && alert.id !== "queue-failed")
      .map((alert) => ({
        action: alert.action,
        category: "Operationele status",
        causeCode: alert.id,
        detail: alert.message,
        members: [],
        id: `alert:${alert.id}`,
        severity: alert.severity,
        source: "alert" as const,
        title: alert.title,
      })),
    ...problems.map((problem) => {
      const exactQueue = exactlyOne(groups.terminal.filter((item) => pathsMatch(problem.file, item.tdarrPath) || pathsMatch(problem.file, item.sourcePath)));
      const exactQuality = exactQueue ? qualityForQueue(exactQueue, qualityItems) : null;
      const category: Record<typeof problem.reasonCode, string> = {
        "webhook-timeout": "Reporter ontbreekt",
        "quality-threshold": "Kwaliteitsgrens niet gehaald",
        "quality-gate": "Kwaliteitsbeveiliging",
        "source-changed": "Bron gewijzigd tijdens omzetting",
        "quality-analysis": "Kwaliteitsanalyse mislukt",
        "arr-notify": "Melding aan Sonarr/Radarr mislukt",
        encoder: "Encoder of mediaverwerking",
        "source-damaged": "Bron beschadigd",
        "source-irregular": "Bron met onregelmatige tijdstempels",
        "storage-full": "Schijf vol",
        "gpu-memory": "Grafische kaart vol",
        cancelled: "Geannuleerd",
        unknown: "Onbekende fout",
      };
      return {
        ...unlessRetrying(problem.action, problem.reasonCode, problem.file),
        category: category[problem.reasonCode],
        causeCode: `tdarr:${problem.reasonCode}`,
        detail: problem.summary,
        members: [{ id: problem.jobId, title: problem.title, filePath: problem.file, nodeName: tdarrReportedNodeName(problem.nodeName), detail: problem.technicalDetail ? `${problem.summary} ${problem.technicalDetail}` : problem.summary,
          mediaId: exactQuality && exactQueue ? exactQueue.mediaId : null,
          reportItemId: exactQuality?.reportItemId ?? null,
          externalRunId: exactQuality?.latestRun?.externalRunId ?? null }],
        id: `problem:${problem.jobId}`,
        source: "problem" as const,
        title: problem.summary,
      };
    }),
    ...groups.terminal
      .filter((item) => item.status === "failed" && item.terminalOutcome !== "retained" && !item.laterOutcome)
      .filter((item) => !hasProblemForPath(item.tdarrPath) && !hasProblemForPath(item.sourcePath))
      .map((item) => ({
        ...unlessRetrying(item.failureCause?.action ?? "Open de Tdarr-diagnostiek en verifieer het veilige herstelpad.", item.failureCause?.reasonCode, item.tdarrPath, item.sourcePath),
        category: "Mislukte wachtrijtaak",
        // Group by the cause read from the Tdarr job report once the backend found it.
        causeCode: `queue:${item.failureCause?.reasonCode ?? item.error ?? "unknown"}`,
        detail: item.failureCause?.summary ?? item.error,
        members: [{ id: String(item.id), title: item.title, filePath: item.sourcePath, nodeName: null, detail: item.failureCause?.detail ?? item.error,
          mediaId: qualityForQueue(item, qualityItems) ? item.mediaId : null,
          reportItemId: qualityForQueue(item, qualityItems)?.reportItemId ?? null,
          externalRunId: qualityForQueue(item, qualityItems)?.latestRun?.externalRunId ?? null }],
        id: `queue:${item.id}`,
        source: "queue" as const,
        title: item.title,
      })),
    ...qualityFailures
      .filter((item) => !hasProblemForQualityFailure(item))
      .map((item) => ({
        action: "Open Kwaliteitscontrole en beoordeel het finale bewijs.",
        category: "Kwaliteitscontrole",
        causeCode: `quality:${item.latestRun?.failureCode ?? "unknown"}:${item.latestRun?.failureStage ?? "unknown"}`,
        detail: item.latestRun?.error ?? null,
        members: [{ id: item.latestRun?.externalRunId ?? String(item.mediaId), title: item.title, filePath: item.path, nodeName: null,
          detail: item.latestRun?.failureDetail ?? item.latestRun?.error ?? null,
          mediaId: item.mediaId, reportItemId: item.reportItemId, externalRunId: item.latestRun?.externalRunId ?? null }],
        id: `quality:${item.latestRun?.externalRunId ?? item.mediaId}`,
        severity: "critical" as const,
        source: "quality" as const,
        title: item.title,
      })),
  ];
  const issues = groupOperationalIssues(rawIssues);

  return { activeWorkerCount, groups, hero, issues, reachable: true, workers };
}
