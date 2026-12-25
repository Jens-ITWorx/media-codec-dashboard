import { diskProblemPhrase } from "./arrayStatus";
import type { TdarrWorkspace } from "./types";

export type ProcessingReadinessGateId = "array" | "automation" | "platform-pause" | "storage" | "worker" | "quality" | "window";
export type ProcessingReadinessState = "blocked" | "inactive" | "ready" | "unknown";

export type ProcessingReadinessGate = {
  id: ProcessingReadinessGateId;
  label: string;
  state: ProcessingReadinessState;
  detail: string;
};

export type ProcessingReadiness = {
  allReady: boolean;
  blockedCount: number;
  configuredWorkers: number | null;
  gates: ProcessingReadinessGate[];
  primaryBlocker: ProcessingReadinessGate | null;
  usableWorkers: number | null;
};

const GLOBAL_PAUSE_MAX_AGE_MS = 30_000;
// The server stamps checkedAt with its own clock; a few seconds ahead of the browser is clock skew, not a bad status.
const GLOBAL_PAUSE_CLOCK_SKEW_MS = 30_000;

function automationGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate {
  if (!tdarr || !tdarr.reachable || !tdarr.automation) {
    return { id: "automation", label: "Automatisering", state: "unknown", detail: "Status nog niet bevestigd" };
  }
  return tdarr.automation.enabled
    ? { id: "automation", label: "Automatisering", state: "ready", detail: "Automatische toelating staat aan" }
    : { id: "automation", label: "Automatisering", state: "inactive", detail: "Nieuwe taken worden niet automatisch gestart" };
}

function platformPauseGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate {
  const pause = tdarr?.globalPause;
  const checkedAt = pause?.checkedAt ? Date.parse(pause.checkedAt) : Number.NaN;
  const age = Date.now() - checkedAt;
  if (!tdarr || !tdarr.reachable || !pause || pause.paused == null || !Number.isFinite(checkedAt) || pause.stale || age < -GLOBAL_PAUSE_CLOCK_SKEW_MS || age > GLOBAL_PAUSE_MAX_AGE_MS) {
    return {
      id: "platform-pause",
      label: "Algemene Tdarr-pauze",
      state: "unknown",
      detail: pause?.stale
        ? "De laatste pauzestatus is verouderd; actuele Tdarr-status controleren"
        : pause?.error ?? "Actuele pauzestatus ontbreekt of is verouderd",
    };
  }
  if (pause.paused) {
    return pause.reason === "cache"
      ? { id: "platform-pause", label: "Tdarr-transcodecache", state: "blocked", detail: "Tdarr heeft alle nodes gepauzeerd wegens de transcodecache; herstel de cacheblokkade in Tdarr" }
      : { id: "platform-pause", label: "Algemene Tdarr-pauze", state: "blocked", detail: "Hervat ‘Pause all nodes’ in Tdarr; een individuele ongepauzeerde node kan hierdoor geen nieuwe taken starten" };
  }
  return { id: "platform-pause", label: "Algemene Tdarr-pauze", state: "ready", detail: "Staat uit, zojuist uitgelezen" };
}

const ARRAY_WAIT = "nieuwe taken wachten tot alle dataschijven in orde zijn";

/**
 * The Unraid array as an admission gate (user decision 2026-11-20): the backend admits no new
 * conversion while a data disk is down. Only on Unraid (`known`); unknown adds no gate, just as
 * the backend does not block then.
 */
function arrayGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate | null {
  const array = tdarr?.arrayState;
  if (!array?.known) return null;
  if (array.dataHealthy) return { id: "array", label: "Array", state: "ready", detail: "Alle dataschijven in orde" };
  if (array.problems.length === 0) return { id: "array", label: "Array niet gestart", state: "blocked", detail: ARRAY_WAIT };
  return { id: "array", label: "Array niet volledig", state: "blocked", detail: `${array.problems.map(diskProblemPhrase).join(", ")}; ${ARRAY_WAIT}` };
}

function storageGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate {
  const storage = tdarr?.automation?.storage;
  if (!storage || storage.availableBytes == null) {
    return { id: "storage", label: "Opslag", state: "unknown", detail: "Vrije ruimte nog niet gemeten" };
  }
  return storage.safe
    ? { id: "storage", label: "Opslag", state: "ready", detail: "Veilige vrije ruimte bevestigd" }
    : { id: "storage", label: "Opslag", state: "blocked", detail: "Vrije ruimte of batchreserve is onvoldoende" };
}

