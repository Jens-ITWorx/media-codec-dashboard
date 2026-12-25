// Presentation shared by the Regiekamer screens Overzicht and Verwerking: the
// admission gates as a conditions line and the conversion that runs now. All of
// it is derived from the existing projections; nothing here decides readiness,
// alerts or counts. Unknown stays unknown, never 0 and never "nothing runs".
import { formatCount, parseMediaFileName } from "./formatters";
import { ROUTE_PATHS } from "./navigation";
import { getProcessingQueueRows, type ProcessingActiveWorker, type ProcessingProjection } from "./processingProjection";
import { getProcessingReadiness, type ProcessingReadiness, type ProcessingReadinessGate } from "./processingReadiness";
import { getTdarrLiveCounts, type TdarrLiveCounts } from "./tdarrStatus";
import type { QualityControlWorkspace, TdarrWorkspace } from "./types";
import { workerPhase, workerTiming } from "./workerPresentation";

/** Why ready files are (not) being admitted; the wording of the former "Klaar voor omzetting" tile. */
/**
 * `short` is for the pipeline stage: a pause reason is a long instruction that
 * cannot fit a phone row, so the stage names the gate and the conditions line
 * carries the full text.
 */
export function getReadyDetail(tdarr: TdarrWorkspace | null | undefined, short = false): string {
  const automation = tdarr?.automation;
  const readiness = getProcessingReadiness(tdarr);
  const platformPauseGate = readiness.gates.find((gate) => gate.id === "platform-pause");
  const tdarrCounts = getTdarrLiveCounts(tdarr);
  return !tdarrCounts.reachable
    ? "Tdarr-status onbekend"
    : !automation
      ? "Automatisering controleren"
      : platformPauseGate?.state === "blocked" || platformPauseGate?.state === "unknown"
        ? short ? `${platformPauseGate.label} ${platformPauseGate.state === "blocked" ? "blokkeert" : "onbekend"}` : platformPauseGate.detail
        : !automation.enabled
          ? "Automatische verwerking uit"
        : readiness.primaryBlocker?.id === "array"
          ? "Wacht op een volledige array"
        : readiness.primaryBlocker?.id === "storage"
          ? "Wacht op veilige opslag"
          : readiness.primaryBlocker?.id === "worker"
            ? readiness.primaryBlocker.detail.split(";")[0]!
            : readiness.primaryBlocker?.id === "quality"
              ? "Wacht op de kwaliteitsflow"
              : readiness.primaryBlocker?.id === "window"
                ? "Wacht op het verwerkingstijdvenster"
                : readiness.allReady
                  ? "Veilig voor automatische toelating"
                  : "Toelating wordt gecontroleerd";
}

export function healthcheckLabel(count: number): string {
  return `${formatCount(count)} healthcheck${count === 1 ? "" : "s"}`;
}

export type ReadinessHealthItem = { href: string; key: string; label: string; tone: "ok" | "warning" | "danger" };

const READY_LABELS: Record<ProcessingReadinessGate["id"], (gate: ProcessingReadinessGate) => string> = {
  array: () => "Alle dataschijven in orde",
  automation: () => "Automatisering aan",
  "platform-pause": () => "Geen algemene Tdarr-pauze",
  quality: (gate) => `${gate.label} ${gate.detail}`,
  storage: () => "Opslag veilig",
  window: () => "Tijdvenster open",
  // "1 verwerkingsworker ingeschakeld · 0 taken toegelaten, maximaal 3": the occupancy is in the pipeline.
  worker: (gate) => gate.detail.split(" · ")[0]!,
};

/**
 * The admission gates as one line. A met gate gets a short label; every other
 * gate keeps its full label and detail. Blocked is danger; unknown and inactive
 * are warnings, never "in order". The last automation error is added as a
 * warning. `detail` lets a screen show a richer reason for a gate (Verwerking
 * shows the measured storage shortage); it never changes a gate's state.
 */
export function getReadinessHealthItems(
  tdarr: TdarrWorkspace | null | undefined,
  options: { detail?: (gate: ProcessingReadinessGate) => string; readiness?: ProcessingReadiness } = {},
): ReadinessHealthItem[] {
  const readiness = options.readiness ?? getProcessingReadiness(tdarr);
  const detail = options.detail ?? ((gate: ProcessingReadinessGate) => gate.detail);
  const items: ReadinessHealthItem[] = readiness.gates.map((gate) => ({
    href: ROUTE_PATHS.processing,
    key: gate.id,
    label: gate.state === "ready" ? READY_LABELS[gate.id](gate) : `${gate.label}: ${detail(gate)}`,
    tone: gate.state === "ready" ? "ok" : gate.state === "blocked" ? "danger" : "warning",
  }));
  const lastError = tdarr?.reachable === true ? tdarr.automation?.lastError : null;
  // An array refusal (by its code) repeats the blocked "array" gate, or is stale once that gate is in
  // order again; either way the gate says it. Without a known array state it is still shown.
  const arrayRefusal = tdarr?.automation?.lastErrorCode === "array" && readiness.gates.some((gate) => gate.id === "array");
  // Likewise the no-worker refusal while every node is paused: the blocked worker gate already says "Tdarr-node is gepauzeerd".
  const pausedRefusal = tdarr?.automation?.lastErrorCode === "paused" && readiness.gates.some((gate) => gate.id === "worker" && gate.state === "blocked");
  // And the storage refusal: the blocked storage gate shows the measured space or the reason itself.
  const storageRefusal = tdarr?.automation?.lastErrorCode === "storage" && readiness.gates.some((gate) => gate.id === "storage" && gate.state === "blocked");
  if (lastError && !arrayRefusal && !pausedRefusal && !storageRefusal) items.push({ href: ROUTE_PATHS.processing, key: "automation-error", label: tdarr?.automation?.lastErrorCode === "gpu" ? lastError : `Automatisering meldt: ${lastError}`, tone: "warning" });
  return items;
}

