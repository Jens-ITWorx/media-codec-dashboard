import { existsSync, promises as fs, readFileSync, statSync } from "node:fs";
import { setImmediate as nextEventLoopTurn } from "node:timers";
import { IsolatedTask } from "./isolatedTask";
import { createReportItemCompactor } from "./reportItemCompactor";
import { type PlaybackCompatibility } from "../domain/playbackCompatibility";
import { type PreservationEvidence } from "../domain/preservation";
import { escapeCsvCell as escapeCsv } from "../domain/csv";
import type { PreservationReasonCode, QualityProcessingOutcome } from "../repositories/qualityControlRepository";
import type { SourceUpgradeFollowupPage } from "./sourceUpgradeFollowup";
import { playbackCounts, RawQualityItem, sourceDisposition, codecDisposition, applyDecision, normalizeItem, decisionCounts, sourceDispositionCounts, codecDispositionCounts, av1HealthCounts, evidenceCounts, pathKey } from "./qualityReportDecisionModel";

export type QualityPriorityLabel = "GEEN" | "LAAG" | "MIDDEL" | "HOOG" | "ZEER HOOG" | "KRITIEK";
export type QualityWorkflowLane = "replace" | "convert" | "review" | "keep";
export type QualityCollectionKind = "series-season" | "series" | "movie" | "folder";
export type MediaDecisionCode =
  | "replace-source"
  | "source-upgrade-optional"
  | "ready-for-av1"
  | "processing"
  | "retained"
  | "av1-verified"
  | "verification-pending"
  | "manual-review"
  | "av1-present";
export type MediaDecisionTone = "danger" | "warning" | "ready" | "active" | "calm" | "verified" | "review";

export type SourceDispositionCode = "accepted" | "upgrade-optional" | "replace-required" | "invalid";
export type CodecDispositionCode = "already-av1" | "ready-for-av1" | "processing" | "verification-pending" | "verified" | "preserved" | "blocked";
export type Av1HealthStatus = "reference-verified" | "reference-failed" | "no-anomalies" | "inspect" | "probable-loss" | "technical-failure" | "not-assessed" | "not-av1";
export type Av1HealthMode = "reference" | "no-reference" | "metadata" | "not-applicable";
export type QualityEvidenceKind = "reference-verified" | "measured-retain" | "indicative-checked" | "legacy-unverified" | "other";

export type Av1Health = {
  status: Av1HealthStatus;
  mode: Av1HealthMode;
  label: string;
  summary: string;
  confidence: "none" | "low" | "medium" | "high";
  risk: number;
  reasons: string[];
  cohort: string | null;
  cohortSize: number;
  densityPercentile: number | null;
  metric: "vmaf" | "xpsnr" | null;
  metricScore: number | null;
  evidenceScope: "sampled-aggregate" | "full-file" | null;
  sampleCount: number | null;
  sampleDurationSeconds: number | null;
  streamValidationPassed: boolean | null;
};

export type QualityDisposition<TCode extends string> = {
  code: TCode;
  label: string;
  summary: string;
  tone: MediaDecisionTone;
  reasonCode?: string;
  reasonLabel?: string;
};

export type MediaDecision = {
  code: MediaDecisionCode;
  label: string;
  summary: string;
  nextAction: string;
  tone: MediaDecisionTone;
};

export type QualityDecisionCount = Pick<MediaDecision, "code" | "label" | "tone"> & { count: number };

export type QualityLibraryIdentity = {
  mediaId: number;
  posterUrl: string | null;
  sourceUpgrade: null | {
    status: "requested" | "searching" | "detected" | "failed" | "cancelled";
    requestedAt: string;
    detectedAt: string | null;
    baselinePath: string;
    baselineSizeBytes: number | null;
    baselineImportedAt: string | null;
  };
};

export type QualityCollection = {
  library?: Pick<QualityLibraryIdentity, "mediaId" | "posterUrl">;
  id: string;
  kind: QualityCollectionKind;
  title: string;
  subtitle: string;
  total: number;
  sizeBytes: number;
  hdr: number;
  deepAnalyzed: number;
  maxPriority: number;
  averagePriority: number;
  codecs: Array<{ label: string; count: number }>;
  decisions: QualityDecisionCount[];
  pilotItems: Array<Pick<QualityAuditItem, "id" | "name" | "codec" | "hdrType" | "sourceTier" | "sizeBytes">>;
};

export type QualityAuditItem = {
  library?: QualityLibraryIdentity;
  id: string;
  auditVersion: string;
  path: string;
  name: string;
  sizeBytes: number;
  /** Exact scanner generation metadata; mtime is text to preserve nanoseconds beyond JS safe integers. */
  mtimeNs?: string | null;
  sourceFingerprint?: string | null;
  durationSeconds: number;
  codec: string;
  profile: string;
  width: number;
  height: number;
  fps: number;
  bitDepth: number;
  hdrType: string;
  playbackCompatibility?: PlaybackCompatibility;
  videoBitrateBps: number;
  equivalentH264Bppf: number;
  sourceTier: string;
  audioCodecs: string;
  maxAudioChannels: number;
  subtitleStreams: number;
  deepAnalyzed: boolean;
  blockMean: number | null;
  blurMean: number | null;
  qualityScore: number;
  redownloadPriority: number;
  priorityLabel: QualityPriorityLabel;
  sourceConfidence: "high" | "medium" | "low";
  recommendation: string;
  reasons: string;
  probeError: string;
  preservationReason?: PreservationReasonCode | null;
  preservationDetail?: string | null;
  preservationEvidence?: PreservationEvidence | null;
  workflowLane: QualityWorkflowLane;
  decision: MediaDecision;
  sourceDisposition: QualityDisposition<SourceDispositionCode>;
  codecDisposition: QualityDisposition<CodecDispositionCode>;
  av1Health: Av1Health;
  evidence: {
    kind: QualityEvidenceKind;
    label: string;
    summary: string;
  };
  collectionId: string;
  collectionKind: QualityCollectionKind;
  collectionTitle: string;
  collectionSubtitle: string;
};

