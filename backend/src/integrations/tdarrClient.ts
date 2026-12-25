import { z } from "zod";

import { mapMediaPath, normalizeMediaPath, pathIsInside, type PathMapping } from "../domain/pathMappings";
import type { PreservationReasonCode } from "../domain/preservation";
import { tdarrFlowIdentity } from "../domain/tdarrFlowIdentity";
import { explainRefusedRedirect } from "./redirectRefusal";

const statusSchema = z.object({
  status: z.string(),
  version: z.string(),
  uptime: z.number().optional(),
}).passthrough();

const librarySchema = z.object({
  _id: z.string().min(1),
  name: z.string().min(1),
  folder: z.string().min(1),
  flowId: z.string().optional(),
}).passthrough();

const flowSchema = z.object({
  _id: z.string().min(1),
  flowPlugins: z.array(z.object({
    id: z.string(),
    fpEnabled: z.boolean().optional(),
    inputsDB: z.object({ code: z.string().optional() }).passthrough().optional(),
  }).passthrough()).default([]),
  flowEdges: z.array(z.object({
    source: z.string(),
    sourceHandle: z.string().optional(),
    target: z.string(),
  }).passthrough()).default([]),
}).passthrough();

const QUALITY_REPORTER_VERSION = "media-fidelity-reporter-2026.11";
const ADAPTIVE_EVIDENCE_VERSION = "media-fidelity-adaptive-evidence-2026.09";
const DYNAMIC_HDR_POLICY_VERSION = "media-fidelity-hdr10-fallback-2026.10";
const SDR_COLOR_NORMALIZATION_VERSION = "media-fidelity-sdr-yuv-gbr-normalization-2026.12";
const COMPARISON_CALIBRATION_VERSION = "media-fidelity-comparison-calibration-2026.14";
const ANALYSIS_BUDGET_VERSION = "media-fidelity-analysis-budget-2026.15";
const FINAL_QUALITY_MARGIN_VERSION = "media-fidelity-final-quality-margin-2026.24";
const MEANINGFUL_CONTENT_LIGHT_VERSION = "media-fidelity-meaningful-content-light-2026.12";
const OUTPUT_SIZE_PRESERVATION_VERSION = "media-fidelity-output-size-preservation-2026.12";

const fileRecordSchema = z.object({
  _id: z.string().optional(),
  DB: z.string().optional(),
  file: z.string().optional(),
  HealthCheck: z.string().optional(),
  TranscodeDecisionMaker: z.string().optional(),
  video_codec_name: z.string().optional(),
  oldSize: z.number().optional(),
  newSize: z.number().optional(),
  newVsOldRatio: z.number().optional(),
  lastTranscodeDate: z.number().optional(),
}).passthrough();

const jobRecordSchema = z.object({
  _id: z.string(),
  start: z.number(),
  end: z.number().default(0),
  duration: z.number().default(0),
  file: z.string(),
  DB: z.string().optional(),
  nodeNames: z.array(z.string()).default([]),
  status: z.string().default(""),
  job: z.object({ type: z.string().optional() }).passthrough().optional(),
}).passthrough();

const jobsResponseSchema = z.object({
  array: z.array(jobRecordSchema),
  totalCount: z.number().int().nonnegative(),
}).passthrough();

const jobReportSchema = z.object({
  text: z.string().optional(),
  jobReportExists: z.boolean().optional(),
}).passthrough();

export type TdarrLibrary = { id: string; name: string; folder: string };
type TdarrLibraryWithFlow = TdarrLibrary & { flowId: string | null };
export type TdarrQueueCandidate = { id: number; title: string; path: string };
export type TdarrQueueTarget = TdarrQueueCandidate & {
  tdarrPath: string;
  libraryId: string;
  libraryName: string;
  indexed: boolean;
  tdarrDecision: string | null;
};
export type TdarrConnection = {
  configured: true;
  reachable: boolean;
  status: string;
  version: string | null;
  checkedAt: string;
  libraries: TdarrLibrary[];
  nodes: Array<{
    id: string;
    name: string;
    paused: boolean;
    workers: number;
    activeWorkers: number;
    gpuWorkers: number;
    cpuWorkers: number;
    healthCheckWorkers: number;
    active?: Array<{
      id: string;
      type: string;
      file: string | null;
      progress: number | null;
      fps: number | null;
      eta: string | null;
      stage: string | null;
      startedAt: string | null;
      sourceSizeBytes: number | null;
      outputSizeBytes: number | null;
    }>;
  }>;
  gpu?: GpuTelemetry;
  qualityReporting: {
    ready: boolean;
    configuredFlows: number;
    requiredFlows: number;
    missingLibraries: string[];
    error: string | null;
    flowContracts?: Array<ReturnType<typeof tdarrFlowIdentity>>;
  };
  problems?: TdarrProblem[];
  problemDiagnostics?: { configured: boolean; available: boolean; error: string | null };
  error: string | null;
};
export type TdarrProblem = {
  jobId: string;
  file: string;
  title: string;
  libraryId: string | null;
  nodeName: string | null;
  status: "error" | "cancelled";
  startedAt: string;
  completedAt: string | null;
  durationSeconds: number | null;
  reasonCode: "webhook-timeout" | "quality-threshold" | "quality-gate" | "source-changed" | "quality-analysis" | "arr-notify" | "encoder" | "source-damaged" | "source-irregular" | "storage-full" | "gpu-memory" | "cancelled" | "unknown";
  summary: string;
  technicalDetail: string | null;
  action: string;
  reportAvailable: boolean;
};
export type GpuTelemetry = {
  configured: boolean;
  available: boolean;
  updatedAt: string | null;
  devices: Array<{
    id: string;
    name: string;
    utilization: number;
    memoryUsedMb: number;
    memoryTotalMb: number;
    temperatureC: number;
    powerDrawW: number;
    powerLimitW: number;
    encoderUtilization: number;
    decoderUtilization: number;
    fanSpeed: number | null;
  }>;
  error: string | null;
};
export type TdarrObservedStatus = {
  status: "scanning" | "queued" | "processing" | "completed" | "failed" | "unknown";
  detail: string;
  codec: string | null;
  preservationReason?: PreservationReasonCode | null;
};

export type TdarrQueueDeliveryState = "not-submitted" | "indeterminate";

export class TdarrQueueHandoffError extends Error {
  readonly deliveryState: TdarrQueueDeliveryState;

  constructor(message: string, deliveryState: TdarrQueueDeliveryState, options?: ErrorOptions) {
    super(message, options);
    this.name = "TdarrQueueHandoffError";
    this.deliveryState = deliveryState;
  }
}

// hasVideo comes from Tdarr's own probe data; null when Tdarr has none.
export type TdarrRecoveryFile = { tdarrPath: string; sourcePath: string | null; status: string; hasVideo?: boolean | null };
// How a stale Tdarr error entry is closed once the dashboard has the final verdict.
// "remove" only drops Tdarr's index entry for a file that no longer exists; it never deletes media.
export type TdarrErrorSettlement = "success" | "not-required" | "remove";
export type TdarrClient = {
  getGlobalPause?: () => Promise<{ paused: boolean; reason: "manual" | "cache" | null }>;
  getRecoveryFiles?: () => Promise<TdarrRecoveryFile[]>;
  settleErrorFile?: (tdarrPath: string, settlement: TdarrErrorSettlement) => Promise<"settled" | "changed" | "not-found">;
  checkConnection: () => Promise<TdarrConnection>;
  setNodePaused?: (nodeId: string, paused: boolean) => Promise<{ node: TdarrConnection["nodes"][number]; changed: boolean } | null>;
  preflight: (items: TdarrQueueCandidate[]) => Promise<TdarrQueueTarget[]>;
  queue: (targets: TdarrQueueTarget[]) => Promise<void>;
  getFileStatus: (tdarrPath: string) => Promise<TdarrObservedStatus>;
  getRuntime?: () => Promise<Pick<TdarrConnection, "nodes" | "gpu" | "problems" | "problemDiagnostics">>;
  getFailureCause?: (tdarrPath: string, notBefore: string) => Promise<TdarrFailureCause | null>;
};