export type RunningTask = {
  /** The source codec of the linked library file, when the task is linked to one. */
  codec?: string | null;
  fileName: string;
  linked: boolean;
  posterUrl: string | null;
  /** A percentage within 0–100, or null when the worker reports none that can be trusted. */
  progress: number | null;
  /** The episode title read from the file name, when there is one. */
  subtitle: string | null;
  /** The linked library title (with the episode code), or else a short title read from the file name; never the raw file name. */
  title: string;
  worker: ProcessingActiveWorker;
};

/**
 * The conversion that runs now: the first typed worker that is not a healthcheck.
 * Only an unambiguous path association supplies identity or artwork.
 */
export function getRunningTask(projection: ProcessingProjection, data: QualityControlWorkspace | null): RunningTask | null {
  const worker = projection.workers.find(item => typeof item.type === "string" && item.type.length > 0 && !item.type.toLowerCase().startsWith("healthcheck"));
  if (!worker) return null;
  const fileName = worker.file?.replaceAll("\\", "/").split("/").at(-1) || "Bestand niet gemeld";
  const tracked = [...projection.groups.handoff, ...projection.groups.waiting, ...projection.groups.processing];
  const matches = getProcessingQueueRows(tracked, data?.processing ?? [], projection.workers).filter(row => row.worker === worker);
  const row = matches.length === 1 ? matches[0] : null;
  const episode = fileName.match(/\bS\d{1,3}E\d{1,3}(?:E\d{1,3})?\b/i)?.[0].toUpperCase();
  const matchedTitle = row?.qualityItem?.title ?? row?.item.title;
  const parsed = worker.file ? parseMediaFileName(fileName) : null;
  const title = matchedTitle ? `${matchedTitle}${episode ? ` · ${episode}` : ""}` : parsed?.title ?? fileName;
  const progress = worker.progress != null && Number.isFinite(worker.progress) && worker.progress >= 0 && worker.progress <= 100 ? worker.progress : null;
  return { codec: row?.qualityItem?.codec ?? null, fileName, linked: row != null, posterUrl: row?.posterUrl ?? null, progress, subtitle: parsed?.episodeTitle ?? null, title, worker };
}

export type RunningTaskView = {
  eyebrow: string;
  meta: string | undefined;
  step: { detail?: string; label: string; percent?: number; state: "current" };
};

/** The running task as `NowPlaying` shows it. Remaining time is known to be unstable (spec 8): only the elapsed time is shown. */
export function getRunningTaskView(task: RunningTask): RunningTaskView {
  const { worker } = task;
  const timing = workerTiming({ eta: null, startedAt: worker.startedAt });
  const meta = [timing === "Nog geen betrouwbare tijdschatting" ? null : timing, task.linked ? null : "Taakkoppeling nog niet bevestigd"].filter(Boolean).join(" · ");
  return {
    eyebrow: worker.nodeName ? `Nu bezig · ${worker.nodeName}` : "Nu bezig",
    meta: meta || undefined,
    step: {
      detail: task.progress == null ? "Deze fase meldt nog geen betrouwbaar percentage." : undefined,
      label: workerPhase(worker),
      percent: task.progress ?? undefined,
      state: "current",
    },
  };
}

export type RunningIdle = { reason: string; title?: string };

/** Why no conversion is shown. Without confirmed live state it never claims that nothing runs. */
export function getRunningIdle(tdarr: TdarrWorkspace | null | undefined): RunningIdle {
  const counts: TdarrLiveCounts = getTdarrLiveCounts(tdarr);
  if (!counts.reachable) return { reason: "Tdarr-status onbekend", title: "Lopende taak nog niet bevestigd" };
  if (counts.transcoding == null) return { reason: "Actieve jobtypes nog niet bevestigd", title: "Lopende taak nog niet bevestigd" };
  if (counts.healthChecking != null && counts.healthChecking > 0) return { reason: `${healthcheckLabel(counts.healthChecking)} actief · geen omzetting`, title: "Geen actieve omzetting" };
  // A task reported as processing without a worker behind it is not "nothing runs".
  if (tdarr?.queue?.some((item) => item.status === "processing")) return { reason: "Tdarr meldt verwerking, maar koppelt er geen workertelemetrie aan.", title: "Verwerking gemeld zonder workertelemetrie" };
  return { reason: getReadyDetail(tdarr) };
}
