import { formatBinaryBytes, formatBytes, formatFreeStorage } from "./formatters";
import { getProcessingProjection } from "./processingProjection";
import { getProcessingReadiness } from "./processingReadiness";
import type { DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "./types";

export function alertRank(severity: "info" | "warning" | "critical"): number {
  return severity === "critical" ? 0 : severity === "warning" ? 1 : 2;
}

export type OverviewAlert = { id: string; severity: "info" | "warning" | "critical"; title: string; message: string; action: string; occurrences?: number };

export function getOverviewAlerts(
  tdarr: LiveOperations["tdarr"] | null | undefined,
  data?: QualityControlWorkspace | null,
): OverviewAlert[] {
  // Processing owns the durable issue projection. The overview consumes that
  // same list, while source-review/QC counts remain in the quality inbox.
  const alerts: OverviewAlert[] = getProcessingProjection(tdarr, data).issues
    .filter((issue) => issue.source !== "quality" && issue.severity !== "info")
    .map((issue) => ({
      action: issue.action,
      id: issue.id,
      message: issue.detail ?? issue.title,
      severity: issue.severity,
      title: issue.title,
      occurrences: Math.max(1, issue.members.length),
    }));
  const addOnce = (alert: OverviewAlert) => {
    if (!alerts.some((item) => item.id === alert.id || item.id === `alert:${alert.id}` || item.id.startsWith(`group:alert:${alert.id}:`))) alerts.push(alert);
  };

  if (!tdarr) {
    addOnce({ id: "tdarr-unknown", severity: "warning", title: "Tdarr-status onbekend", message: "De live verwerkingsstatus is nog niet bevestigd; een lege wachtrij kan daarom niet worden aangenomen.", action: "Controleer Tdarr in Verwerking" });
  } else if (!tdarr.reachable) {
    addOnce({ id: "tdarr-unreachable", severity: "critical", title: "Tdarr niet bereikbaar", message: tdarr.error ?? "De live verwerkingsstatus kan niet worden gecontroleerd.", action: "Controleer Tdarr in Verwerking" });
  }
  if (tdarr?.qualityReporting?.ready === false) {
    addOnce({ id: "quality-reporting", severity: "critical", title: "Kwaliteitsrapportage niet gereed", message: tdarr.qualityReporting.error ?? "Een vereiste Flow of reporter ontbreekt.", action: "Controleer Flow- en reporterstatus in Verwerking" });
  }
  if (tdarr?.automation?.enabled && tdarr.automation.storage?.safe === false) {
    const storage = tdarr.automation.storage;
    const floor = storage.minimumFreeBytes ?? 0;
    const reserve = storage.reservedForBatchBytes ?? 0;
    const required = floor + reserve;
    const available = storage.availableBytes;
    const requirement = floor > 0
      ? `${formatBinaryBytes(floor)} vloer (${formatBytes(floor)})${reserve > 0 ? ` + ${formatBytes(reserve)} batchreserve` : ""}`
      : "de veilige opslagbuffer";
    const shortage = available != null && required > 0 && available < required
      ? ` Er ontbreekt nog ${formatBytes(required - available)}.`
      : "";
    addOnce({
      id: "storage-safety",
      severity: "critical",
      title: storage.blocker ? "Geen plaats voor nieuwe omzettingen" : "Veilige opslagbuffer ontbreekt",
      message: storage.blocker ? storage.blocker : available == null
        ? `De vrije ruimte kon niet veilig worden bevestigd; vereist: ${requirement}.`
        : `${formatFreeStorage({ availableBytes: available, filesystemFreeBytes: storage.filesystemFreeBytes })}; vereist: ${requirement}.${shortage}`,
      action: "Maak voldoende doelopslag vrij en controleer daarna Verwerking",
    });
  }
  const readiness = getProcessingReadiness(tdarr);
  const platformPauseGate = readiness.gates.find((gate) => gate.id === "platform-pause");
  if (tdarr?.automation?.enabled && platformPauseGate?.state === "blocked") {
    addOnce({
      id: "platform-pause",
      severity: "critical",
      title: platformPauseGate.label === "Tdarr-transcodecache" ? "Tdarr-transcodecache blokkeert verwerking" : "Algemene Tdarr-pauze actief",
      message: platformPauseGate.detail,
      action: platformPauseGate.label === "Tdarr-transcodecache" ? "Herstel de cacheblokkade in Tdarr" : "Hervat ‘Pause all nodes’ in Tdarr",
    });
  } else if (tdarr?.automation?.enabled && platformPauseGate?.state === "unknown") {
    addOnce({
      id: "platform-pause-unknown",
      severity: "warning",
      title: "Algemene Tdarr-pauze onbekend",
      message: platformPauseGate.detail,
      action: "Controleer de actuele pauzestatus in Verwerking",
    });
  }
  const workerGate = readiness.gates.find((gate) => gate.id === "worker");
  if (tdarr?.automation?.enabled && workerGate?.state === "blocked") {
    addOnce({
      id: "worker-unavailable",
      severity: "critical",
      title: workerGate.detail.includes("GPU") ? "NVIDIA-GPU niet beschikbaar" : workerGate.detail.includes("gepauzeerd") ? "Tdarr-node staat gepauzeerd" : "Geen verwerkingsworker beschikbaar",
      // Paused: the title already says so; the line under it says what the pause does, not the same words again.
      message: workerGate.detail.includes("gepauzeerd") ? "Nieuwe taken starten pas na hervatten; wat al loopt, rondt af." : workerGate.detail,
      action: workerGate.detail.includes("gepauzeerd")
        ? "Hervat de bedoelde Tdarr-node wanneer de onderhoudspauze voorbij is"
        : "Controleer de Tdarr-node en de geconfigureerde verwerkingsworkers",
    });
  }

  return alerts;
}

export function isProcessingAlert(alertId: string): boolean {
  return alertId === "quality-reporting" || alertId === "storage-safety" || alertId === "worker-unavailable" || alertId === "tdarr-unknown" || alertId === "tdarr-unreachable" || alertId === "platform-pause" || alertId === "platform-pause-unknown"
    || alertId.startsWith("alert:") || alertId.startsWith("problem:") || alertId.startsWith("queue:") || alertId.startsWith("group:");
}

export function getOverviewActionCount(data: QualityControlWorkspace, live: LiveOperations | null | undefined, shell?: DashboardShellSnapshot): number {
  const alerts = getOverviewAlerts(live?.tdarr, data);
  return alerts.length + (shell?.warnings.length ?? 0);
}

export function groupOverviewAlerts(alerts: OverviewAlert[]): Array<OverviewAlert & { count: number }> {
  const groups = new Map<string, OverviewAlert & { count: number }>();
  for (const alert of alerts) {
    // Only group identical job diagnoses, never merge separate safety gates.
    // getProcessingProjection already grouped jobs by cause code/category/action.
    // Preserve those group IDs here so equal copy cannot merge distinct causes.
    const key = alert.id.startsWith("group:problem:") || alert.id.startsWith("group:queue:")
      ? alert.id
      : alert.id.startsWith("problem:") || alert.id.startsWith("queue:")
      ? JSON.stringify([alert.severity, alert.message, alert.action]) : alert.id;
    const existing = groups.get(key);
    if (existing) existing.count += alert.occurrences ?? 1;
    else groups.set(key, { ...alert, count: alert.occurrences ?? 1 });
  }
  return [...groups.values()];
}
