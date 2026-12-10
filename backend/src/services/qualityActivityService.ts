import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";

export type QualityActivity = {
  available: boolean;
  status: "idle" | "running" | "stale" | "completed" | "failed";
  phase: "metadata" | "deep" | "publishing" | "idle";
  phaseLabel: string;
  completed: number;
  total: number;
  percent: number;
  currentFile: string | null;
  startedAt: string | null;
  updatedAt: string | null;
  elapsedSeconds: number | null;
  etaSeconds: number | null;
  throughputPerHour: number | null;
  freshnessSeconds: number | null;
};

const MAX_LOG_BYTES = 1024 * 1024;

function readOptional(path: string): string | null {
  try { return readFileSync(path, "utf8").trim() || null; } catch { return null; }
}

function readTail(path: string): { text: string; updatedAt: string } | null {
  if (!existsSync(path)) return null;
  const handle = openSync(path, "r");
  try {
    const stat = fstatSync(handle);
    const length = Math.min(stat.size, MAX_LOG_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(handle, buffer, 0, length, Math.max(0, stat.size - length));
    return { text: buffer.toString("utf8"), updatedAt: stat.mtime.toISOString() };
  } finally {
    closeSync(handle);
  }
}

function parseDate(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function createQualityActivityService(runtimeDir: string) {
  function read(): QualityActivity {
    const deepLog = readTail(join(runtimeDir, "tracked-deep-audit.log"));
    const quickLog = readTail(join(runtimeDir, "tracked-quick-audit.log"));
    const legacyStatus = readOptional(join(runtimeDir, "tracked-audit.status"))?.toLowerCase() ?? "idle";
    const runs = (["quick", "deep"] as const).map((mode) => ({
      mode,
      status: readOptional(join(runtimeDir, `tracked-${mode}-audit.status`))?.toLowerCase() ?? "idle",
      started: readOptional(join(runtimeDir, `tracked-${mode}-audit.started`)),
      completed: readOptional(join(runtimeDir, `tracked-${mode}-audit.completed`)),
      failed: readOptional(join(runtimeDir, `tracked-${mode}-audit.failed`)),
      log: mode === "deep" ? deepLog : quickLog,
    }));
    const activeStatuses = new Set(["quick", "deep", "publishing", "running"]);
    const selectedRun = runs
      .filter((run) => activeStatuses.has(run.status))
      .sort((left, right) => (right.started ?? "").localeCompare(left.started ?? ""))[0]
      ?? runs.sort((left, right) => (right.started ?? "").localeCompare(left.started ?? ""))[0];
    const rawStatus = selectedRun?.status !== "idle" ? selectedRun!.status : legacyStatus;
    const selectedMode = selectedRun && selectedRun.status !== "idle"
      ? selectedRun.mode
      : rawStatus === "deep" ? "deep" : "quick";
    const log = selectedMode === "deep" ? deepLog : quickLog ?? deepLog;
    const text = log?.text ?? "";
    const deepMatches = [...text.matchAll(/^\s*deep\s+(\d+)\/(\d+):\s*(.+)$/gim)];
    const metadataMatches = [...text.matchAll(/^\s*metadata\s+(\d+)\/(\d+)\s*$/gim)];
    const lastDeep = deepMatches.at(-1);
    const lastMetadata = metadataMatches.at(-1);
    const phase = rawStatus === "publishing" ? "publishing" : selectedMode === "deep" && (activeStatuses.has(rawStatus) || lastDeep) ? "deep" : rawStatus === "quick" || lastMetadata ? "metadata" : "idle";
    const match = phase === "deep" ? lastDeep : lastMetadata;
    const completed = match ? Number(match[1]) : 0;
    const total = match ? Number(match[2]) : 0;
    const currentFile = phase === "deep" && lastDeep ? lastDeep[3].trim() : null;
    const startedText = selectedRun?.started ?? readOptional(join(runtimeDir, "tracked-audit.started"));
    const startedMs = parseDate(startedText);
    const updatedMs = log ? Date.parse(log.updatedAt) : null;
    const now = Date.now();
    const elapsedSeconds = startedMs == null ? null : Math.max(0, Math.round((now - startedMs) / 1000));
    const freshnessSeconds = updatedMs == null ? null : Math.max(0, Math.round((now - updatedMs) / 1000));
    const throughputPerHour = completed > 0 && elapsedSeconds && elapsedSeconds > 0 ? completed / (elapsedSeconds / 3600) : null;
    const etaSeconds = throughputPerHour && total > completed ? Math.round(((total - completed) / throughputPerHour) * 3600) : null;
    const completedMarker = selectedRun?.completed ?? readOptional(join(runtimeDir, "tracked-audit.completed"));
    const failedMarker = selectedRun?.failed ?? readOptional(join(runtimeDir, "tracked-audit.failed"));
    const nominallyRunning = ["quick", "deep", "publishing", "running"].includes(rawStatus);
    const status: QualityActivity["status"] = failedMarker
      ? "failed"
      : nominallyRunning && freshnessSeconds != null && freshnessSeconds <= 300
          ? "running"
        : nominallyRunning
            ? "stale"
          : completedMarker || rawStatus === "completed"
            ? "completed"
            : "idle";
    const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 1000) / 10) : status === "completed" ? 100 : 0;
    return {
      available: Boolean(log || existsSync(runtimeDir)),
      status,
      phase,
      phaseLabel: phase === "deep" ? "Diepe bronanalyse" : phase === "metadata" ? "Metadata-analyse" : phase === "publishing" ? "Rapport publiceren" : "Auditor in rust",
      completed,
      total,
      percent,
      currentFile,
      startedAt: startedMs == null ? null : new Date(startedMs).toISOString(),
      updatedAt: updatedMs == null ? null : new Date(updatedMs).toISOString(),
      elapsedSeconds,
      etaSeconds,
      throughputPerHour: throughputPerHour == null ? null : Math.round(throughputPerHour * 10) / 10,
      freshnessSeconds,
    };
  }

  return { read };
}

export type QualityActivityService = ReturnType<typeof createQualityActivityService>;