// Raise when classifyProblem changes meaning, so stored causes are re-checked.
// 5 (14 Nov 2026): only input-side decoder/demuxer lines count as source damage.
// 7 (24 Dec 2026): a full graphics card is no longer reported as an encoder failure.
export const FAILURE_CLASSIFIER_VERSION = 7;

export type TdarrFailureCause = Pick<TdarrProblem, "jobId" | "reasonCode" | "summary" | "technicalDetail" | "action"> & { startedAt: string };

type TdarrClientOptions = {
  baseUrl: string;
  apiKey?: string | null;
  timeoutMs?: number;
  queueConfirmationAttempts?: number;
  queueConfirmationDelayMs?: number;
  pathMappings: PathMapping[];
  fetchImpl?: typeof fetch;
  gpuTelemetryWsUrl?: string | null;
  now?: () => number;
  problemCacheTtlMs?: number;
  problemRetryTtlMs?: number;
};

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toIsoTimestamp(value: unknown): string | null {
  const timestamp = finiteNumber(value);
  return timestamp == null ? null : new Date(timestamp).toISOString();
}

function etaSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const clock = value.trim().match(/^(\d+):([0-5]\d):([0-5]\d)$/);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const compact = value.trim().match(/^(\d+(?:\.\d+)?)\s*([smhd])$/i);
  if (!compact) return null;
  const multiplier = { s: 1, m: 60, h: 3600, d: 86400 }[compact[2]!.toLowerCase() as "s" | "m" | "h" | "d"];
  return Number(compact[1]) * multiplier;
}

function normalizeWorkerProgress(worker: Record<string, unknown>) {
  const progress = finiteNumber(worker.percentage);
  const fps = finiteNumber(worker.fps);
  const eta = typeof worker.ETA === "string" ? worker.ETA : null;
  const startedAt = finiteNumber(worker.startTime);
  const elapsedSeconds = startedAt == null ? null : Math.max(0, (Date.now() - startedAt) / 1000);
  const reportedEtaSeconds = etaSeconds(eta);
  const contradictory = progress != null && progress <= 0.1 && fps != null && fps > 0
    && elapsedSeconds != null && elapsedSeconds >= 10 * 60 && reportedEtaSeconds != null
    && reportedEtaSeconds > Math.max(7 * 86400, elapsedSeconds * 20);
  return { progress: contradictory ? null : progress, fps, eta: contradictory ? null : eta };
}

/**
 * GPU telemetry costs a fresh WebSocket handshake per reading. The live
 * operations view polls every few seconds per open browser tab, so one reading
 * is shared across all callers inside a short window, concurrent callers join
 * the in-flight read, and a failed refresh keeps serving the last good value.
 */
export function createGpuTelemetryCache(
  read: () => Promise<GpuTelemetry>,
  options: { ttlMs: number; now?: () => number },
): { read: () => Promise<GpuTelemetry> } {
  const now = options.now ?? Date.now;
  let cached: { value: GpuTelemetry; expiresAt: number } | null = null;
  let inFlight: Promise<GpuTelemetry> | null = null;

  return {
    async read() {
      if (cached && cached.expiresAt > now()) return cached.value;
      if (inFlight) return inFlight;
      inFlight = read()
        .then((value) => {
          cached = { value, expiresAt: now() + options.ttlMs };
          return value;
        })
        .catch((error: unknown) => {
          if (cached) return cached.value;
          throw error;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

/**
 * How long the first GPU-Hot measurement may take. GPU-Hot starts its monitor loop and nvidia-smi only when a client
 * connects; under encoder load that first sample was measured at up to 2.7 s (18 Dec 2026), which the former 2.5 s
 * limit turned into a false "NVIDIA-GPU niet beschikbaar" blocker. A monitor that reports no valid device still blocks
 * at once; only a slow answer gets more time.
 */
export const GPU_TELEMETRY_TIMEOUT_MS = 6_000;

async function readGpuTelemetry(url: string | null | undefined): Promise<GpuTelemetry> {
  if (!url) return { configured: false, available: false, updatedAt: null, devices: [], error: null };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: GpuTelemetry) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(value);
    };
    const socket = new WebSocket(url);
    const timer = setTimeout(() => finish({ configured: true, available: false, updatedAt: null, devices: [], error: "GPU-telemetrie reageerde niet tijdig" }), GPU_TELEMETRY_TIMEOUT_MS);
    socket.onerror = () => finish({ configured: true, available: false, updatedAt: null, devices: [], error: "GPU-telemetrie is niet bereikbaar" });
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as Record<string, unknown>;
        const rawDevices = typeof payload.gpus === "object" && payload.gpus !== null ? payload.gpus as Record<string, unknown> : {};
        const devices = Object.entries(rawDevices).flatMap(([id, raw]) => {
          if (typeof raw !== "object" || raw === null) return [];
          const gpu = raw as Record<string, unknown>;
          const utilization = finiteNumber(gpu.utilization);
          const memoryUsedMb = finiteNumber(gpu.memory_used);
          const memoryTotalMb = finiteNumber(gpu.memory_total);
          const temperatureC = finiteNumber(gpu.temperature);
          const powerDrawW = finiteNumber(gpu.power_draw);
          const powerLimitW = finiteNumber(gpu.power_limit);
          const encoderUtilization = finiteNumber(gpu.encoder_utilization);
          const decoderUtilization = finiteNumber(gpu.decoder_utilization);
          const fanSpeed = finiteNumber(gpu.fan_speed);
          // NVIDIA/GPU-Hot may omit an unsupported fan sensor. Its absence
          // says nothing about device availability; preserve it as unknown.
          if ([utilization, memoryUsedMb, memoryTotalMb, temperatureC, powerDrawW, powerLimitW, encoderUtilization, decoderUtilization].some((value) => value == null)) return [];
          return [{
            id,
            name: typeof gpu.name === "string" ? gpu.name : `GPU ${id}`,
            utilization: utilization!, memoryUsedMb: memoryUsedMb!, memoryTotalMb: memoryTotalMb!, temperatureC: temperatureC!,
            powerDrawW: powerDrawW!, powerLimitW: powerLimitW!, encoderUtilization: encoderUtilization!, decoderUtilization: decoderUtilization!, fanSpeed,
          }];
        });
        finish({ configured: true, available: devices.length > 0, updatedAt: new Date().toISOString(), devices, error: devices.length > 0 ? null : "GPU-monitor leverde geen geldige apparaten" });
      } catch {
        finish({ configured: true, available: false, updatedAt: null, devices: [], error: "GPU-monitor leverde ongeldige data" });
      }
    };
  });
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

const MAX_TDARR_RESPONSE_BYTES = 5 * 1024 * 1024;

async function readBoundedResponse(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_TDARR_RESPONSE_BYTES) {
    throw new Error("Tdarr response exceeds the size limit");
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_TDARR_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Tdarr response exceeds the size limit");
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}

function readJson(body: string, label: string, allowEmpty = false): unknown | null {
  if (body.trim().length === 0) {
    if (allowEmpty) return null;
    throw new Error(`Tdarr ${label} returned an empty response`);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(`Tdarr ${label} returned invalid JSON`);
  }
}

function mapTdarrStatus(record: z.infer<typeof fileRecordSchema> | null): TdarrObservedStatus {
  if (!record?._id) return { status: "scanning", detail: "Waiting for Tdarr to index the file", codec: null };
  const detail = record.TranscodeDecisionMaker?.trim() || "Indexed by Tdarr";
  const value = detail.toLowerCase();
  if (value.includes("error") || value.includes("cancel")) return { status: "failed", detail, codec: record.video_codec_name ?? null };
  if (value.includes("processing")) return { status: "processing", detail, codec: record.video_codec_name ?? null };
  const codec = record.video_codec_name?.toLowerCase() ?? null;
  if (value.includes("not required")) {
    if (codec !== "av1") {
      return {
        status: codec ? "failed" : "unknown",
        detail: codec
          ? "Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen."
          : "Tdarr meldt dat omzetting niet nodig was, maar leverde geen codec om het eindresultaat te bevestigen.",
        codec,
        ...(codec ? { preservationReason: "legacy-unspecified" as const } : {}),
      };
    }
    return { status: "completed", detail, codec };
  }
  if (value.includes("success") || value.includes("accepted")) {
    if (codec && codec !== "av1") return { status: "failed", detail: `${detail}; output codec is ${codec}, not AV1`, codec };
    return { status: "completed", detail, codec };
  }
  if (value.includes("queue")) return { status: "queued", detail, codec: record.video_codec_name ?? null };
  return { status: "unknown", detail, codec: record.video_codec_name ?? null };
}

