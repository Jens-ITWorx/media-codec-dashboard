// Presentation of the Verwerking screen (Regiekamer slice 4). Everything here
// is derived from the existing projections and the readiness gates; nothing
// decides admission, alerts or counts on its own. A value the payload does not
// carry is "Onbekend", never 0 and never left out silently.
import { formatBinaryBytes, formatBytes, formatCount, formatFreeStorage } from "./formatters";
import type { ProcessingActiveWorker, ProcessingProjection } from "./processingProjection";
import { getProcessingReadiness, type ProcessingReadinessGate, type ProcessingReadinessState } from "./processingReadiness";
import { getReadinessHealthItems, getRunningIdle, type RunningIdle } from "./regiePresentation";
import { getWorkflowStateLabel } from "./statusDictionary";
import type { QualityControlItem, TdarrQueueItem, TdarrWorkspace } from "./types";
import { workerPhase } from "./workerPresentation";

/** The measured storage headroom behind the storage gate; the gate's own text when nothing is measured. */
export function getStorageDetail(tdarr: TdarrWorkspace | null | undefined, fallback: string): string {
  const storage = tdarr?.automation?.storage;
  if (storage?.blocker) return storage.blocker;
  if (!storage || storage.availableBytes == null) return fallback;
  const free = formatFreeStorage({ availableBytes: storage.availableBytes, filesystemFreeBytes: storage.filesystemFreeBytes });

  const floor = storage.minimumFreeBytes ?? 0;
  const reserve = storage.reservedForBatchBytes ?? 0;
  const requirement = floor + reserve;
  if (floor <= 0) return free;

  const floorLabel = `${formatBinaryBytes(floor)} vloer (${formatBytes(floor)})`;
  const requirementLabel = reserve > 0
    ? `${floorLabel} + ${formatBytes(reserve)} batchreserve`
    : floorLabel;
  const margin = storage.availableBytes - requirement;
  const marginLabel = margin >= 0
    ? `${formatBytes(margin)} marge`
    : `${formatBytes(Math.abs(margin))} tekort`;
  return `${free} · ${requirementLabel} · ${marginLabel}`;
}

export type ProcessingConditionGate = { detail: string; id: ProcessingReadinessGate["id"]; label: string; state: ProcessingReadinessState };
export type ProcessingConditions = {
  /**
   * Safety contract (spec 6.4): true only when every gate is ready and nothing
   * else is reported. Only then may the conditions be shown as one closed line.
   */
  compact: boolean;
  gates: ProcessingConditionGate[];
  items: Array<{ key: string; label: string; tone: "ok" | "warning" | "danger" }>;
  next: string | null;
  stateLabel: "Gereed" | "Geblokkeerd" | "Controleren" | "Uit";
  stateTone: "ok" | "danger" | "warning" | "unknown";
  summary: string;
  title: string;
};