export type QualityReportQuery = {
  codec?: string;
  collection?: string;
  collectionLimit?: number;
  deep?: "all" | "yes" | "no";
  direction?: "asc" | "desc";
  hdr?: string;
  limit?: number;
  minPriority?: number;
  mediaKind?: "all" | "series" | "movies";
  offset?: number;
  search?: string;
  selectedId?: string;
  sort?: "priority" | "quality" | "name" | "size" | "files";
  workflow?: "all" | QualityWorkflowLane;
  decision?: "all" | MediaDecisionCode;
  sourceReason?: string;
  playback?: "all" | PlaybackCompatibility["status"];
  av1Health?: "all" | Av1HealthStatus;
  evidence?: "all" | QualityEvidenceKind;
};

export type QualityReportWorkspace = {
  available: boolean;
  auditVersion: string | null;
  generatedAt: string | null;
  page: {
    hasMore: boolean;
    limit: number;
    offset: number;
    returned: number;
    total: number;
  };
  collectionPage: {
    hasMore: boolean;
    limit: number;
    returned: number;
    total: number;
    /** Titles and files per urgency group over every filtered title, so a group heading never counts only one page. */
    groups?: Partial<Record<CollectionUrgency, { titles: number; files: number }>>;
  };
  summary: {
    candidates: number;
    deepAnalyzed: number;
    errors: number;
    hdr: number;
    review: number;
    total: number;
    workflows: Record<QualityWorkflowLane, number>;
    decisions: Record<MediaDecisionCode, number>;
    sourceDispositions: Record<SourceDispositionCode, number>;
    codecDispositions: Record<CodecDispositionCode, number>;
    playback: Record<PlaybackCompatibility["status"], number>;
    sourceReasons: Array<{ code: string; label: string; count: number; disposition: SourceDispositionCode }>;
    av1Health: Record<Av1HealthStatus, number>;
    evidence: Record<QualityEvidenceKind, number>;
  };
  items: QualityAuditItem[];
  collections: QualityCollection[];
  selectedItem: QualityAuditItem | null;
};

const MAX_COLLECTIONS = 240;
const MAX_REPORT_BYTES = 256 * 1024 * 1024;
// The worker parses the report and hands the items over in portions: receiving all ~36k items in one message cost
// the HTTP thread over a second of structured-clone work. A report whose bytes did not change (the reporter rewrites
// it every few minutes) is recognised by its content hash and not handed over at all.
const REPORT_CHUNK_ITEMS = 2_000;
const REPORT_WORKER_SOURCE = String.raw`
  const fs = require("node:fs");
  const { createHash } = require("node:crypto");
  try {
    const before = fs.statSync(workerData.path);
    if (!before.isFile()) throw new Error("Quality report path is not a regular file");
    if (before.size > workerData.maxBytes) throw new Error("Quality report exceeds the 256 MB safety limit");
    const text = fs.readFileSync(workerData.path, "utf8");
    const contentHash = createHash("sha256").update(text).digest("hex");
    const unchanged = contentHash === workerData.previousContentHash;
    const decoded = unchanged ? null : JSON.parse(text);
    const rawItems = unchanged ? [] : Array.isArray(decoded) ? decoded : decoded && Array.isArray(decoded.items) ? decoded.items : null;
    if (!rawItems) throw new Error("Quality report must contain a JSON array of audit results");
    const after = fs.statSync(workerData.path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error("Quality report changed while it was being loaded");
    // One portion at a time: the next goes out only after the main thread asks for it. Queued messages would be
    // delivered to the main thread in one go and block it as long as a single message.
    let offset = 0;
    const send = () => {
      if (offset < rawItems.length) {
        parentPort.postMessage({ chunk: rawItems.slice(offset, offset + workerData.chunkItems) });
        offset += workerData.chunkItems;
        return;
      }
      parentPort.off("message", send);
      parentPort.postMessage({ signature: before.size + ":" + before.mtimeMs, generatedAt: before.mtime.toISOString(), contentHash, unchanged, count: rawItems.length });
    };
    parentPort.on("message", send);
    send();
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : "Quality report load failed" });
  }
`;
export type CollectionUrgency = "proven-playback" | "source-required" | "review" | "optional" | "other";

/** The urgency group of a title; the same rule as `collectionUrgency` in the frontend's qualityAuditPresentation. */
export function collectionUrgency(codes: MediaDecisionCode[], playback: QualityReportQuery["playback"]): CollectionUrgency {
  if (playback === "dolby-vision-only") return "proven-playback";
  if (codes.includes("replace-source")) return "source-required";
  if (codes.includes("manual-review") || codes.includes("verification-pending")) return "review";
  if (codes.includes("source-upgrade-optional")) return "optional";
  return "other";
}