function queueEvidenceFingerprint(record: z.infer<typeof fileRecordSchema> | null): string | null {
  if (!record?._id) return null;
  return JSON.stringify({
    decision: record.TranscodeDecisionMaker?.trim() ?? null,
    codec: record.video_codec_name?.toLowerCase() ?? null,
    lastTranscodeDate: record.lastTranscodeDate ?? null,
    oldSize: record.oldSize ?? null,
    newSize: record.newSize ?? null,
    newVsOldRatio: record.newVsOldRatio ?? null,
  });
}

function isBusyDecision(record: z.infer<typeof fileRecordSchema> | null): boolean {
  const decision = record?.TranscodeDecisionMaker?.trim().toLowerCase() ?? "";
  return decision.includes("queued") || decision.includes("processing");
}

function wait(delayMs: number): Promise<void> {
  return delayMs <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, delayMs));
}

// Tdarr plugin logs can echo Arr URLs or headers with credentials (e.g. a
// notify step's ?apikey=). Never surface or persist those values.
export function redactSecrets(text: string): string {
  return text
    .replace(/([?&](?:api_?key|apikey|token|access_token|password|pass|secret)=)[^&\s"']+/gi, "$1[verborgen]")
    .replace(/((?:x-api-key|authorization|api-?key|token|password)["']?\s*[:=]\s*["']?(?:bearer\s+)?)(?!\[verborgen\])[^\s"',;}&]+/gi, "$1[verborgen]");
}

function classifyProblem(status: string, reportText: string | null): Pick<TdarrProblem, "status" | "reasonCode" | "summary" | "technicalDetail" | "action"> {
  // Tdarr embeds complete plugin code and file objects in reports. Classify actual
  // log messages, not error strings inside code that was never executed.
  const messages = (reportText ?? "").split(/\r?\n/)
    .map(line => line.replace(/^\S+\s+\S+:Node\[[^\]]*\]:Worker\[[^\]]*\]:/, "").trim())
    .filter(line => line.length < 1500 && !['[', '{', '"', 'fileVfileVersionLogJSONString:'].some(prefix => line.startsWith(prefix)));
  const source = `${status}\n${messages.join("\n")}`;
  const lower = source.toLowerCase();
  const statusLower = status.toLowerCase();
  const errorLines = messages
    .filter((line) => /error|failed|timed out|cancel|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT/i.test(line))
    .slice(-4)
    .map((line) => line.replace(/^\S+\s+/, "").trim());
  const decisive = messages.filter(line => /Adaptieve kwaliteitsanalyse mislukt:/i.test(line)).at(-1)
    ?? messages.filter(line => /Media Fidelity rejected and recorded:|Media Fidelity failure recorded:|TypeError:|ReferenceError:/i.test(line)).at(-1);
  const rawDetail = decisive ? decisive.slice(0, 900) : errorLines.length > 0 ? errorLines.join(" · ").slice(0, 900) : status || null;
  const technicalDetail = rawDetail === null ? null : redactSecrets(rawDetail);
  if (statusLower.includes("cancel")) return {
    status: "cancelled", reasonCode: "cancelled", summary: "De verwerking werd geannuleerd voordat een veilig eindresultaat was bereikt.", technicalDetail,
    action: "Controleer of dit bewust gebeurde; bied het bestand anders opnieuw aan nadat de worker en vrije schijfruimte zijn nagekeken.",
  };
  // Before every other cause: a full disk also breaks the encoder, the reporter and the replacement, and none of those is to blame.
  // FFmpeg's own output lines start with a bracket ("[out#0/matroska @ ..]"), which the message filter above skips.
  const outputLines = (reportText ?? "").split(/\r?\n/)
    .map(line => line.replace(/^\S+\s+\S+:Node\[[^\]]*\]:Worker\[[^\]]*\]:/, "").replace(/^\S+Z\s+/, "").trim())
    .filter(line => line.length < 1500 && /^\[(?:out#|[vas]ost#|matroska|mp4)/i.test(line));
  const diskFull = [...messages, ...outputLines].find(line => /\bENOSPC: no space left on device|(?:^|[:\s])No space left on device\b/i.test(line));
  if (diskFull) return {
    status: "error", reasonCode: "storage-full", summary: "De schijf was vol; het origineel is niet vervangen.",
    technicalDetail: redactSecrets(diskFull.replace(/^\S+Z\s+/, "").slice(0, 900)),
    action: "Maak ruimte vrij op de pool of schijven van de mediamap. Daarna wordt het bestand vanzelf opnieuw aangeboden, hooguit twee keer.",
  };
  if (lower.includes("webhook") && (lower.includes("timed out") || lower.includes("timeout"))) return {
    status: "error", reasonCode: "webhook-timeout", summary: "De encodeflow kon het kwaliteitsresultaat niet tijdig aan Media Fidelity melden.", technicalDetail,
    action: "Controleer de dashboardverbinding en webhookbereikbaarheid. Het bronbestand is veilig behouden en kan daarna opnieuw worden aangeboden.",
  };
  // Problems in the source itself: another attempt cannot help, only a new copy.
  // Require an actual input-side log line (input demuxer "[in#..]", decoder). Output
  // muxers ("[out#..]") can print the same
  // "Invalid data" text, and serialized plugin code is not runtime evidence.
  // Strip the Tdarr worker tag ("<ts> <id>:Node[..]:Worker[..]:") or a bare
  // timestamp first; hardware decoders log as e.g. "[hevc_cuvid @ ..]". Encoders
  // ("[av1_nvenc @ ..]") and bitstream filters ("[h264_mp4toannexb @ ..]") are not the source.
  const decodeErrors = (reportText ?? "").split(/\r?\n/)
    .map(line => line.replace(/^\S+\s+\S+:Node\[[^\]]*\]:Worker\[[^\]]*\]:/, "").replace(/^\S+Z\s+/, "").trim())
    .filter(line => line.length < 1500 && /^\[(?:in#|vist#|dec:|(?:h264|hevc|av1|libdav1d|vp[89]|mpeg[124]video|mpeg4|vc1)(?:_(?:cuvid|qsv|v4l2m2m|mediacodec))?\s*@)/i.test(line))
    .filter(line => /Invalid data found when processing input|Error splitting the input into NAL units|Skipping invalid undecodable NALU|corrupt decoded frame|error while decoding MB/i.test(line));
  const sourceAction = "Vervang dit bestand door een nieuwe versie via Sonarr of Radarr. Opnieuw proberen helpt niet; het dashboard verwijdert zelf niets.";
  if (decodeErrors.length > 0 && /FFmpeg failed|Conversion failed|tdarr-flow-failed/i.test(source)) return {
    status: "error", reasonCode: "source-damaged", summary: "De bron is beschadigd: FFmpeg kon de video niet foutloos lezen. Het origineel is niet vervangen.",
    technicalDetail: redactSecrets(decodeErrors.at(-1)!.replace(/^\S+Z\s+/, "").trim().slice(0, 900)), action: sourceAction,
  };
  const truncated = /post-encode-validation-failed[^\n]*durationRatio=([0-9.]+)/i.exec(source);
  if (truncated && Number(truncated[1]) < 0.9) return {
    status: "error", reasonCode: "source-damaged",
    summary: `De AV1-uitvoer werd maar ${Math.round(Number(truncated[1]) * 100)}% van de bronduur: de bron is waarschijnlijk onvolledig of beschadigd. Het origineel is behouden.`,
    technicalDetail, action: sourceAction,
  };
  // Duplicated or missing frames inside a measured sample. A frame-rate metadata
  // mismatch is not listed: that was a measurement limit until frame-alignment
  // 2026.29 and those files must stay retryable.
  if (/Unreliable (?:dist|ref) frame alignment/i.test(source)) return {
    status: "error", reasonCode: "source-irregular",
    summary: "De bron heeft onregelmatige tijdstempels (dubbele, ontbrekende of wisselende frames); de kwaliteit kan niet betrouwbaar gemeten worden. Het origineel is behouden.",
    technicalDetail, action: "Een nieuwe versie van de bron lost dit meestal op. Opnieuw proberen helpt niet.",
  };
  if (/Media Fidelity rejected and recorded: quality-threshold-failed/i.test(source)) return {
    status: "error", reasonCode: "quality-threshold", summary: "De gemeten AV1-uitvoer haalde het kwaliteitsdoel niet; het origineel bleef behouden.", technicalDetail,
    action: "Bekijk de begrensde herpoging of het definitieve behoud in Kwaliteit.",
  };
  if (/Media Fidelity rejected and recorded: post-encode-validation-failed/i.test(source)) return {
    status: "error", reasonCode: "quality-gate", summary: "De kwaliteitsbeveiliging heeft de flow bewust gestopt; het bronbestand is niet vervangen.", technicalDetail,
    action: "Open het kwaliteitsrapport en controleer de meting of rapportage voordat je opnieuw probeert.",
  };
  // Only the decisive and error lines decide the remaining causes: a report
  // mentions ffmpeg in ordinary progress lines, so the whole log is too broad.
  const errorText = [decisive, ...errorLines].filter(Boolean).join("\n");
  // The step that actually failed: the last plugin started before the job ended.
  // Tdarr logs these as "[Step ..] Running Community plugin: ...", which the message
  // filter above skips; the phrase itself only comes from Tdarr, not from plugin code.
  const lastPlugin = (reportText ?? "").split(/\r?\n/).filter(line => /\] Running Community plugin: /.test(line)).at(-1) ?? "";
  if (/notifyRadarrOrSonarr/i.test(lastPlugin) && /error|failed|ECONNREFUSED|status code/i.test(errorText)) return {
    status: "error", reasonCode: "arr-notify", summary: "Alleen de melding aan Sonarr of Radarr mislukte; Tdarr markeerde de job daardoor als fout.", technicalDetail,
    action: "De vervanging kan al bevestigd zijn: gebruik Later geslaagd zodra Sonarr/Radarr het nieuwe bestand kent, in plaats van opnieuw aan te bieden.",
  };
  if (/Source generation changed/i.test(errorText)) return {
    status: "error", reasonCode: "source-changed", summary: "Het bronbestand veranderde tijdens de omzetting; vervanging is bewust geblokkeerd.", technicalDetail,
    action: "Wacht tot de nieuwe bron is gesynchroniseerd en beoordeeld; bied het bestand daarna opnieuw aan.",
  };
  const cudaAllocation = messages.find(line => /^(?:\S+Z\s+)?ffmpeg: .*vmaf_cuda_buffer_alloc: Assertion .* failed\.?$/i.test(line));
  if (cudaAllocation) return {
    status: "error", reasonCode: "quality-analysis", summary: "De GPU kon geen meetbuffer voor VMAF aanmaken. De beeldkwaliteit is nog niet vastgesteld.",
    technicalDetail: redactSecrets(cudaAllocation.slice(0, 900)),
    action: "Controleer de beschikbare GPU-capaciteit en gelijktijdige GPU-taken voordat je de meting opnieuw uitvoert.",
  };
  if (/Adaptieve kwaliteitsanalyse mislukt|ab-av1/i.test(errorText)) return {
    status: "error", reasonCode: "quality-analysis", summary: "De adaptieve kwaliteitsanalyse (ab-av1) is mislukt voordat een veilige instelling gevonden werd.", technicalDetail,
    action: "Controleer de technische melding van ab-av1 en de bron; het origineel is niet vervangen.",
  };
  if (/ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT|socket hang up/i.test(errorText) && /:8989|:7878|sonarr|radarr/i.test(errorText)) return {
    status: "error", reasonCode: "arr-notify", summary: "De melding aan Sonarr of Radarr mislukte; Tdarr markeerde de job daardoor als fout.", technicalDetail,
    action: "Controleer of Sonarr/Radarr toen bereikbaar was en gebruik Bewijs controleren om na te gaan of de vervanging toch geslaagd is, voordat je opnieuw aanbiedt.",
  };
  // A flow that reaches the failure reporter without its own message after FFmpeg
  // itself failed is an encoder failure, not a quality decision.
  const ffmpegFailure = messages.filter(line => /Running FFmpeg failed|Error: FFmpeg failed|Conversion failed!|Empty output stream/i.test(line));
  if (/failure recorded: ffmpeg-encode-failed/i.test(errorText) || (/failure recorded: tdarr-flow-failed/i.test(errorText) && ffmpegFailure.length > 0)) {
    // Other programs share the graphics card. Only FFmpeg's own lines count ("[av1_nvenc @ ..] ..."), not plugin code.
    const gpuMemoryFull = (reportText ?? "").split(/\r?\n/)
      .map(line => line.replace(/^\S+\s+\S+:Node\[[^\]]*\]:Worker\[[^\]]*\]:/, "").replace(/^\S+Z\s+/, "").trim())
      .find(line => line.length < 1500 && /^\[\w+ @ [^\]]+\].*(?:CUDA_ERROR_OUT_OF_MEMORY|(?:InitializeEncoder|OpenEncodeSession(?:Ex)?) failed: out of memory)/i.test(line));
    if (gpuMemoryFull) return {
      status: "error", reasonCode: "gpu-memory", summary: "Het geheugen van de grafische kaart was vol, dus de omzetting kon niet starten. Het origineel is niet vervangen.",
      technicalDetail: redactSecrets(gpuMemoryFull.slice(0, 900)),
      action: "Aan het bestand mankeert niets. Het wordt later vanzelf opnieuw aangeboden, hooguit zes keer. Gebeurt dit vaak, kijk dan welke programma's de grafische kaart bezet houden.",
    };
    const emptyStreams = ffmpegFailure.filter(line => /Empty output stream/i.test(line)).length;
    return {
      status: "error", reasonCode: "encoder",
      summary: emptyStreams > 0
        ? "FFmpeg stopte omdat uitvoerstreams leeg bleven (zoals lettertype-bijlagen); het origineel is niet vervangen."
        : "De encoder of mediaverwerking is technisch mislukt.",
      technicalDetail: ffmpegFailure.length === 0 ? technicalDetail
        : redactSecrets(`${ffmpegFailure.filter(line => !/Empty output stream/i.test(line)).slice(-2).join(" · ")}${emptyStreams > 0 ? ` · ${emptyStreams}× Empty output stream` : ""}`.slice(0, 900)),
      action: "Dit is een technische encodefout, geen kwaliteitsoordeel. Controleer de streams van de bron voordat je opnieuw probeert.",
    };
  }
  if (/failure recorded: source-corrupt/i.test(errorText)) return {
    status: "error", reasonCode: "source-damaged", summary: "De bron is beschadigd: ffprobe kon het bestand niet foutloos lezen. Het origineel is niet vervangen.", technicalDetail, action: sourceAction,
  };
  const gpuUnavailable = messages.find(line => /webhook overgeslagen wegens GPU\/CUDA-infrastructuurfout/i.test(line));
  if (gpuUnavailable) return {
    status: "error", reasonCode: "encoder", summary: "De GPU was niet beschikbaar; er is niets omgezet en het bestand kan later opnieuw.", technicalDetail: gpuUnavailable.slice(0, 900),
    action: "Controleer of de Tdarr-node de GPU ziet. Aan het bestand zelf mankeert niets.",
  };
  if (/Media Fidelity failure recorded: replacement-failed/i.test(errorText)) return {
    status: "error", reasonCode: "unknown", summary: "De omzetting was goedgekeurd, maar het origineel kon niet worden vervangen; het is behouden.", technicalDetail,
    action: "Controleer de vrije ruimte en de rechten van de mediamap. Daarna wordt het bestand vanzelf opnieuw aangeboden, hooguit twee keer.",
  };
  if (/Media Fidelity failure recorded:/i.test(errorText)) return {
    status: "error", reasonCode: "quality-gate", summary: "De kwaliteitsbeveiliging heeft de flow bewust gestopt; het bronbestand is niet vervangen.", technicalDetail,
    action: "Open het kwaliteitsrapport en controleer de vastgelegde reden voordat je opnieuw probeert.",
  };
  if (/ffmpeg|nvenc|encoder|conversion failed/i.test(errorText)) return {
    status: "error", reasonCode: "encoder", summary: "De encoder of mediaverwerking is technisch mislukt.", technicalDetail,
    action: "Controleer de laatste technische melding, GPU-worker en vrije transcoderuimte voordat je opnieuw probeert.",
  };
  return {
    status: "error", reasonCode: "unknown", summary: "Tdarr heeft deze job zonder bruikbaar eindresultaat afgesloten.", technicalDetail,
    action: "Bekijk de technische melding en controleer worker, flow en bronbestand voordat je opnieuw probeert.",
  };
}