/** The admission gates for the conditions block: the shared gate mapping, with the measured storage reason. */
export function getProcessingConditions(tdarr: TdarrWorkspace | null | undefined): ProcessingConditions {
  const readiness = getProcessingReadiness(tdarr);
  const detail = (gate: ProcessingReadinessGate) => gate.id === "storage" ? getStorageDetail(tdarr, gate.detail) : gate.detail;
  // No links: the reader is already on the screen the conditions point to.
  // A downed Unraid data disk is the "array" gate (blocked), counted like every other gate.
  const items = getReadinessHealthItems(tdarr, { detail, readiness }).map(({ key, label, tone }) => ({ key, label, tone }));
  // "Clean" means nothing at all is reported next to the gates (for example an automation error).
  const clean = items.every((item) => item.tone === "ok");
  const automationEnabled = tdarr?.automation?.enabled === true;
  const automationKnown = tdarr?.reachable === true && tdarr.automation != null;
  const title = tdarr?.reachable !== true
    ? "Verwerkingsvoorwaarden worden gecontroleerd"
    : !automationEnabled
      ? "Automatische verwerking staat uit"
      : readiness.allReady
        ? clean ? "Verwerkingsvoorwaarden in orde" : "Voorwaarden in orde, maar de automatisering meldt een fout"
        : readiness.blockedCount > 0
          ? readiness.blockedCount === 1
            ? "1 voorwaarde blokkeert nieuwe taken"
            : `${formatCount(readiness.blockedCount)} voorwaarden blokkeren nieuwe taken`
          : "Verwerkingsvoorwaarden worden gecontroleerd";
  const stateLabel = readiness.allReady && clean ? "Gereed" : readiness.blockedCount > 0 ? "Geblokkeerd" : !automationKnown || automationEnabled ? "Controleren" : "Uit";
  const count = readiness.gates.length;
  return {
    compact: readiness.allReady && readiness.gates.every((gate) => gate.state === "ready") && clean,
    gates: readiness.gates.map((gate) => ({ detail: detail(gate), id: gate.id, label: gate.label, state: gate.state })),
    items,
    next: readiness.primaryBlocker ? detail(readiness.primaryBlocker) : null,
    stateLabel,
    stateTone: stateLabel === "Gereed" ? "ok" : stateLabel === "Geblokkeerd" ? "danger" : stateLabel === "Uit" ? "unknown" : "warning",
    summary: `Nieuwe taken kunnen starten · ${formatCount(count)} van ${formatCount(count)} voorwaarden in orde`,
    title,
  };
}

/** The hours in which new work may start; places and storage stand in the conditions. Null while they are unknown. */
export function getProcessingWindow(tdarr: TdarrWorkspace | null | undefined): string | null {
  const automation = tdarr?.reachable === true ? tdarr.automation ?? null : null;
  const start = automation?.settings?.maintenanceStart;
  const end = automation?.settings?.maintenanceEnd;
  if (!automation || !start || !end) return null;
  const state = !automation.enabled
    ? "niet actief zolang automatisering uit staat"
    : automation.maintenanceActive == null ? null : automation.maintenanceActive ? "open" : "gesloten";
  return [`Tijdvenster ${start}–${end}`, state].filter(Boolean).join(" · ");
}

/**
 * Why no conversion is shown on Verwerking: the shared reason (which already
 * covers an active worker without task details and a processing task without
 * worker telemetry), plus the case where the worker count itself is unconfirmed.
 */
export function getProcessingIdle(projection: ProcessingProjection, tdarr: TdarrWorkspace | null | undefined): RunningIdle {
  const idle = getRunningIdle(tdarr);
  if (!projection.reachable || idle.title) return idle;
  if (projection.activeWorkerCount == null) return { reason: "Actieve workers nog niet bevestigd", title: "Lopende taak nog niet bevestigd" };
  return idle;
}

export type ProcessingResultSummary = { outcome: string; text: string; tone: "ok" | "danger" | "warning" | undefined };

/** One line per recent result. A failure is always in the row itself, never only behind the selection. */
export function getProcessingResultSummary(item: QualityControlItem): ProcessingResultSummary {
  const run = item.latestRun;
  const outcome = getWorkflowStateLabel(item.workflowState);
  const tone = item.workflowState === "verified" ? "ok" : item.workflowState === "qc-failed" ? "danger" : undefined;
  if (!run) return { outcome, text: "Geen rungegevens gemeld", tone };
  // A re-evaluation note never hides that the run failed: a failed result keeps its danger tone.
  if (item.policyReevaluation === "dynamic-hdr-to-hdr10") return { outcome, text: "Opnieuw te beoordelen onder het HDR10-beleid · alleen na handmatige keuze", tone: tone === "danger" ? "danger" : "warning" };
  const preserved = run.preservationReason != null || run.error?.startsWith("Bewust behouden:") === true;
  if (preserved) {
    const nextAction = item.preservationDisposition?.nextAction;
    const followUp = nextAction && nextAction !== "Geen actie nodig" ? ` · ${nextAction}` : "";
    return { outcome, text: `Bron behouden binnen de kwaliteitsgrenzen · niets overschreven${followUp}`, tone };
  }
  if (run.error) return { outcome, text: run.failureDetail || run.error, tone: "danger" };
  // A failed check without an error text still gets its reason in the row, not the file sizes.
  if (item.workflowState === "qc-failed") return { outcome, text: run.streamValidationPassed === false ? "Streamcontrole niet gehaald" : "Kwaliteitscontrole niet gehaald", tone: "danger" };
  const size = run.sourceSizeBytes != null && run.outputSizeBytes != null ? `${formatBytes(run.sourceSizeBytes)} naar ${formatBytes(run.outputSizeBytes)}` : null;
  return { outcome, text: size ?? "Grootte nog niet gemeld", tone };
}

