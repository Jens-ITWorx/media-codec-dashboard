// Presentation of the Verwerking screen (Regiekamer slice 4). Everything here
// is derived from the existing projections and the readiness gates; nothing
// decides admission, alerts or counts on its own. A value the payload does not
// carry is "Onbekend", never 0 and never left out silently.
import { formatBinaryBytes, formatBytes, formatCount } from "./formatters";
import type { ProcessingProjection } from "./processingProjection";
import { getProcessingReadiness, type ProcessingReadinessGate, type ProcessingReadinessState } from "./processingReadiness";
import { getReadinessHealthItems, getRunningIdle, type RunningIdle } from "./regiePresentation";
import { getWorkflowStateLabel } from "./statusDictionary";
import type { QualityControlItem, TdarrWorkspace } from "./types";

/** The measured storage headroom behind the storage gate; the gate's own text when nothing is measured. */
export function getStorageDetail(tdarr: TdarrWorkspace | null | undefined, fallback: string): string {
  const storage = tdarr?.automation?.storage;
  if (!storage || storage.availableBytes == null) return fallback;

  const floor = storage.minimumFreeBytes ?? 0;
  const reserve = storage.reservedForBatchBytes ?? 0;
  const requirement = floor + reserve;
  if (floor <= 0) return `${formatBytes(storage.availableBytes)} vrij`;

  const floorLabel = `${formatBinaryBytes(floor)} vloer (${formatBytes(floor)})`;
  const requirementLabel = reserve > 0
    ? `${floorLabel} + ${formatBytes(reserve)} batchreserve`
    : floorLabel;
  const margin = storage.availableBytes - requirement;
  const marginLabel = margin >= 0
    ? `${formatBytes(margin)} marge`
    : `${formatBytes(Math.abs(margin))} tekort`;
  return `${formatBytes(storage.availableBytes)} vrij · ${requirementLabel} · ${marginLabel}`;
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

export type ProcessingFact = { label: string; value: string };

const UNKNOWN = "Onbekend";

/** The three key facts beside the running task: admitted slots, free storage and the time window. Only payload values. */
export function getProcessingFacts(tdarr: TdarrWorkspace | null | undefined): ProcessingFact[] {
  const automation = tdarr?.reachable === true ? tdarr.automation ?? null : null;
  const storage = automation?.storage;
  const start = automation?.settings?.maintenanceStart;
  const end = automation?.settings?.maintenanceEnd;
  const windowState = automation == null
    ? null
    : !automation.enabled
      ? "niet actief zolang automatisering uit staat"
      : automation.maintenanceActive == null ? null : automation.maintenanceActive ? "open" : "gesloten";
  const hours = start && end ? `${start}–${end}` : null;
  return [
    { label: "Plaatsen", value: automation ? `${formatCount(automation.active)} van ${formatCount(automation.maxActive)} toegelaten` : UNKNOWN },
    { label: "Opslag", value: storage?.availableBytes != null ? `${formatBytes(storage.availableBytes)} vrij` : UNKNOWN },
    { label: "Tijdvenster", value: [hours, windowState].filter(Boolean).join(" · ") || UNKNOWN },
  ];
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