export function createTdarrClient(options: TdarrClientOptions): TdarrClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const queueConfirmationAttempts = Math.max(1, Math.trunc(options.queueConfirmationAttempts ?? 10));
  const queueConfirmationDelayMs = Math.max(0, Math.trunc(options.queueConfirmationDelayMs ?? 500));
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const problemCacheTtlMs = Math.max(1, Math.trunc(options.problemCacheTtlMs ?? 5 * 60_000));
  const problemRetryTtlMs = Math.max(1, Math.trunc(options.problemRetryTtlMs ?? 30_000));
  type ProblemState = { problems: TdarrProblem[]; problemDiagnostics: { configured: boolean; available: boolean; error: string | null } };
  let problemCache: { expiresAt: number; value: ProblemState } | null = null;
  let problemRefresh: Promise<ProblemState> | null = null;
  const gpuTelemetry = createGpuTelemetryCache(() => readGpuTelemetry(options.gpuTelemetryWsUrl), { ttlMs: 10_000 });

  async function request(path: string, init: RequestInit = {}): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        redirect: "error",
        signal: controller.signal,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(options.apiKey ? { "x-api-key": options.apiKey } : {}),
          ...init.headers,
        },
      });
      if (!response.ok) throw new Error(`Tdarr returned HTTP ${response.status}`);
      return await readBoundedResponse(response);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw new Error("Tdarr request timed out", { cause: error });
      throw explainRefusedRedirect(error, "Tdarr");
    } finally {
      clearTimeout(timeout);
    }
  }

  async function getLibraries(): Promise<TdarrLibraryWithFlow[]> {
    const response = await request("/api/v2/cruddb", {
      method: "POST",
      body: JSON.stringify({ data: { collection: "LibrarySettingsJSONDB", mode: "getAll" } }),
    });
    return z.array(librarySchema).parse(await readJson(response, "library lookup")).map((library) => ({
      id: library._id,
      name: library.name,
      folder: normalizeMediaPath(library.folder),
      flowId: library.flowId?.trim() || null,
    }));
  }

  async function getQualityReporting(libraries: TdarrLibraryWithFlow[]): Promise<TdarrConnection["qualityReporting"]> {
    const requiredFlowIds = [...new Set(libraries.flatMap((library) => library.flowId ? [library.flowId] : []))];
    try {
      const response = await request("/api/v2/cruddb", {
        method: "POST",
        body: JSON.stringify({ data: { collection: "FlowsJSONDB", mode: "getAll" } }),
      });
      const flows = z.array(flowSchema).parse(await readJson(response, "Flow lookup"));
      const configured = new Set(flows.filter((flow) => {
        const reporterEnabled = flow.flowPlugins.some((plugin) => plugin.id === "reportMediaFidelityQuality" && plugin.fpEnabled !== false);
        const preservationReporterEnabled = flow.flowPlugins.some((plugin) => plugin.id === "reportMediaFidelityPreservation" && plugin.fpEnabled !== false);
        const failureReporterEnabled = flow.flowPlugins.some((plugin) => plugin.id === "reportMediaFidelityFailure" && plugin.fpEnabled !== false);
        const reportersCurrent = ["reportMediaFidelityQuality", "reportMediaFidelityPreservation", "reportMediaFidelityFailure"]
          .every((id) => flow.flowPlugins.some((plugin) => plugin.id === id && plugin.inputsDB?.code?.includes(QUALITY_REPORTER_VERSION)));
        const adaptiveEvidenceCurrent = flow.flowPlugins.some((plugin) => plugin.id === "adaptiveVmafCq97"
          && plugin.inputsDB?.code?.includes(ADAPTIVE_EVIDENCE_VERSION)
          && plugin.inputsDB.code.includes(DYNAMIC_HDR_POLICY_VERSION)
          && plugin.inputsDB.code.includes(SDR_COLOR_NORMALIZATION_VERSION)
          && plugin.inputsDB.code.includes(COMPARISON_CALIBRATION_VERSION)
          && plugin.inputsDB.code.includes(ANALYSIS_BUDGET_VERSION)
          && plugin.inputsDB.code.includes("media-fidelity-balanced-quality-2026.16")
          && /media-fidelity-quality-retry-2026\.(23|31|32)\b/.test(plugin.inputsDB.code)
          && plugin.inputsDB.code.includes("media-fidelity-quality-search-2026.22")
          && plugin.inputsDB.code.includes(FINAL_QUALITY_MARGIN_VERSION)
          && plugin.inputsDB.code.includes(MEANINGFUL_CONTENT_LIGHT_VERSION));
        const validatorCurrent = flow.flowPlugins.some((plugin) => plugin.id === "validateAv1HdrMetadata"
          && plugin.fpEnabled !== false
          && plugin.inputsDB?.code?.includes(MEANINGFUL_CONTENT_LIGHT_VERSION));
        const finalOutputVerified = flow.flowPlugins.some(plugin => plugin.id === "reportMediaFidelityQuality"
          && plugin.inputsDB?.code?.includes("media-fidelity-final-output-2026.16"))
          && flow.flowPlugins.some(plugin => plugin.id === "reportMediaFidelityCompletion" && plugin.fpEnabled !== false
            && plugin.inputsDB?.code?.includes("media-fidelity-completion-2026.13"));
        const replacementExits = flow.flowEdges.filter(edge => edge.source === "xG56Of7cp" && edge.sourceHandle === "1");
        const replacementConfirmed = replacementExits.length === 1 && replacementExits[0]?.target === "reportMediaFidelityCompletion"
          && flow.flowEdges.some(edge => edge.source === "reportMediaFidelityCompletion" && edge.sourceHandle === "4" && edge.target === "reportMediaFidelityFailure");
        const sizePreservationCurrent = flow.flowPlugins.some((plugin) => plugin.id === "markMediaFidelitySizePreservation"
          && plugin.fpEnabled !== false
          && plugin.inputsDB?.code?.includes(OUTPUT_SIZE_PRESERVATION_VERSION));
        const sizeCheckNonPassOutputs = flow.flowEdges.filter((edge) => edge.source === "abUXrdfpu"
          && (edge.sourceHandle === "2" || edge.sourceHandle === "3"));
        const sizePreservationIsGated = sizeCheckNonPassOutputs.length === 2
          && sizeCheckNonPassOutputs.every((edge) => edge.target === "markMediaFidelitySizePreservation")
          && flow.flowEdges.some((edge) => edge.source === "markMediaFidelitySizePreservation" && edge.sourceHandle === "1" && edge.target === "reportMediaFidelityPreservation");
        const receivesVerifiedOutput = flow.flowEdges.some((edge) => edge.target === "reportMediaFidelityQuality");
        const replacementInputs = flow.flowEdges.filter((edge) => edge.target === "xG56Of7cp");
        const replacementIsGated = replacementInputs.length === 1
          && replacementInputs[0]?.source === "reportMediaFidelityQuality"
          && replacementInputs[0]?.sourceHandle === "1";
        const qualityFailureIsReported = flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityQuality" && edge.sourceHandle === "4" && edge.target === "reportMediaFidelityFailure");
        const qualityMissPreservesSource = flow.flowPlugins.some((plugin) => plugin.id === "reportMediaFidelityQuality"
          && plugin.inputsDB?.code?.includes("media-fidelity-quality-preservation-2026.26"))
          && flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityQuality" && edge.sourceHandle === "2" && edge.target === "nlAVmhQV3");
        const preservationIsReported = flow.flowEdges.some((edge) => edge.source === "adaptiveVmafCq97" && edge.sourceHandle === "2" && edge.target === "reportMediaFidelityPreservation")
          && flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityPreservation" && edge.sourceHandle === "1" && edge.target === "nlAVmhQV3")
          && flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityPreservation" && edge.sourceHandle === "4" && edge.target === "reportMediaFidelityFailure");
        const keepOriginalInputs = flow.flowEdges.filter((edge) => edge.target === "nlAVmhQV3");
        const preservationEndsSafely = keepOriginalInputs.filter((edge) => edge.source === "reportMediaFidelityPreservation" && edge.sourceHandle === "1").length === 1
          && keepOriginalInputs.every((edge) => (edge.source === "reportMediaFidelityPreservation" && edge.sourceHandle === "1")
            || (edge.source === "reportMediaFidelityQuality" && edge.sourceHandle === "2")
            || (edge.source === "_72TLHxLc" && edge.sourceHandle === "1"));
        const failureEndsSafely = flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityFailure" && edge.sourceHandle === "1" && edge.target === "zf2We8yim")
          && flow.flowEdges.some((edge) => edge.source === "reportMediaFidelityFailure" && edge.sourceHandle === "4" && edge.target === "zf2We8yim");
        return reporterEnabled && preservationReporterEnabled && failureReporterEnabled && reportersCurrent
          && adaptiveEvidenceCurrent && validatorCurrent && sizePreservationCurrent && sizePreservationIsGated && finalOutputVerified && replacementConfirmed
          && receivesVerifiedOutput && replacementIsGated && qualityFailureIsReported && qualityMissPreservesSource && preservationIsReported && preservationEndsSafely && failureEndsSafely;
      }).map((flow) => flow._id));
      const missingLibraries = libraries
        .filter((library) => !library.flowId || !configured.has(library.flowId))
        .map((library) => library.name);
      return {
        ready: libraries.length > 0 && missingLibraries.length === 0,
        configuredFlows: requiredFlowIds.filter((flowId) => configured.has(flowId)).length,
        requiredFlows: requiredFlowIds.length,
        missingLibraries,
        error: null,
        flowContracts: flows.filter(flow => requiredFlowIds.includes(flow._id)).map(tdarrFlowIdentity),
      };
    } catch (error) {
      return {
        ready: false,
        configuredFlows: 0,
        requiredFlows: requiredFlowIds.length,
        missingLibraries: libraries.map((library) => library.name),
        error: error instanceof Error ? error.message : "Tdarr Flow readiness check failed",
      };
    }
  }

  async function getNodes(): Promise<TdarrConnection["nodes"]> {
    const response = await request("/api/v2/get-nodes");
    const payload = z.record(z.string(), z.unknown()).parse(await readJson(response, "node lookup"));
    return Object.entries(payload).map(([id, raw]) => {
      const node = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
      const activeWorkers = typeof node.workers === "object" && node.workers !== null ? Object.keys(node.workers).length : 0;
      const limits = typeof node.workerLimits === "object" && node.workerLimits !== null
        ? node.workerLimits as Record<string, unknown>
        : {};
      const limit = (key: string) => typeof limits[key] === "number" && Number.isFinite(limits[key])
        ? Math.max(0, Math.trunc(limits[key] as number))
        : 0;
      const gpuWorkers = limit("transcodegpu");
      const cpuWorkers = limit("transcodecpu");
      const configuredWorkers = gpuWorkers + cpuWorkers;
      const workers = typeof node.workers === "object" && node.workers !== null ? node.workers as Record<string, unknown> : {};
      const fallbackTranscodeWorkers = Object.values(workers).filter((rawWorker) => {
        if (!rawWorker || typeof rawWorker !== "object") return true;
        const type = (rawWorker as Record<string, unknown>).workerType;
        return typeof type !== "string" || !type.startsWith("healthcheck");
      }).length;
      return {
        id,
        name: typeof node.nodeName === "string" ? node.nodeName : id,
        paused: node.nodePaused === true,
        workers: configuredWorkers > 0 ? configuredWorkers : fallbackTranscodeWorkers,
        activeWorkers,
        gpuWorkers,
        cpuWorkers,
        healthCheckWorkers: limit("healthcheckgpu") + limit("healthcheckcpu"),
        active: Object.entries(workers).flatMap(([workerId, rawWorker]) => {
          if (typeof rawWorker !== "object" || rawWorker === null) return [];
          const worker = rawWorker as Record<string, unknown>;
          const sourceSizeGb = finiteNumber(worker.sourcefileSizeInGbytes);
          const outputSizeGb = finiteNumber(worker.outputFileSizeInGbytes);
          const telemetry = normalizeWorkerProgress(worker);
          return [{
            id: workerId,
            type: typeof worker.workerType === "string" ? worker.workerType : "worker",
            file: typeof worker.file === "string" ? worker.file : null,
            progress: telemetry.progress,
            fps: telemetry.fps,
            eta: telemetry.eta,
            stage: typeof worker.status === "string" ? worker.status : null,
            startedAt: toIsoTimestamp(worker.startTime),
            sourceSizeBytes: sourceSizeGb == null ? null : Math.round(sourceSizeGb * 1_000_000_000),
            outputSizeBytes: outputSizeGb == null ? null : Math.round(outputSizeGb * 1_000_000_000),
          }];
        }),
      };
    });
  }

  async function setNodePaused(nodeId: string, paused: boolean) {
    const current = (await getNodes()).find((node) => node.id === nodeId);
    if (!current) return null;
    if (current.paused === paused) return { node: current, changed: false };
    await request("/api/v2/update-node", {
      method: "POST",
      body: JSON.stringify({ data: { nodeID: nodeId, nodeUpdates: { nodePaused: paused } } }),
    });
    const updated = (await getNodes()).find((node) => node.id === nodeId);
    if (!updated || updated.paused !== paused) throw new Error("Tdarr node state did not match the requested pause setting");
    return { node: updated, changed: true };
  }

  async function getFileRecord(tdarrPath: string): Promise<z.infer<typeof fileRecordSchema> | null> {
    const response = await request("/api/v2/cruddb", {
      method: "POST",
      body: JSON.stringify({ data: { collection: "FileJSONDB", mode: "getById", docID: tdarrPath } }),
    });
    const payload = await readJson(response, "file lookup", true);
    if (payload == null || (typeof payload === "object" && Object.keys(payload as object).length === 0)) return null;
    return fileRecordSchema.parse(payload);
  }

  async function getJobReport(jobId: string): Promise<{ text: string | null; available: boolean; unreachable?: boolean }> {
    try {
      const response = await request(`/api/v2/job-reports/${encodeURIComponent(jobId)}`);
      const parsed = jobReportSchema.parse(await readJson(response, "job report"));
      return { text: parsed.text ?? null, available: parsed.jobReportExists === true };
    } catch (error) {
      // A purged report answers 404 and stays that way; everything else may be transient.
      if (error instanceof Error && /HTTP 404/.test(error.message)) return { text: null, available: false };
      return { text: null, available: false, unreachable: true };
    }
  }

  async function getJobs(filters: Array<{ id: string; value: string }>, pageSize: number): Promise<z.infer<typeof jobRecordSchema>[]> {
    const response = await request("/api/v2/client/jobs", {
      method: "POST",
      body: JSON.stringify({
        data: {
          start: 0,
          pageSize,
          filters,
          sorts: [{ id: "start", desc: true }],
          opts: {},
        },
      }),
    });
    return jobsResponseSchema.parse(await readJson(response, "job history")).array;
  }

  // Empty, unfinished records are staging/history placeholders in Tdarr 2.90,
  // including files already marked Not required. Only an explicit status proves
  // that a worker cancelled a transcode.
  const isCancellation = (job: z.infer<typeof jobRecordSchema>) => /cancel/i.test(job.status)
    && job.job?.type?.trim().toLowerCase() === "transcode";
  const isSuccessful = (job: z.infer<typeof jobRecordSchema>) => /success|not required|completed/i.test(job.status);
  const problemPath = (job: z.infer<typeof jobRecordSchema>) => normalizeMediaPath(job.file).toLowerCase();

  async function loadRecentProblems(): Promise<ProblemState> {
    const [errorJobs, recentJobs] = await Promise.all([
      getJobs([{ id: "status", value: "error" }], 24),
      getJobs([], 1_000),
    ]);
    const latestSuccessByPath = new Map<string, number>();
    for (const job of recentJobs) {
      if (!isSuccessful(job)) continue;
      const path = problemPath(job);
      latestSuccessByPath.set(path, Math.max(latestSuccessByPath.get(path) ?? 0, job.start));
    }
    const candidates = [...new Map([
      ...errorJobs.filter((job) => job.status.toLowerCase().includes("error")),
      ...recentJobs.filter(isCancellation),
    ].map((job) => [job._id, job] as const)).values()]
      .filter((job) => (latestSuccessByPath.get(problemPath(job)) ?? 0) <= job.start)
      .sort((left, right) => right.start - left.start)
      .slice(0, 12);

    const problems = await Promise.all(candidates.map(async (job) => {
      const cancelled = isCancellation(job);
      const report = cancelled ? { text: null, available: false } : await getJobReport(job._id);
      const presentation = classifyProblem(cancelled ? "Cancelled" : job.status, report.text);
      const startedAt = new Date(job.start).toISOString();
      return {
        jobId: job._id,
        file: job.file,
        title: job.file.split(/[\\/]/).pop() ?? job.file,
        libraryId: job.DB ?? null,
        nodeName: job.nodeNames[0] ?? null,
        ...presentation,
        startedAt,
        completedAt: job.end > 0 ? new Date(job.end).toISOString() : null,
        durationSeconds: job.duration > 0 ? Math.round(job.duration / 1000) : null,
        reportAvailable: report.available,
      } satisfies TdarrProblem;
    }));
    return { problems, problemDiagnostics: { configured: true, available: true, error: null } };
  }

  // The newest failed or cancelled job for exactly this file that started after
  // the dashboard handoff (with a small clock margin); null when none exists.
  async function getFailureCause(tdarrPath: string, notBefore: string): Promise<TdarrFailureCause | null> {
    const earliest = Date.parse(notBefore) - 5 * 60_000;
    const target = normalizeMediaPath(tdarrPath).toLowerCase();
    const jobs = await getJobs([{ id: "file", value: tdarrPath }], 10);
    const job = jobs
      .filter((candidate) => normalizeMediaPath(candidate.file).toLowerCase() === target)
      .filter((candidate) => !Number.isFinite(earliest) || candidate.start >= earliest)
      .filter((candidate) => /error|cancel/i.test(candidate.status))
      .sort((left, right) => right.start - left.start)[0];
    if (!job) return null;
    const cancelled = isCancellation(job);
    const report = cancelled ? { text: null, available: false } : await getJobReport(job._id);
    // A transient report error must not be stored as a final "unknown" cause.
    if ("unreachable" in report && report.unreachable) throw new Error(`Tdarr job report ${job._id} is not readable`);
    const { reasonCode, summary, technicalDetail, action } = classifyProblem(cancelled ? "Cancelled" : job.status, report.text);
    return { jobId: job._id, reasonCode, summary, technicalDetail, action, startedAt: new Date(job.start).toISOString() };
  }

  function refreshRecentProblems(): Promise<ProblemState> {
    if (problemRefresh) return problemRefresh;
    problemRefresh = loadRecentProblems()
      .then((value) => {
        problemCache = { expiresAt: now() + problemCacheTtlMs, value };
        return value;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Tdarr-jobhistoriek is niet leesbaar";
        const value: ProblemState = problemCache
          ? {
            problems: problemCache.value.problems,
            problemDiagnostics: { configured: true, available: true, error: message },
          }
          : {
            problems: [],
            problemDiagnostics: { configured: true, available: false, error: message },
          };
        problemCache = { expiresAt: now() + problemRetryTtlMs, value };
        return value;
      })
      .finally(() => {
        problemRefresh = null;
      });
    return problemRefresh;
  }

  async function getRecentProblems(): Promise<ProblemState> {
    if (problemCache && problemCache.expiresAt > now()) return problemCache.value;
    if (problemCache) {
      void refreshRecentProblems();
      return problemCache.value;
    }
    return refreshRecentProblems();
  }

  // Compare-and-set: only an entry that is still on error/cancelled is changed,
  // and the change is read back before it counts as settled.
  async function settleErrorFile(tdarrPath: string, settlement: TdarrErrorSettlement): Promise<"settled" | "changed" | "not-found"> {
    const record = await getFileRecord(tdarrPath);
    if (!record?._id) return "not-found";
    const decision = record.TranscodeDecisionMaker?.trim() ?? "";
    if (decision !== "Transcode error" && decision !== "Transcode cancelled") return "changed";
    if (settlement === "remove") {
      // Tdarr's own "remove from DB": the index entry only, never the file (that would be delete-file).
      await request("/api/v2/cruddb", {
        method: "POST",
        body: JSON.stringify({ data: { collection: "FileJSONDB", mode: "removeOne", docID: tdarrPath } }),
      });
      return (await getFileRecord(tdarrPath))?._id ? "changed" : "settled";
    }
    const next = settlement === "success" ? "Transcode success" : "Not required";
    await request("/api/v2/bulk-update-files", {
      method: "POST",
      body: JSON.stringify({ data: { fileIds: [tdarrPath], updatedObj: { TranscodeDecisionMaker: next } } }),
    });
    return (await getFileRecord(tdarrPath))?.TranscodeDecisionMaker?.trim() === next ? "settled" : "changed";
  }

  return {
    setNodePaused,
    settleErrorFile,
    getFailureCause,
    async getGlobalPause() {
      const response = await request("/api/v2/cruddb", {
        method: "POST",
        body: JSON.stringify({ data: { collection: "SettingsGlobalJSONDB", mode: "getById", docID: "globalsettings" } }),
      });
      const settings = z.object({
        _id: z.literal("globalsettings"),
        pauseAllNodes: z.union([z.boolean(), z.literal("manual"), z.literal("cache")]),
      }).parse(await readJson(response, "global pause"));
      return {
        paused: settings.pauseAllNodes !== false,
        reason: settings.pauseAllNodes === "cache" ? "cache" : settings.pauseAllNodes ? "manual" : null,
      };
    },
    async getRecoveryFiles() {
      const result: TdarrRecoveryFile[] = [];
      const seen = new Set<string>();
      let total: number | null = null;
      for (let start = 0; start < (total ?? 1); start += 50) {
        const response = await request("/api/v2/client/status-tables", {
          method: "POST", body: JSON.stringify({ data: { start, pageSize: 50, filters: [], sorts: [{ id: "file", desc: false }], opts: { table: "table3" } } }),
        });
        const page = z.object({ array: z.array(fileRecordSchema.extend({ file: z.string().min(1), TranscodeDecisionMaker: z.enum(["Transcode error", "Transcode cancelled"]) })), totalCount: z.number().int().min(0).max(2000) }).parse(await readJson(response, "recovery queue"));
        total ??= page.totalCount;
        if (total !== page.totalCount || page.array.length !== Math.min(50, total - start)) throw new Error("De foutwachtrij is gewijzigd of onvolledig; beoordeel opnieuw.");
        for (const file of page.array) {
          const tdarrPath = normalizeMediaPath(file.file);
          const key = tdarrPath.toLowerCase();
          if (seen.has(key)) throw new Error("De foutwachtrij is gewijzigd of onvolledig; beoordeel opnieuw.");
          seen.add(key);
          const candidates = options.pathMappings.map(({ from, to }) => mapMediaPath(tdarrPath, [{ from: to, to: from }]))
            .filter((mapped): mapped is string => Boolean(mapped && mapMediaPath(mapped, options.pathMappings)?.toLowerCase() === key));
          const uniqueSources = new Map(candidates.map(mapped => [mapped.toLowerCase(), mapped]));
          const sourcePath = uniqueSources.size === 1 ? [...uniqueSources.values()][0]! : null;
          const streams = (file as { ffProbeData?: { streams?: Array<{ codec_type?: string } | null> } }).ffProbeData?.streams;
          const hasVideo = Array.isArray(streams) && streams.length > 0 ? streams.some(stream => stream?.codec_type === "video") : null;
          result.push({ tdarrPath, sourcePath, status: file.TranscodeDecisionMaker, hasVideo });
        }
      }
      return result;
    },
    async checkConnection() {
      const checkedAt = new Date().toISOString();
      try {
        const statusResponse = await request("/api/v2/status");
        const status = statusSchema.parse(await readJson(statusResponse, "status check"));
        const [librariesWithFlow, nodes, gpu] = await Promise.all([getLibraries(), getNodes(), gpuTelemetry.read()]);
        const qualityReporting = await getQualityReporting(librariesWithFlow);
        const libraries = librariesWithFlow.map(({ flowId: _flowId, ...library }) => library);
        return {
          configured: true,
          reachable: status.status.toLowerCase() === "good",
          status: status.status,
          version: status.version,
          checkedAt,
          libraries,
          nodes,
          gpu,
          qualityReporting,
          error: null,
        };
      } catch (error) {
        return {
          configured: true,
          reachable: false,
          status: "unavailable",
          version: null,
          checkedAt,
          libraries: [],
          nodes: [],
          gpu: { configured: Boolean(options.gpuTelemetryWsUrl), available: false, updatedAt: null, devices: [], error: "Tdarr-verbinding is niet beschikbaar" },
          qualityReporting: {
            ready: false,
            configuredFlows: 0,
            requiredFlows: 0,
            missingLibraries: [],
            error: error instanceof Error ? error.message : "Tdarr connection failed",
          },
          error: error instanceof Error ? error.message : "Tdarr connection failed",
        };
      }
    },

    async preflight(items) {
      const libraries = await getLibraries();
      const qualityReporting = await getQualityReporting(libraries);
      if (!qualityReporting.ready) {
        const affected = qualityReporting.missingLibraries.length > 0
          ? ` for ${qualityReporting.missingLibraries.join(", ")}`
          : "";
        throw new Error(`Tdarr post-encode quality reporting is not ready${affected}`);
      }
      const targets: TdarrQueueTarget[] = [];
      for (let offset = 0; offset < items.length; offset += 8) {
        const chunk = await Promise.all(items.slice(offset, offset + 8).map(async (item) => {
          const tdarrPath = mapMediaPath(item.path, options.pathMappings);
          if (!tdarrPath) throw new Error(`No Tdarr path mapping matches ${item.path}`);
          const pathLibrary = [...libraries]
            .filter((candidate) => pathIsInside(tdarrPath, candidate.folder))
            .sort((left, right) => right.folder.length - left.folder.length)[0];
          if (!pathLibrary) throw new Error(`No Tdarr library contains mapped path ${tdarrPath}`);
          const record = await getFileRecord(tdarrPath);
          const indexedLibrary = record?.DB ? libraries.find((candidate) => candidate.id === record.DB) : null;
          if (record?.DB && !indexedLibrary) {
            throw new Error(`${item.title} is indexed in unknown Tdarr library ${record.DB}`);
          }
          if (indexedLibrary && !pathIsInside(tdarrPath, indexedLibrary.folder)) {
            throw new Error(`${item.title} is indexed in Tdarr library ${indexedLibrary.name}, but its path is outside that library`);
          }
          const library = indexedLibrary ?? pathLibrary;
          const decision = record?.TranscodeDecisionMaker?.trim() ?? null;
          const normalizedDecision = decision?.toLowerCase() ?? "";
          if (normalizedDecision.includes("processing") || normalizedDecision.includes("queued")) {
            throw new Error(`${item.title} is already queued or processing in Tdarr`);
          }
          return {
            ...item,
            tdarrPath,
            libraryId: library.id,
            libraryName: library.name,
            indexed: record !== null,
            tdarrDecision: decision,
          };
        }));
        targets.push(...chunk);
      }
      return targets;
    },

    async queue(targets) {
      let mutationStarted = false;
      try {
        const seenPaths = new Set<string>();
        for (const target of targets) {
          if (seenPaths.has(target.tdarrPath)) throw new Error(`Duplicate Tdarr queue target ${target.tdarrPath}`);
          seenPaths.add(target.tdarrPath);
        }

        const baselineByPath = new Map<string, z.infer<typeof fileRecordSchema> | null>();
        for (let offset = 0; offset < targets.length; offset += 8) {
          const records = await Promise.all(targets.slice(offset, offset + 8).map((target) => getFileRecord(target.tdarrPath)));
          records.forEach((record, index) => baselineByPath.set(targets[offset + index]!.tdarrPath, record));
        }
        for (const target of targets) {
          const baseline = baselineByPath.get(target.tdarrPath) ?? null;
          if (baseline?.DB && baseline.DB !== target.libraryId) {
            throw new Error(`${target.title} moved to Tdarr library ${baseline.DB} after preflight; refresh the handoff before queueing it`);
          }
          if (isBusyDecision(baseline)) {
            throw new Error(`${target.title} became queued or processing in Tdarr before this handoff could claim it`);
          }
        }

        const groups = new Map<string, TdarrQueueTarget[]>();
        for (const target of targets.filter((item) => !(baselineByPath.get(item.tdarrPath)?._id))) {
          groups.set(target.libraryId, [...(groups.get(target.libraryId) ?? []), target]);
        }
        for (const [libraryId, group] of groups) {
          mutationStarted = true;
          await request("/api/v2/scan-files", {
            method: "POST",
            body: JSON.stringify({
              data: {
                scanConfig: {
                  dbID: libraryId,
                  mode: "scanFolderWatcher",
                  arrayOrPath: group.map((target) => target.tdarrPath),
                },
              },
            }),
          });
        }
        const indexed = targets.filter((item) => Boolean(baselineByPath.get(item.tdarrPath)?._id));
        if (indexed.length > 0) {
          mutationStarted = true;
          await request("/api/v2/bulk-update-files", {
            method: "POST",
            body: JSON.stringify({
              data: {
                fileIds: indexed.map((target) => target.tdarrPath),
                updatedObj: { TranscodeDecisionMaker: "Queued" },
              },
            }),
          });
        }

        const pending = new Map(targets.map((target) => [target.tdarrPath, target]));
        const lastObserved = new Map<string, string>();
        const lastLookupError = new Map<string, string>();
        for (let attempt = 0; attempt < queueConfirmationAttempts && pending.size > 0; attempt += 1) {
          const currentTargets = [...pending.values()];
          const observations = await Promise.allSettled(currentTargets.map(async (target) => {
            const record = await getFileRecord(target.tdarrPath);
            return { target, record, observed: mapTdarrStatus(record) };
          }));
          for (const result of observations) {
            if (result.status === "rejected") continue;
            const { target, record, observed } = result.value;
            lastObserved.set(target.tdarrPath, `${observed.status}: ${observed.detail}`);
            const baseline = baselineByPath.get(target.tdarrPath) ?? null;
            const hasNewTerminalEvidence = (observed.status === "completed" || observed.status === "failed")
              && queueEvidenceFingerprint(record) !== queueEvidenceFingerprint(baseline);
            if (observed.status === "queued" || observed.status === "processing" || hasNewTerminalEvidence) {
              pending.delete(target.tdarrPath);
            }
          }
          observations.forEach((result, index) => {
            if (result.status !== "rejected") return;
            const path = currentTargets[index]!.tdarrPath;
            const error = result.reason;
            lastLookupError.set(path, error instanceof Error ? error.message : "Tdarr status lookup failed");
          });
          if (pending.size > 0 && attempt + 1 < queueConfirmationAttempts) await wait(queueConfirmationDelayMs);
        }
        if (pending.size > 0) {
          const detail = [...pending.values()].map((target) => {
            const observed = lastObserved.get(target.tdarrPath);
            const lookupError = lastLookupError.get(target.tdarrPath);
            return `${target.title} (${observed ?? lookupError ?? "no downstream file state observed"})`;
          }).join("; ");
          throw new Error(`Tdarr queue acceptance could not be confirmed: ${detail}`);
        }
      } catch (error) {
        if (error instanceof TdarrQueueHandoffError) throw error;
        const message = error instanceof Error ? error.message : "Tdarr queue handoff failed";
        throw new TdarrQueueHandoffError(message, mutationStarted ? "indeterminate" : "not-submitted", { cause: error });
      }
    },

    async getFileStatus(tdarrPath) {
      return mapTdarrStatus(await getFileRecord(tdarrPath));
    },
    async getRuntime() {
      const [nodes, gpu, problemState] = await Promise.all([getNodes(), gpuTelemetry.read(), getRecentProblems()]);
      return { nodes, gpu, ...problemState };
    },
  };
}