export type ProcessStep = { label: string; state: "done" | "active" | "unknown" };

/** Which of the six steps a worker phase (workerPhase) belongs to: one step per phase, so two never run at once. */
const PHASE_STEP: Record<string, number> = {
  "Bronbestand controleren": 1,
  "Bronanalyse": 1,
  "Definitieve encode": 2,
  "Proefencodes en kwaliteitsvergelijking": 3,
  "Eindcontrole van beeld en streams": 4,
  "Bestandsbesluit afronden": 5,
};

/**
 * The step a Tdarr stage names, or null when the stage names no conversion step (a library notify, no stage yet, a
 * plugin it does not know). The verb decides, before any word the stage is about: a notify ("Notify Radarr
 * quality") is no step; validation wording is the final check ("Validate quality report", "Verify VMAF"); a report
 * ("Report encode stats") is no step. Only then a quality measurement (VMAF, XPSNR, "quality"), before workerPhase can
 * read "VMAF analyse" as source analysis, and an encode only when the stage names encoding.
 */
function stageStep(worker: ProcessingActiveWorker): number | null {
  const stage = worker.stage?.trim() ?? "";
  if (/notify/i.test(stage)) return null;
  if (/validate|validation|verify/i.test(stage)) return 4;
  if (/report|stats?\b/i.test(stage)) return null;
  if (/vmaf|xpsnr|quality/i.test(stage)) return 3;
  const known = PHASE_STEP[workerPhase(worker)];
  if (known != null) return known;
  return /encod|transcod|ffmpeg/i.test(stage) ? 2 : null;
}

/**
 * The six steps of one conversion under the lying spine. Only an observed signal makes a step done or active; a step
 * without one stays "unknown" ("geen signaal"), also when a later step runs. A quality probe may precede the full
 * encode, so only a completed run confirms that the encode finished; a plugin name alone cannot. The stage of the
 * worker names one phase (workerPhase), so at most one step is "nu bezig": a stage like "Validate quality report"
 * is the final check, not the quality measurement as well. A stage it does not know marks no step: unknown stays unknown.
 */
export function getProcessSteps({ current, run, worker }: {
  current: TdarrQueueItem | null;
  run: QualityControlItem["latestRun"] | null;
  worker: ProcessingActiveWorker | null;
}): ProcessStep[] {
  const healthcheck = worker?.type.startsWith("healthcheck") === true;
  const running = worker && !healthcheck ? stageStep(worker) : null;
  const handoff = current != null && (current.status === "submitted" || current.status === "scanning");
  const now = running ?? (handoff ? 1 : null);
  const comparisons = run?.comparisonCount ?? 0;
  const state = (index: number, done: boolean): ProcessStep["state"] => (done ? "done" : now === index ? "active" : "unknown");
  return [
    { label: "Bron goedgekeurd", state: current ? "done" : "unknown" },
    { label: "Overgedragen aan Tdarr", state: current == null ? (now === 1 ? "active" : "unknown") : now === 1 ? "active" : "done" },
    { label: "Omzetten naar AV1", state: state(2, run?.state === "completed") },
    { label: "Kwaliteit meten", state: state(3, comparisons > 0) },
    { label: "Beeld en geluid controleren", state: state(4, run?.streamValidationPassed != null) },
    { label: "Origineel veilig vervangen", state: state(5, run?.state === "completed" && comparisons > 0 && run.streamValidationPassed === true) },
  ];
}