function workerGate(tdarr: TdarrWorkspace | null | undefined): { gate: ProcessingReadinessGate; configuredWorkers: number | null; usableWorkers: number | null } {
  if (!tdarr || !tdarr.reachable || !tdarr.nodes) {
    return {
      gate: { id: "worker", label: "Worker", state: "unknown", detail: "Workerstatus nog niet bevestigd" },
      configuredWorkers: null,
      usableWorkers: null,
    };
  }

  const configuredWorkers = tdarr.nodes.reduce((sum, node) => sum + Math.max(0, node.workers ?? 0), 0);
  const usableWorkers = tdarr.nodes
    .filter((node) => !node.paused)
    .reduce((sum, node) => sum + Math.max(0, node.workers ?? 0), 0);
  const configuredOnPausedNodes = tdarr.nodes
    .filter((node) => node.paused)
    .reduce((sum, node) => sum + Math.max(0, node.workers ?? 0), 0);

  const usableNodes = tdarr.nodes.filter((node) => !node.paused);
  const gpuOnly = usableNodes.some((node) => node.gpuWorkers > 0)
    && !usableNodes.some((node) => node.cpuWorkers > 0);
  if (usableWorkers > 0 && gpuOnly && tdarr.gpu?.configured && !tdarr.gpu.available) {
    return {
      gate: { id: "worker", label: "Worker", state: "blocked", detail: "NVIDIA-GPU niet beschikbaar; healthchecks kunnen blijven draaien" },
      configuredWorkers,
      usableWorkers: 0,
    };
  }
  if (usableWorkers > 0) {
    return {
      gate: { id: "worker", label: "Worker", state: "ready", detail: `${usableWorkers} verwerkingsworker${usableWorkers === 1 ? "" : "s"} ingeschakeld${tdarr.automation ? ` · ${tdarr.automation.active} taken toegelaten, maximaal ${tdarr.automation.maxActive}` : " · bezetting nog niet bevestigd"}` },
      configuredWorkers,
      usableWorkers,
    };
  }
  if (configuredOnPausedNodes > 0) {
    return {
      gate: { id: "worker", label: "Worker", state: "blocked", detail: "Tdarr-node is gepauzeerd" },
      configuredWorkers,
      usableWorkers,
    };
  }
  return {
    gate: { id: "worker", label: "Worker", state: "blocked", detail: "Geen verwerkingsworker beschikbaar" },
    configuredWorkers,
    usableWorkers,
  };
}

function qualityGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate {
  if (!tdarr || !tdarr.reachable || !tdarr.qualityReporting) {
    return { id: "quality", label: "Kwaliteitspoort", state: "unknown", detail: "Flowstatus nog niet bevestigd" };
  }
  return tdarr.qualityReporting.ready
    ? {
        id: "quality",
        label: "Kwaliteitspoort",
        state: "ready",
        detail: `${tdarr.qualityReporting.configuredFlows}/${tdarr.qualityReporting.requiredFlows} flows gereed`,
      }
    : {
        id: "quality",
        label: "Kwaliteitspoort",
        state: "blocked",
        detail: tdarr.qualityReporting.error ?? "Niet elke vereiste Flow kan veilig rapporteren",
      };
}

function maintenanceGate(tdarr: TdarrWorkspace | null | undefined): ProcessingReadinessGate {
  const automation = tdarr?.automation;
  if (!tdarr || !tdarr.reachable || !automation) {
    return { id: "window", label: "Tijdvenster", state: "unknown", detail: "Status nog niet bevestigd" };
  }
  if (!automation.enabled) {
    return { id: "window", label: "Tijdvenster", state: "inactive", detail: "Niet actief zolang automatisering uit staat" };
  }
  if (automation.maintenanceActive === false) {
    return { id: "window", label: "Tijdvenster", state: "blocked", detail: "Wacht op het ingestelde verwerkingstijdvenster" };
  }
  if (automation.maintenanceActive == null) {
    return { id: "window", label: "Tijdvenster", state: "unknown", detail: "Actueel verwerkingstijdvenster nog niet bevestigd" };
  }
  return { id: "window", label: "Tijdvenster", state: "ready", detail: "Automatische verwerking mag nu lopen" };
}

export function getProcessingReadiness(tdarr: TdarrWorkspace | null | undefined): ProcessingReadiness {
  const worker = workerGate(tdarr);
  const array = arrayGate(tdarr);
  const gates = [
    ...(array ? [array] : []),
    automationGate(tdarr),
    platformPauseGate(tdarr),
    storageGate(tdarr),
    worker.gate,
    qualityGate(tdarr),
    maintenanceGate(tdarr),
  ];
  const automationEnabled = tdarr?.automation?.enabled === true;
  const effectiveBlockers = automationEnabled ? gates.filter((gate) => gate.state === "blocked") : [];
  const primaryOrder: ProcessingReadinessGateId[] = ["array", "platform-pause", "storage", "quality", "worker", "window"];
  const primaryBlocker = primaryOrder
    .map((id) => effectiveBlockers.find((gate) => gate.id === id))
    .find((gate): gate is ProcessingReadinessGate => Boolean(gate)) ?? null;
  const allReady = automationEnabled
    && tdarr?.reachable === true
    && gates.every((gate) => gate.state === "ready");

  return {
    allReady,
    blockedCount: effectiveBlockers.length,
    configuredWorkers: worker.configuredWorkers,
    gates,
    primaryBlocker,
    usableWorkers: worker.usableWorkers,
  };
}