export function createQualityReportStore(reportPath: string, options: {
  getProcessingOutcomes?: () => QualityProcessingOutcome[];
  getProcessingOutcomesAsync?: () => Promise<QualityProcessingOutcome[]>;
  mapOutcomePath?: (path: string) => string;
  getLibraryIdentities?: (paths: readonly string[]) => Map<string, QualityLibraryIdentity>;
  getSourceUpgradeFollowups?: (query: { limit: number; offset: number }) => Promise<SourceUpgradeFollowupPage>;
} = {}) {
  let cachedSignature: string | null = null;
  let cachedGeneratedAt: string | null = null;
  let cachedItems: QualityAuditItem[] = [];
  // Hash of the report bytes behind cachedItems, when they came from the worker.
  let cachedContentHash: string | null = null;
  let warmPromise: Promise<boolean> | null = null;
  let outcomesCache: { expiresAt: number; items: QualityProcessingOutcome[] } | null = null;
  let outcomesRevision = 0;
  let outcomesRefresh: Promise<void> | null = null;
  type ProjectionCache = {
    signature: string;
    items: QualityAuditItem[];
    summary: QualityReportWorkspace["summary"];
    builtAt: number;
  };
  let projectionRebuildScheduled = false;
  let projectionCache: ProjectionCache | null = null;
  // The page view to rebuild after a background refresh, only while it is in use.
  let lastView: { query: QualityReportQuery; at: number } | null = null;
  const PREWARM_WHILE_VIEWED_MS = 120_000;
  const filteredCache = new Map<string, { items: QualityAuditItem[] } & ReturnType<typeof buildCollections>>();
  // Only the path string and fixed store configuration determine this key.
  // Keep unchanged paths across report reloads; prune paths no longer present.
  const mappedOutcomeKeys = new Map<string, string>();
  function mappedOutcomeKey(item: QualityAuditItem): string {
    let key = mappedOutcomeKeys.get(item.path);
    if (key === undefined) {
      key = pathKey(options.mapOutcomePath?.(item.path) ?? item.path);
      mappedOutcomeKeys.set(item.path, key);
    }
    return key;
  }
  function pruneMappedOutcomeKeys(): void {
    const paths = new Set(cachedItems.map(item => item.path));
    for (const path of mappedOutcomeKeys.keys()) if (!paths.has(path)) mappedOutcomeKeys.delete(path);
  }
  const SMALL_REPORT_SYNC_LIMIT_BYTES = 1024 * 1024;

  function loadSync(): { generatedAt: string; items: QualityAuditItem[] } | null {
    if (!existsSync(reportPath)) {
      cachedSignature = null;
      cachedContentHash = null;
      cachedItems = [];
      mappedOutcomeKeys.clear();
      return null;
    }
    const stat = statSync(reportPath);
    if (!stat.isFile()) throw new Error("Quality report path is not a regular file");
    if (stat.size > MAX_REPORT_BYTES) throw new Error("Quality report exceeds the 256 MB safety limit");

    const signature = `${stat.size}:${stat.mtimeMs}`;
    if (signature !== cachedSignature) {
      const decoded = JSON.parse(readFileSync(reportPath, "utf8")) as unknown;
      const rawItems = Array.isArray(decoded)
        ? decoded
        : typeof decoded === "object" && decoded !== null && Array.isArray((decoded as { items?: unknown }).items)
          ? (decoded as { items: unknown[] }).items
          : null;
      if (!rawItems) throw new Error("Quality report must contain a JSON array of audit results");
      const compact = createReportItemCompactor();
      cachedItems = rawItems
        .filter((item): item is RawQualityItem => typeof item === "object" && item !== null)
        .map(normalizeItem)
        .filter((item): item is QualityAuditItem => item !== null)
        .map(compact);
      pruneMappedOutcomeKeys();
      cachedSignature = signature;
      cachedContentHash = null;
      cachedGeneratedAt = stat.mtime.toISOString();
      projectionCache = null;
      filteredCache.clear();
    }

    return { generatedAt: cachedGeneratedAt ?? stat.mtime.toISOString(), items: cachedItems };
  }

  function cached(): { generatedAt: string; items: QualityAuditItem[] } | null {
    return cachedSignature && cachedGeneratedAt ? { generatedAt: cachedGeneratedAt, items: cachedItems } : null;
  }

  function cachedOrSmallSync(): { generatedAt: string; items: QualityAuditItem[] } | null {
    const current = cached();
    if (current || !existsSync(reportPath)) return current;
    const stat = statSync(reportPath);
    // Preserve the synchronous store contract for tiny fixtures and compact reports,
    // while ensuring a production-sized report is parsed off the request thread.
    return stat.size <= SMALL_REPORT_SYNC_LIMIT_BYTES ? loadSync() : null;
  }

  function warm(): Promise<boolean> {
    if (warmPromise) return warmPromise;
    warmPromise = (async () => {
      const stat = await fs.stat(reportPath);
      const signature = `${stat.size}:${stat.mtimeMs}`;
      if (signature === cachedSignature) return false;
      return new Promise<boolean>((resolve, reject) => {
      const worker = new IsolatedTask(REPORT_WORKER_SOURCE, {
        path: reportPath, maxBytes: MAX_REPORT_BYTES, chunkItems: REPORT_CHUNK_ITEMS, previousContentHash: cachedContentHash });
      let settled = false;
      // Each portion is normalised as it arrives, one message (and one event-loop turn) at a time.
      const received: QualityAuditItem[] = [];
      // Shares identical labels and nested decisions across the whole load (about half the memory).
      const compact = createReportItemCompactor();
      type Done = { signature: string; generatedAt: string; contentHash: string; unchanged: boolean; count: number };
      const finish = (error: Error | null, result?: Done) => {
        if (settled) return;
        settled = true;
        void worker.terminate();
        if (error) reject(error);
        else if (result) {
          let changed = false;
          if (result.signature !== cachedSignature) {
            // Same bytes under a new file time: keep the items, take the new report time.
            if (!result.unchanged) {
              cachedItems = received;
              pruneMappedOutcomeKeys();
            }
            cachedSignature = result.signature;
            cachedContentHash = result.contentHash;
            cachedGeneratedAt = result.generatedAt;
            projectionCache = null;
            filteredCache.clear();
            changed = true;
          }
          resolve(changed);
        }
      };
      worker.on("message", (message: { chunk?: unknown[]; error?: string } & Partial<Done>) => {
        if (settled) return;
        if (message.chunk) {
          for (const item of message.chunk) {
            if (typeof item !== "object" || item === null) continue;
            const normalized = normalizeItem(item as RawQualityItem);
            if (normalized) received.push(compact(normalized));
          }
          // A real event-loop turn (not a clock timer, so fake test clocks cannot stall a load).
          nextEventLoopTurn(() => { if (!settled) worker.postMessage("next"); });
        } else if (message.error) finish(new Error(message.error));
        else if (message.signature && message.generatedAt && message.contentHash && typeof message.count === "number"
          && (message.unchanged ? cachedContentHash === message.contentHash : true)) finish(null, message as Done);
        else finish(new Error("Quality report worker returned an invalid result"));
      });
      worker.once("error", (error) => finish(error));
      worker.once("exit", (code) => { if (code !== 0) finish(new Error(`Quality report worker stopped with code ${code}`)); });
      });
    })().finally(() => { warmPromise = null; });
    return warmPromise;
  }

  // Views may read the previous snapshot for at most this long after it expired,
  // while one read-only refresh runs in the background, so the first page view
  // after a quiet spell is fast too (user decision 2026-10-24). Admission reads,
  // the decision summary and the CSV export never do.
  const STALE_VIEW_MS = 5 * 60_000;
  function staleViewAllowed(): boolean {
    return outcomesCache !== null && Date.now() - outcomesCache.expiresAt < STALE_VIEW_MS && Boolean(options.getProcessingOutcomesAsync);
  }

  function processingOutcomes(view: { allowStale?: boolean } = {}): QualityProcessingOutcome[] {
    if (outcomesCache && outcomesCache.expiresAt > Date.now()) return outcomesCache.items;
    if (view.allowStale && outcomesCache && staleViewAllowed()) {
      void prepareProcessingOutcomes({ background: true }).catch(() => undefined);
      return outcomesCache.items;
    }
    const items = options.getProcessingOutcomes?.() ?? [];
    outcomesCache = { expiresAt: Date.now() + 5_000, items };
    outcomesRevision += 1;
    return items;
  }

  // With background: true a caller that may show the previous snapshot does not
  // wait for the refresh; it only starts one when none is running.
  function prepareProcessingOutcomes(mode: { background?: boolean } = {}): Promise<void> {
    if (outcomesCache && outcomesCache.expiresAt > Date.now()) return Promise.resolve();
    if (outcomesRefresh) return mode.background && staleViewAllowed() ? Promise.resolve() : outcomesRefresh;
    if (!options.getProcessingOutcomesAsync) return Promise.resolve();
    const revision = outcomesRevision;
    outcomesRefresh = options.getProcessingOutcomesAsync().then(items => {
      // A synchronous admission read can overtake this read-only worker. Never
      // replace that newer snapshot with the worker's older result.
      if (revision === outcomesRevision) {
        outcomesCache = { expiresAt: Date.now() + 5_000, items };
        outcomesRevision += 1;
        // Rebuild the projection and the last requested page view now, outside
        // any request, so the next page request does not pay for it.
        if (lastView && Date.now() - lastView.at < PREWARM_WHILE_VIEWED_MS) {
          const { query } = lastView;
          setImmediate(() => { try { list(query, { prewarm: true }); } catch { /* the next request rebuilds */ } });
        }
      }
    }).finally(() => { outcomesRefresh = null; });
    // A background caller gets an answer right away and never sees this promise. Without a
    // handler of its own a failed refresh would be an unhandled rejection, which stops the
    // server. Callers that do wait still receive the failure.
    outcomesRefresh.catch(() => undefined);
    return mode.background && staleViewAllowed() ? Promise.resolve() : outcomesRefresh;
  }

  // The signature only changes with a new outcome snapshot; compute it once per snapshot.
  const outcomeSignatures = new WeakMap<QualityProcessingOutcome[], string>();
  function outcomeSignatureOf(outcomes: QualityProcessingOutcome[]): string {
    let signature = outcomeSignatures.get(outcomes);
    if (signature === undefined) {
      signature = outcomes
        .map((outcome) => `${outcome.externalRunId}:${outcome.status}:${outcome.updatedAt}:${outcome.comparisonCount}:${outcome.comparisonScore ?? ""}:${outcome.validationPassed ?? ""}:${outcome.outputGenerationKey ?? ""}:${outcome.terminalOutcome}`)
        .sort()
        .join("|");
      outcomeSignatures.set(outcomes, signature);
    }
    return signature;
  }

  function currentProjection(loaded: { generatedAt: string; items: QualityAuditItem[] }, view: { allowStale?: boolean } = {}): ProjectionCache {
    const currentProcessingOutcomes = processingOutcomes(view);
    const projectionSignature = `${cachedSignature ?? "missing"}|${outcomeSignatureOf(currentProcessingOutcomes)}`;
    if (!projectionCache || projectionCache.signature !== projectionSignature) {
      const outcomes = new Map(currentProcessingOutcomes.map((outcome) => [pathKey(outcome.sourcePath), outcome]));
      const allItems = loaded.items.map((item) => {
        const outcome = outcomes.get(mappedOutcomeKey(item));
        // normalizeItem already applies the complete no-outcome decision. Keep
        // that base item instead of rebuilding tens of thousands of identical
        // nested decisions whenever one tracked run changes.
        return outcome ? applyDecision(item, outcome) : item;
      });
      const workflows: Record<QualityWorkflowLane, number> = { replace: 0, convert: 0, review: 0, keep: 0 };
      const decisions = decisionCounts();
      const sourceDispositions = sourceDispositionCounts();
      const codecDispositions = codecDispositionCounts();
      const av1Health = av1HealthCounts();
      const evidence = evidenceCounts();
      const playback = playbackCounts();
      const sourceReasonMap = new Map<string, { code: string; label: string; count: number; disposition: SourceDispositionCode }>();
      let candidates = 0;
      let deepAnalyzed = 0;
      let errors = 0;
      let hdr = 0;
      let review = 0;
      for (const item of allItems) {
        workflows[item.workflowLane] += 1;
        decisions[item.decision.code] += 1;
        sourceDispositions[item.sourceDisposition.code] += 1;
        codecDispositions[item.codecDisposition.code] += 1;
        av1Health[item.av1Health.status] += 1;
        evidence[item.evidence.kind] += 1;
        playback[item.playbackCompatibility?.status ?? "not-assessed"] += 1;
        const reasonCode = item.sourceDisposition.reasonCode ?? "source-reason-unavailable";
        const existingReason = sourceReasonMap.get(reasonCode);
        if (existingReason) existingReason.count += 1;
        else sourceReasonMap.set(reasonCode, { code: reasonCode, label: item.sourceDisposition.reasonLabel ?? item.sourceDisposition.summary, count: 1, disposition: item.sourceDisposition.code });
        if (item.decision.code === "replace-source") candidates += 1;
        if (item.deepAnalyzed) deepAnalyzed += 1;
        if (item.probeError.length > 0) errors += 1;
        if (item.hdrType !== "SDR" && item.hdrType !== "Onbekend") hdr += 1;
        if (item.workflowLane === "review" || item.workflowLane === "replace") review += 1;
      }
      projectionCache = {
        signature: projectionSignature,
        builtAt: Date.now(),
        items: allItems,
        summary: { candidates, deepAnalyzed, errors, hdr, review, total: allItems.length, playback, workflows, decisions, sourceDispositions, codecDispositions, sourceReasons: [...sourceReasonMap.values()].sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)), av1Health, evidence },
      };
      filteredCache.clear();
    }
    return projectionCache;
  }

  // The page may show the previous projection, built from the same report less
  // than STALE_VIEW_MS ago, while the projection for newer outcomes is rebuilt
  // right after this request. Only the page uses this; admission never does.
  function viewProjection(loaded: { generatedAt: string; items: QualityAuditItem[] }): ProjectionCache {
    const outcomes = processingOutcomes({ allowStale: true });
    const signature = `${cachedSignature ?? "missing"}|${outcomeSignatureOf(outcomes)}`;
    const previous = projectionCache;
    if (previous && previous.signature !== signature && previous.signature.startsWith(`${cachedSignature ?? "missing"}|`)
      && Date.now() - previous.builtAt < STALE_VIEW_MS) {
      if (!projectionRebuildScheduled) {
        projectionRebuildScheduled = true;
        setImmediate(() => {
          projectionRebuildScheduled = false;
          const current = cachedOrSmallSync();
          try { if (current) currentProjection(current, { allowStale: true }); } catch { /* the next request rebuilds */ }
        });
      }
      return previous;
    }
    return currentProjection(loaded, { allowStale: true });
  }

  // Display-only counts on the operations pages follow the same rule as the
  // Kwaliteit page: at most STALE_VIEW_MS old, rebuilt right after the request.
  function getDecisionSummaryForView(): QualityReportWorkspace["summary"]["decisions"] {
    const loaded = cachedOrSmallSync();
    if (!loaded) {
      void warm().catch(() => undefined);
      return decisionCounts();
    }
    return viewProjection(loaded).summary.decisions;
  }

  function getDecisionSummary(): QualityReportWorkspace["summary"]["decisions"] {
    const loaded = cachedOrSmallSync();
    if (!loaded) {
      void warm().catch(() => undefined);
      return decisionCounts();
    }
    return currentProjection(loaded).summary.decisions;
  }

  function filterAndSort(items: QualityAuditItem[], query: QualityReportQuery): QualityAuditItem[] {
    const search = query.search?.trim().toLocaleLowerCase() ?? "";
    const codec = query.codec?.trim().toLocaleLowerCase() ?? "";
    const hdr = query.hdr?.trim().toLocaleLowerCase() ?? "";
    const minPriority = query.minPriority ?? 0;
    const filtered = items.filter((item) => {
      if (search && !`${item.name}\n${item.path}\n${item.reasons}\n${item.sourceTier}\n${item.collectionTitle}\n${item.collectionSubtitle}\n${item.decision.label}\n${item.decision.nextAction}`.toLocaleLowerCase().includes(search)) return false;
      if (query.collection && item.collectionId !== query.collection) return false;
      if (codec && codec !== "all" && item.codec.toLocaleLowerCase() !== codec) return false;
      if (hdr && hdr !== "all" && item.hdrType.toLocaleLowerCase() !== hdr) return false;
      if (item.redownloadPriority < minPriority) return false;
      if (query.mediaKind === "series" && !item.collectionKind.startsWith("series")) return false;
      if (query.mediaKind === "movies" && item.collectionKind !== "movie") return false;
      if (query.deep === "yes" && !item.deepAnalyzed) return false;
      if (query.deep === "no" && item.deepAnalyzed) return false;
      if (query.workflow && query.workflow !== "all" && item.workflowLane !== query.workflow) return false;
      if (query.decision && query.decision !== "all" && item.decision.code !== query.decision) return false;
      if (query.sourceReason && item.sourceDisposition.reasonCode !== query.sourceReason) return false;
      if (query.playback && query.playback !== "all" && (item.playbackCompatibility?.status ?? "not-assessed") !== query.playback) return false;
      if (query.av1Health && query.av1Health !== "all" && item.av1Health.status !== query.av1Health) return false;
      if (query.evidence && query.evidence !== "all" && item.evidence.kind !== query.evidence) return false;
      return true;
    });
    const direction = query.direction === "asc" ? 1 : -1;
    const sort = query.sort ?? "priority";
    const groupCounts = new Map<string, number>();
    if (sort === "files") for (const item of filtered) groupCounts.set(item.collectionId, (groupCounts.get(item.collectionId) ?? 0) + 1);
    return filtered.sort((left, right) => {
      let comparison: number;
      if (sort === "name") comparison = left.name.localeCompare(right.name);
      else if (sort === "quality") comparison = left.qualityScore - right.qualityScore;
      else if (sort === "size") comparison = left.sizeBytes - right.sizeBytes;
      else if (sort === "files") comparison = (groupCounts.get(left.collectionId) ?? 0) - (groupCounts.get(right.collectionId) ?? 0);
      else comparison = left.redownloadPriority - right.redownloadPriority;
      if (comparison === 0) comparison = left.name.localeCompare(right.name);
      return comparison * direction;
    });
  }

  function pickPilotItems(items: QualityAuditItem[]): QualityCollection["pilotItems"] {
    const buckets = new Map<string, QualityAuditItem[]>();
    for (const item of items.filter((candidate) => candidate.decision.code === "ready-for-av1")) {
      const key = `${item.hdrType}|${item.codec}|${item.sourceTier}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(item);
      else buckets.set(key, [item]);
    }
    const selected: QualityAuditItem[] = [];
    while (selected.length < 10 && Array.from(buckets.values()).some((bucket) => bucket.length > 0)) {
      for (const bucket of buckets.values()) {
        const item = bucket.shift();
        if (item) selected.push(item);
        if (selected.length >= 10) break;
      }
    }
    return selected.map(({ id, name, codec, hdrType, sourceTier, sizeBytes }) => ({ id, name, codec, hdrType, sourceTier, sizeBytes }));
  }

  function buildCollections(items: QualityAuditItem[], query: QualityReportQuery) {
    const urgencyTotals: Partial<Record<CollectionUrgency, { titles: number; files: number }>> = {};
    const groups = new Map<string, QualityAuditItem[]>();
    for (const item of items) {
      const group = groups.get(item.collectionId);
      if (group) group.push(item);
      else groups.set(item.collectionId, [item]);
    }

    // Rank every group, but retain detailed summaries only for the largest
    // possible first page. Item selection still uses the entire filtered list.
    const direction = query.direction === "asc" ? 1 : -1;
    const sort = query.sort ?? "priority";
    const ranked = Array.from(groups.values(), group => {
      const score = sort === "files" ? group.length
        : sort === "size" ? group.reduce((sum, item) => sum + item.sizeBytes, 0)
          : sort === "quality" ? group.reduce((sum, item) => sum + item.qualityScore, 0) / group.length
            : sort === "name" ? 0 : group.reduce((max, item) => Math.max(max, item.redownloadPriority), 0);
      const incompatible = sort === "priority" && group.some(item => item.playbackCompatibility?.status === "dolby-vision-only");
      return { group, score, incompatible };
    });
    ranked.sort((left, right) => {
      const a = left.group[0]!;
      const b = right.group[0]!;
      const comparison = sort === "name" ? a.collectionTitle.localeCompare(b.collectionTitle)
        : Number(left.incompatible) - Number(right.incompatible) || left.score - right.score;
      return comparison * direction || a.collectionTitle.localeCompare(b.collectionTitle) || a.collectionId.localeCompare(b.collectionId);
    });

    // Keep only references to the first sorted item per visible group. Resolve
    // mutable library identities on every request, even on a filter cache hit.
    const visible = ranked.slice(0, MAX_COLLECTIONS);
    const representatives = visible.map(({ group }) => group[0]!);
    const collections = visible.map(({ group }) => {
      const first = group[0]!;
      const codecs = new Map<string, number>();
      // Per label, not per code: one code can carry different words (a weak AV1 file, a Dolby Vision file without HDR10).
      const decisions = new Map<string, QualityDecisionCount>();
      for (const item of group) codecs.set(item.codec.toUpperCase(), (codecs.get(item.codec.toUpperCase()) ?? 0) + 1);
      for (const item of group) {
        const key = `${item.decision.code}|${item.decision.label}`;
        const current = decisions.get(key);
        decisions.set(key, current
          ? { ...current, count: current.count + 1 }
          : { code: item.decision.code, label: item.decision.label, tone: item.decision.tone, count: 1 });
      }
      return {
        id: first.collectionId,
        kind: first.collectionKind,
        title: first.collectionTitle,
        subtitle: first.collectionSubtitle,
        total: group.length,
        sizeBytes: group.reduce((sum, item) => sum + item.sizeBytes, 0),
        hdr: group.filter((item) => item.hdrType !== "SDR" && item.hdrType !== "Onbekend").length,
        deepAnalyzed: group.filter((item) => item.deepAnalyzed).length,
        maxPriority: Math.max(...group.map((item) => item.redownloadPriority)),
        averagePriority: Math.round(group.reduce((sum, item) => sum + item.redownloadPriority, 0) / group.length),
        codecs: Array.from(codecs, ([label, count]) => ({ label, count })).sort((left, right) => right.count - left.count),
        decisions: Array.from(decisions.values()).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)),
        pilotItems: pickPilotItems(group),
      };
    });
    for (const group of groups.values()) {
      const urgency = collectionUrgency(group.map((item) => item.decision.code), query.playback);
      const total = urgencyTotals[urgency] ?? { titles: 0, files: 0 };
      urgencyTotals[urgency] = { titles: total.titles + 1, files: total.files + group.length };
    }
    return { collections, representatives, collectionTotal: groups.size, urgencyTotals };
  }

  function list(query: QualityReportQuery = {}, internal: { prewarm?: boolean } = {}): QualityReportWorkspace {
    const loaded = cachedOrSmallSync();
    if (!loaded) void warm().catch(() => undefined);
    else if (!internal.prewarm) lastView = { query, at: Date.now() };
    const limit = Math.max(1, Math.min(250, query.limit ?? 100));
    const collectionLimit = Math.max(1, Math.min(MAX_COLLECTIONS, query.collectionLimit ?? 60));
    const offset = Math.max(0, query.offset ?? 0);
    if (!loaded) {
      return {
        available: false,
        auditVersion: null,
        generatedAt: null,
        page: { hasMore: false, limit, offset, returned: 0, total: 0 },
        collectionPage: { hasMore: false, limit: collectionLimit, returned: 0, total: 0 },
        summary: { candidates: 0, deepAnalyzed: 0, errors: 0, hdr: 0, review: 0, total: 0, workflows: { replace: 0, convert: 0, review: 0, keep: 0 }, decisions: decisionCounts(), sourceDispositions: sourceDispositionCounts(), codecDispositions: codecDispositionCounts(), sourceReasons: [], playback: playbackCounts(), av1Health: av1HealthCounts(), evidence: evidenceCounts() },
        items: [],
        collections: [],
        selectedItem: null,
      };
    }

    const projection = viewProjection(loaded);
    const filterKey = JSON.stringify({
      search: query.search?.trim().toLocaleLowerCase() ?? "",
      codec: query.codec?.trim().toLocaleLowerCase() ?? "",
      deep: query.deep ?? "all",
      direction: query.direction ?? "desc",
      hdr: query.hdr?.trim().toLocaleLowerCase() ?? "",
      minPriority: query.minPriority ?? 0,
      mediaKind: query.mediaKind ?? "all",
      sort: query.sort ?? "priority",
      workflow: query.workflow ?? "all",
      decision: query.decision ?? "all",
      sourceReason: query.sourceReason ?? "",
      playback: query.playback ?? "all",
      av1Health: query.av1Health ?? "all",
      evidence: query.evidence ?? "all",
    });
    let filtered = filteredCache.get(filterKey);
    if (!filtered) {
      const items = filterAndSort([...projection.items], { ...query, collection: undefined });
      filtered = { items, ...buildCollections(items, query) };
      filteredCache.set(filterKey, filtered);
      if (filteredCache.size > 24) filteredCache.delete(filteredCache.keys().next().value!);
    }
    const collectionItems = filtered.items;
    const allCollections = filtered.collections;
    const collections = allCollections.slice(0, collectionLimit);
    const sorted = query.collection ? collectionItems.filter((item) => item.collectionId === query.collection) : collectionItems;
    const pageItems = sorted.slice(offset, offset + limit);
    const selected = query.selectedId ? sorted.find(item => item.id === query.selectedId) : undefined;
    const selectedItem = selected ?? pageItems[0] ?? null;
    const representatives = filtered.representatives.slice(0, collectionLimit);
    const visibleItems = [...pageItems, ...representatives, ...(selectedItem ? [selectedItem] : [])];
    const mappedKey = mappedOutcomeKey;
    const identities = options.getLibraryIdentities?.([...new Set(visibleItems.map(mappedKey))]);
    const enrichItem = (item: QualityAuditItem): QualityAuditItem => {
      const library = identities?.get(mappedKey(item));
      return library ? { ...item, library } : item;
    };
    return {
      available: true,
      auditVersion: loaded.items[0]?.auditVersion || null,
      generatedAt: loaded.generatedAt,
      page: {
        hasMore: offset + pageItems.length < sorted.length,
        limit,
        offset,
        returned: pageItems.length,
        total: sorted.length,
      },
      collectionPage: { hasMore: collections.length < filtered.collectionTotal, limit: collectionLimit, returned: collections.length, total: filtered.collectionTotal, groups: filtered.urgencyTotals },
      summary: projection.summary,
      items: pageItems.map(enrichItem),
      collections: collections.map((collection, index) => {
        const representative = representatives[index];
        const library = representative ? identities?.get(mappedKey(representative)) : null;
        return library ? { ...collection, library: { mediaId: library.mediaId, posterUrl: library.posterUrl } } : collection;
      }),
      selectedItem: selectedItem ? enrichItem(selectedItem) : null,
    };
  }

  function exportCsv(query: QualityReportQuery = {}): string {
    const loaded = cachedOrSmallSync();
    if (!loaded) void warm().catch(() => undefined);
    if (!loaded) return "redownloadPriority,priorityLabel,qualityScore,name,path\r\n";
    const outcomes = new Map(processingOutcomes().map((outcome) => [pathKey(outcome.sourcePath), outcome]));
    const rows = filterAndSort(loaded.items.map((item) => applyDecision(item, outcomes.get(pathKey(options.mapOutcomePath?.(item.path) ?? item.path)) ?? null)), { ...query, limit: undefined, offset: undefined });
    const header = ["workflowLane", "decisionCode", "decisionLabel", "nextAction", "sourceDisposition", "codecDisposition", "evidenceKind", "evidenceLabel", "av1HealthStatus", "av1HealthMode", "av1HealthRisk", "av1HealthReasons", "redownloadPriority", "priorityLabel", "sourceConfidence", "qualityScore", "codec", "resolution", "hdrType", "playbackStatus", "dolbyVisionProfile", "hdrCompatibilityId", "playbackReason", "sourceTier", "sizeBytes", "videoBitrateBps", "equivalentH264Bppf", "deepAnalyzed", "name", "path", "recommendation", "reasons"];
    return [header.join(","), ...rows.map((item) => [
      item.workflowLane,
      item.decision.code,
      item.decision.label,
      item.decision.nextAction,
      item.sourceDisposition.code,
      item.codecDisposition.code,
      item.evidence.kind,
      item.evidence.label,
      item.av1Health.status,
      item.av1Health.mode,
      item.av1Health.risk,
      item.av1Health.reasons.join("; "),
      item.redownloadPriority,
      item.priorityLabel,
      item.sourceConfidence,
      item.qualityScore,
      item.codec,
      `${item.width}x${item.height}`,
      item.hdrType,
      item.playbackCompatibility?.status ?? "not-assessed",
      item.playbackCompatibility?.profile ?? "",
      item.playbackCompatibility?.compatibilityId ?? "",
      item.playbackCompatibility?.summary ?? "Afspelen nog niet beoordeeld",
      item.sourceTier,
      item.sizeBytes,
      item.videoBitrateBps,
      item.equivalentH264Bppf,
      item.deepAnalyzed,
      item.name,
      item.path,
      item.recommendation,
      item.reasons,
    ].map(escapeCsv).join(","))].join("\r\n") + "\r\n";
  }

  function readSnapshot(): { auditVersion: string | null; generatedAt: string; items: QualityAuditItem[] } | null {
    const loaded = cached() ?? loadSync();
    if (!loaded) return null;
    return {
      auditVersion: loaded.items[0]?.auditVersion || null,
      generatedAt: loaded.generatedAt,
      items: [...loaded.items],
    };
  }

  function findById(id: string): QualityAuditItem | null {
    const loaded = cachedOrSmallSync();
    if (!loaded) void warm().catch(() => undefined);
    const item = loaded?.items.find((candidate) => candidate.id === id) ?? null;
    if (!item) return null;
    const mappedPath = options.mapOutcomePath?.(item.path) ?? item.path;
    const outcome = processingOutcomes().find((candidate) => pathKey(candidate.sourcePath) === pathKey(mappedPath)) ?? null;
    return applyDecision(item, outcome);
  }

  void warm().catch(() => undefined);
  const listSourceUpgradeFollowups = (query: { limit: number; offset: number }) => options.getSourceUpgradeFollowups?.(query) ?? Promise.resolve({ items: [], page: { ...query, total: 0, hasMore: false } });
  return { exportCsv, findById, getDecisionSummary, getDecisionSummaryForView, list, readSnapshot, warm, listSourceUpgradeFollowups, prepareProcessingOutcomes };
}

export type QualityReportStore = ReturnType<typeof createQualityReportStore>;
