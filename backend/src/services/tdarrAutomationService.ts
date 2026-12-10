import { createHash, randomUUID } from "node:crypto";

import { codecConversionPriority, codecConversionYieldWeight } from "../domain/priorityScoring";
import { normalizeMediaPath } from "../domain/pathMappings";
import { countWords, recoveredDeliveryDetail as recoveredDeliveryText } from "../domain/dutchCount";
import type { MediaSelector } from "../domain/mediaSelector";
import { TdarrQueueHandoffError, type TdarrClient, type TdarrQueueCandidate, type TdarrQueueTarget } from "../integrations/tdarrClient";
import type { createOperationsRepository } from "../repositories/operationsRepository";
import type { TdarrAutomationSettings } from "../repositories/operationsRepository";
import type { QualityControlRepository, QualityControlWorkspaceSnapshot } from "../repositories/qualityControlRepository";
import type { TdarrQueueService } from "./tdarrQueueService";
import type { QualityRetryService } from "./qualityRetryService";
import type { RecoveryProgressService } from "./recoveryProgressService";
import { arrayAdmissionBlocker, type ArrayState } from "./unraidArrayState";

type OperationsRepository = ReturnType<typeof createOperationsRepository>;

type MediaItem = {
  id: number;
  title: string;
  secondaryTitle?: string | null;
  path: string;
  source: string;
  status: string;
  codecNormalized: string;
  sizeBytes?: number | null;
  instanceId?: string;
  externalMediaId?: string;
  lastImportedAt?: string | null;
  updatedAt?: string;
};

export type TdarrAutomationState = {
  enabled: boolean;
  status: "disabled" | "idle" | "running" | "attention";
  intervalMs: number;
  batchSize: number;
  maxActive: number;
  active: number;
  pendingReady: number;
  blockedItems: number;
  lastRunAt: string | null;
  lastSubmitted: number;
  lastBatchId: string | null;
  lastError: string | null;
  /** "array" when `lastError` is the Unraid array refusal; one dedupe rule for backend and frontend. */
  lastErrorCode: "array" | null;
  settings: TdarrAutomationSettings;
  maintenanceActive: boolean;
  selectionStrategy: "balanced" | "quality-yield";
  storage: {
    availableBytes: number | null;
    minimumFreeBytes: number;
    reservedForBatchBytes: number;
    safe: boolean;
  };
  forecast: {
    averageEncodeSeconds: number | null;
    estimatedDrainReason?: "queue-cohort-unknown";
    timingCohorts?: Array<{
      sourceCodec: string;
      qualityMetric: string;
      sampleCount: number;
      latestAt: string | null;
      endToEndSecondsP10: number | null;
      endToEndSecondsP90: number | null;
      qualification: "comparable" | "not-comparable";
      qualificationReasons: string[];
    }>;
    timingSampleCount?: number;
    timingLatestAt?: string | null;
    timingWindowDays?: number;
    encodeSecondsP10?: number | null;
    encodeSecondsP90?: number | null;
    completed24h: number;
    retained: number;
    completed: number;
    verifiedConversions: number;
    sourceBytes: number;
    outputBytes: number;
    savedBytes: number;
    savingPercent: number | null;
    estimatedDrainSeconds: number | null;
  };
};

export type TdarrAutomationService = {
  getState: () => TdarrAutomationState;
  getCandidatePreview: () => Promise<TdarrCandidatePreview>;
  getAdmissionState: () => Pick<TdarrAutomationState, "enabled" | "maintenanceActive">;
  run: () => Promise<TdarrAutomationState>;
  startConservatively: () => Promise<TdarrAutomationState>;
  updateSettings: (settings: Omit<TdarrAutomationSettings, "updatedAt">) => Promise<TdarrAutomationState>;
};

export type TdarrCandidatePreview = {
  checkedAt: string;
  selectionStrategy: "quality-yield";
  totalEligible: number;
  excludedUncertain: number;
  items: Array<{
    mediaId: number;
    title: string;
    secondaryTitle: string | null;
    codec: string;
    sourceTier: string;
    sizeBytes: number | null;
    rank: number;
    reason: string;
  }>;
};

/** The array admission refusal, told apart from other errors by type, never by its text. */
class ArrayAdmissionRefusal extends Error {}

const EMPTY_FORECAST = {
  averageEncodeSeconds: null,
  estimatedDrainReason: "queue-cohort-unknown" as const,
  completed24h: 0,
  retained: 0,
  completed: 0,
  verifiedConversions: 0,
  sourceBytes: 0,
  outputBytes: 0,
  savedBytes: 0,
  savingPercent: null,
  estimatedDrainSeconds: null,
};

function collectionKey(path: string): string {
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean);
  const root = parts.findIndex((part) => /^(series|tv|films|movies)$/i.test(part));
  return (root >= 0 && parts[root + 1] ? `${parts[root]!.toLowerCase()}:${parts[root + 1]!.toLowerCase()}` : parts.slice(0, -1).join("/").toLowerCase()) || path.toLowerCase();
}

function collectionLimitedSelection(items: MediaItem[], limit: number, perCollectionLimit: number): MediaItem[] {
  const counts = new Map<string, number>();
  const selected: MediaItem[] = [];
  for (const item of items) {
    const key = collectionKey(item.path);
    const count = counts.get(key) ?? 0;
    if (count >= perCollectionLimit) continue;
    selected.push(item);
    counts.set(key, count + 1);
    if (selected.length >= limit) break;
  }
  return selected;
}

function priorityPreservingSelection(items: MediaItem[], limit: number, perCollectionLimit: number, priorityFor = (item: MediaItem) => codecConversionPriority(item.codecNormalized)): MediaItem[] {
  const selected: MediaItem[] = [];
  const priorities = Array.from(new Set(items.map(priorityFor))).sort((a, b) => a - b);
  for (const priority of priorities) {
    const tier = items.filter((item) => priorityFor(item) === priority);
    const remaining = limit - selected.length;
    if (remaining <= 0) break;
    const balanced = collectionLimitedSelection(tier, remaining, perCollectionLimit);
    selected.push(...balanced);
    if (selected.length < limit && balanced.length < tier.length) {
      const selectedIds = new Set(balanced.map((item) => item.id));
      selected.push(...tier.filter((item) => !selectedIds.has(item.id)).slice(0, limit - selected.length));
    }
  }
  return selected;
}

function expectedYieldScore(item: MediaItem, sourceTier: string): number {
  const codec = item.codecNormalized.toLowerCase();
  const tier = sourceTier.toLowerCase();
  const sizeGiB = Math.max(0, item.sizeBytes ?? 0) / (1024 ** 3);
  const codecWeight = codecConversionYieldWeight(codec);
  const sourceWeight = /remux|blu.?ray|uhd/.test(tier) ? 35 : /web.?dl/.test(tier) ? 20 : /hdtv|webrip|dvd/.test(tier) ? -12 : 0;
  return codecWeight + sourceWeight + Math.min(30, Math.log2(1 + sizeGiB) * 10);
}

function inMaintenanceWindow(settings: TdarrAutomationSettings, date = new Date()): boolean {
  if (!settings.maintenanceStart || !settings.maintenanceEnd) return true;
  const minutes = date.getHours() * 60 + date.getMinutes();
  const parse = (value: string) => { const [hours, mins] = value.split(":").map(Number); return hours! * 60 + mins!; };
  const start = parse(settings.maintenanceStart);
  const end = parse(settings.maintenanceEnd);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

function selectionHash(items: MediaItem[], targets: TdarrQueueTarget[]): string {
  const targetsById = new Map(targets.map((target) => [target.id, target]));
  const snapshot = items.map((item) => {
    const target = targetsById.get(item.id)!;
    return {
      id: item.id,
      source: item.source,
      instanceId: item.instanceId ?? "default",
      externalMediaId: item.externalMediaId ?? String(item.id),
      path: item.path,
      codec: item.codecNormalized,
      sizeBytes: item.sizeBytes ?? null,
      lastImportedAt: item.lastImportedAt ?? null,
      tdarrPath: target.tdarrPath,
      tdarrLibraryId: target.libraryId,
    };
  });
  return createHash("sha256").update(`automatic-tdarr-v1\n${JSON.stringify(snapshot)}`).digest("hex");
}

function payloadJson(batchId: string, requestedAt: string, items: MediaItem[], targets: TdarrQueueTarget[]): string {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  return JSON.stringify({
    batchId,
    idempotencyKey: `conversion-batch:${batchId}`,
    requestedAt,
    items: targets.map((target) => {
      const item = itemsById.get(target.id)!;
      return {
        id: item.id,
        title: item.title,
        path: item.path,
        source: item.source,
        codec: item.codecNormalized,
        sourceSizeBytes: item.sizeBytes ?? null,
        sourceImportedAt: item.lastImportedAt ?? null,
        tdarrPath: target.tdarrPath,
        tdarrLibraryId: target.libraryId,
        tdarrLibraryName: target.libraryName,
        tdarrIndexed: target.indexed,
        tdarrDecision: target.tdarrDecision,
      };
    }),
  });
}

export function createTdarrAutomationService(deps: {
  enabled: boolean;
  intervalMs: number;
  batchSize: number;
  maxActive: number;
  client: TdarrClient;
  queueService: TdarrQueueService;
  qualityRetries?: QualityRetryService;
  recoveryProgress?: Pick<RecoveryProgressService, "bind">;
  operationsRepository: OperationsRepository;
  qualityControlRepository: QualityControlRepository;
  getQualityWorkspace?: () => QualityControlWorkspaceSnapshot | Promise<QualityControlWorkspaceSnapshot>;
  getMediaItems: (selector?: MediaSelector) => MediaItem[];
  now?: () => string;
  createBatchId?: () => string;
  minimumFreeBytes?: number;
  singleJobStorageReserve?: boolean;
  getStorageCapacity?: () => { availableBytes: number; totalBytes: number };
  getForecast?: () => Omit<TdarrAutomationState["forecast"], "estimatedDrainSeconds">;
  /** The Unraid array; absent or unknown never blocks (dev/test, off Unraid). */
  getArrayState?: () => ArrayState;
}): TdarrAutomationService {
  const now = deps.now ?? (() => new Date().toISOString());
  const createBatchId = deps.createBatchId ?? randomUUID;
  const maxActiveJobs = (configuredMax: number) => deps.singleJobStorageReserve ? Math.min(1, configuredMax) : configuredMax;
  function sourceReserveBytes(item: MediaItem): number {
    const bytes = item.sizeBytes ?? 0;
    if (!deps.singleJobStorageReserve) return Math.max(0, bytes);
    return Number.isSafeInteger(bytes) && bytes > 0 ? 2 * bytes : Number.POSITIVE_INFINITY;
  }
  const defaults = { enabled: deps.enabled, batchSize: deps.batchSize, maxActive: deps.maxActive, perCollectionLimit: 2, maintenanceStart: null, maintenanceEnd: null };
  let settings = deps.operationsRepository.getTdarrAutomationSettings(defaults);
  let settingsRevision = 0;
  let running = false;
  let probeCursor = 0;
  let state: TdarrAutomationState = {
    enabled: settings.enabled,
    status: settings.enabled ? "idle" : "disabled",
    intervalMs: deps.intervalMs,
    batchSize: settings.batchSize,
    maxActive: maxActiveJobs(settings.maxActive),
    active: 0,
    pendingReady: 0,
    blockedItems: 0,
    lastRunAt: null,
    lastSubmitted: 0,
    lastBatchId: null,
    lastError: null,
    lastErrorCode: null,
    settings,
    maintenanceActive: inMaintenanceWindow(settings),
    selectionStrategy: "quality-yield",
    storage: {
      availableBytes: null,
      minimumFreeBytes: deps.minimumFreeBytes ?? 0,
      reservedForBatchBytes: 0,
      safe: false,
    },
    forecast: EMPTY_FORECAST,
  };

  function synchronizeSettingsState(nextSettings: TdarrAutomationSettings): void {
    settings = nextSettings;
    state = {
      ...state,
      enabled: settings.enabled,
      batchSize: settings.batchSize,
      maxActive: maxActiveJobs(settings.maxActive),
      settings,
      maintenanceActive: inMaintenanceWindow(settings),
    };
  }

  function refreshStateSettings(): void {
    synchronizeSettingsState(deps.operationsRepository.getTdarrAutomationSettings(defaults));
  }

  function refreshStateForecast(): void {
    const metrics = deps.getForecast?.() ?? EMPTY_FORECAST;
    state = {
      ...state,
      forecast: {
        ...metrics,
        // The pending queue is an aggregate count without codec/quality-method
        // composition. Never apply an unrepresentative whole-history average.
        estimatedDrainSeconds: null,
        estimatedDrainReason: "queue-cohort-unknown",
      },
    };
  }

  function refreshDisabledStorageSnapshot(): void {
    if (settings.enabled) return;
    try {
      const capacity = deps.getStorageCapacity?.();
      const valid = capacity && Number.isFinite(capacity.availableBytes) && Number.isFinite(capacity.totalBytes)
        && capacity.availableBytes >= 0 && capacity.totalBytes > 0 && capacity.availableBytes <= capacity.totalBytes;
      state = { ...state, storage: {
        availableBytes: valid ? capacity.availableBytes : null,
        minimumFreeBytes: deps.minimumFreeBytes ?? 0,
        reservedForBatchBytes: 0,
        safe: Boolean(valid && capacity.availableBytes >= (deps.minimumFreeBytes ?? 0)),
      } };
    } catch {
      state = { ...state, storage: { ...state.storage, availableBytes: null, reservedForBatchBytes: 0, safe: false } };
    }
  }

  /** One cheap synchronous read of /proc/mdstat per admission check; throws the refusal reason when a data disk is down. */
  function assertArrayAdmits(): void {
    const blocker = arrayAdmissionBlocker(deps.getArrayState?.());
    if (blocker) throw new ArrayAdmissionRefusal(blocker);
  }

  async function preflight(candidates: TdarrQueueCandidate[]): Promise<{ targets: TdarrQueueTarget[]; blocked: string[] }> {
    try {
      return { targets: await deps.client.preflight(candidates), blocked: [] };
    } catch (bulkError) {
      if (candidates.length === 1) {
        return { targets: [], blocked: [bulkError instanceof Error ? bulkError.message : "Tdarr preflight failed"] };
      }
      const targets: TdarrQueueTarget[] = [];
      const blocked: string[] = [];
      for (const candidate of candidates) {
        try {
          const [target] = await deps.client.preflight([candidate]);
          if (target) targets.push(target);
          else blocked.push(`${candidate.title}: Tdarr returned no target`);
        } catch (error) {
          blocked.push(`${candidate.title}: ${error instanceof Error ? error.message : "Tdarr preflight failed"}`);
        }
      }
      return { targets, blocked };
    }
  }

  function selectCandidates(workspace: QualityControlWorkspaceSnapshot, retries: ReturnType<QualityRetryService["candidates"]>, batchLimit: number, selectionSettings = settings) {
    const retryById = new Map(retries.map(row => [row.media_id, row]));
    let nextProbeCursor = probeCursor;
    const candidatesByMediaId = new Map((workspace.automationReady ?? workspace.ready)
      .flatMap((candidate) => candidate.mediaId == null ? [] : [[candidate.mediaId, candidate] as const]));
    for (const retry of retries) candidatesByMediaId.set(retry.media_id, {
      mediaId: retry.media_id, sourceTier: retry.sourceTier ?? candidatesByMediaId.get(retry.media_id)?.sourceTier ?? "",
    });
    // A planned second pass whose turn it is goes first; see encoderPassService.
    const passTurn = (item: MediaItem) => Number(Boolean((retryById.get(item.id) as { encoderPassPriority?: boolean } | undefined)?.encoderPassPriority));
    const byExpectedYield = (left: MediaItem, right: MediaItem) =>
      passTurn(right) - passTurn(left)
      || codecConversionPriority(left.codecNormalized) - codecConversionPriority(right.codecNormalized)
      || expectedYieldScore(right, candidatesByMediaId.get(right.id)?.sourceTier ?? "")
      - expectedYieldScore(left, candidatesByMediaId.get(left.id)?.sourceTier ?? "")
      || Number(retryById.has(right.id)) - Number(retryById.has(left.id))
      || (right.lastImportedAt ?? "").localeCompare(left.lastImportedAt ?? "")
      || left.id - right.id;
    // Only the approved candidates can ever be queued, so never read the rest of the library.
    const unresolved = deps.operationsRepository.getUnresolvedConversionTargets();
    const normalizePath = (path: string) => normalizeMediaPath(path).toLowerCase();
    const approved = deps.getMediaItems({ ids: [...candidatesByMediaId.keys()] })
      .filter((item) => item.status === "non-av1" && candidatesByMediaId.has(item.id))
      .sort(byExpectedYield);
    // An uncertain handoff belongs to its source, not just one selection hash.
    // Keep every alias quarantined without starving unrelated approved work.
    const eligible = approved.filter(item => !unresolved.mediaIds.has(item.id)
      && !unresolved.sourcePaths.has(normalizePath(item.path)));
    const unresolvedCount = approved.length - eligible.length;
    // Probe a bounded reserve when an earlier candidate is already in Tdarr or
    // fails its own preflight. Large libraries need enough reserve to move past
    // stale/duplicate/blocked head candidates without probing the entire library.
    const probeLimit = Math.min(eligible.length, Math.max(32, batchLimit * 8));
    const headLimit = Math.min(probeLimit, Math.max(8, batchLimit * 4));
    const head = priorityPreservingSelection(eligible, headLimit, selectionSettings.perCollectionLimit);
    const headIds = new Set(head.map((item) => item.id));
    const remainder = eligible.filter((item) => !headIds.has(item.id));
    const tailLimit = probeLimit - head.length;
    let tail: typeof eligible = [];
    if (tailLimit > 0 && remainder.length > 0) {
      const start = probeCursor % remainder.length;
      const rotated = [...remainder.slice(start), ...remainder.slice(0, start)];
      tail = priorityPreservingSelection(rotated, tailLimit, selectionSettings.perCollectionLimit);
      nextProbeCursor = (start + Math.max(1, tailLimit)) % remainder.length;
    }
    const ordered = [...head, ...tail].sort(byExpectedYield);
    return { ordered, eligible, approved, candidatesByMediaId, unresolved, unresolvedCount, nextProbeCursor };
  }

  async function run(): Promise<TdarrAutomationState> {
    refreshStateSettings();
    refreshStateForecast();
    if (!settings.enabled) {
      state = { ...state, status: "disabled" };
      return { ...state };
    }
    if (!state.maintenanceActive) {
      state = { ...state, status: "idle", lastRunAt: now(), lastError: null, lastErrorCode: null };
      return { ...state };
    }
    if (running) return { ...state };
    running = true;
    const previousError = state.lastError;
    state = { ...state, status: "running", lastSubmitted: 0, blockedItems: 0 };
    let auditFailureRecorded = false;

    try {
      const reservedForBatchBytes = 0;
      // Storage is the only local fail-closed gate that must run before the
      // remote readiness probe. It is cheap and prevents any later admission
      // work from inheriting stale green capacity evidence.
      state = { ...state, storage: { ...state.storage, availableBytes: null, reservedForBatchBytes, safe: false } };
      let storage;
      try { storage = deps.getStorageCapacity?.(); }
      catch { throw new Error("Doelopslag kon niet worden gemeten; controleer TDARR_STORAGE_PATH en de read-only mount."); }
      const minimumFreeBytes = deps.minimumFreeBytes ?? 0;
      if (!storage || !Number.isFinite(storage.availableBytes) || !Number.isFinite(storage.totalBytes)
        || storage.availableBytes < 0 || storage.totalBytes <= 0 || storage.availableBytes > storage.totalBytes) {
        throw new Error("Geen geldige opslagmeting; configureer TDARR_STORAGE_PATH voor de werkelijke Tdarr-doelopslag.");
      }
      const storageSafe = storage.availableBytes >= minimumFreeBytes;
      state = {
        ...state,
        storage: { availableBytes: storage.availableBytes, minimumFreeBytes, reservedForBatchBytes, safe: storageSafe },
      };
      if (!storageSafe) {
        const availableGiB = Math.round(storage.availableBytes / (1024 ** 3));
        const requiredGiB = Math.round(minimumFreeBytes / (1024 ** 3));
        throw new Error(`Automatische overdracht gepauzeerd: ${availableGiB} GiB vrij, minimaal ${requiredGiB} GiB nodig.`);
      }

      // Reconcile already accepted work before asking Tdarr for additional
      // readiness information. A full bounded buffer requires no new handoff.
      await deps.queueService.refreshActive();
      // A per-node resume does not override Tdarr's independent global pause.
      // Check even with a full admitted buffer: otherwise a queued item masks
      // the pause indefinitely as an apparently healthy idle scheduler.
      const globalPause = await deps.client.getGlobalPause?.();
      if (globalPause?.paused) {
        throw new Error(globalPause.reason === "cache"
          ? "Tdarr heeft alle nodes gepauzeerd wegens de transcodecache; herstel de cacheblokkade in Tdarr. Lopende overdrachten blijven behouden."
          : "De algemene Tdarr-pauze voor alle nodes staat aan. Hervat ‘Pause all nodes’ in Tdarr; een individuele ongepauzeerde node kan hierdoor geen nieuwe taken starten.");
      }
      // A downed Unraid data disk blocks new admission, also with a full buffer
      // so the reason stays visible. Accepted and running work is left alone:
      // the reconciliation above already ran and nothing here pauses or cancels.
      assertArrayAdmits();
      const trackedActive = deps.operationsRepository.listActiveTdarrQueueItems(maxActiveJobs(settings.maxActive) + 1);
      let active = trackedActive.length;
      if (active >= maxActiveJobs(settings.maxActive)) {
        const workspace = await (deps.getQualityWorkspace?.() ?? deps.qualityControlRepository.getWorkspace());
        const retries = deps.qualityRetries?.candidates() ?? [];
        const pendingReady = workspace.summary.states["ready-to-encode"] + retries.length;
        state = { ...state, active, pendingReady, status: "idle", lastRunAt: now(), lastError: null, lastErrorCode: null };
        refreshStateForecast();
        return { ...state };
      }

      const connection = await deps.client.checkConnection();
      if (!connection.reachable) throw new Error(connection.error ?? "Tdarr is niet bereikbaar");
      if (!connection.qualityReporting.ready) throw new Error(connection.qualityReporting.error ?? "De Tdarr-kwaliteitspoort is niet gereed");
      const usableWorkers = connection.nodes.filter((node) => !node.paused).reduce((sum, node) => sum + node.workers, 0);
      if (usableWorkers === 0) throw new Error("Tdarr heeft geen actieve verwerkingsworker");

      const usableNodes = connection.nodes.filter((node) => !node.paused);
      const requiresGpu = usableNodes.some((node) => node.gpuWorkers > 0)
        && usableNodes.every((node) => node.cpuWorkers === 0);
      // Worker limits describe configured capacity, not functioning hardware.
      // A known monitor failure must not feed an NVENC error loop.
      if (requiresGpu && connection.gpu?.configured && !connection.gpu.available) {
        throw new Error("NVIDIA-GPU is niet beschikbaar; herstel de GPU op de Tdarr-host voordat automatische omzettingen hervatten. Healthchecks kunnen wel blijven draaien.");
      }

      const workspace = await (deps.getQualityWorkspace?.() ?? deps.qualityControlRepository.getWorkspace());
      const workspaceCache = "cache" in workspace
        ? workspace.cache as { stale?: boolean; evidenceStale?: boolean } | undefined
        : undefined;
      if (workspaceCache?.stale) {
        if (workspaceCache.evidenceStale) throw new Error("Er is nog geen geldig afgerond bronkwaliteitsrapport beschikbaar voor automatische Tdarr-overdracht.");
        throw new Error("De kwaliteitswerkvoorraad wordt nog vernieuwd; automatische Tdarr-overdracht wacht op een actuele snapshot.");
      }
      const retries = deps.qualityRetries?.candidates() ?? [];
      const retryById = new Map(retries.map(row => [row.media_id, row]));
      const pendingReady = workspace.summary.states["ready-to-encode"] + retries.length;
      state = { ...state, active, pendingReady };
      refreshStateForecast();
      const capacity = Math.max(0, maxActiveJobs(settings.maxActive) - active);
      if (capacity === 0 || pendingReady === 0) {
        state = { ...state, status: "idle", lastRunAt: now(), lastError: null, lastErrorCode: null };
        return { ...state };
      }

      const batchLimit = Math.min(settings.batchSize, capacity);
      const { ordered, unresolved, unresolvedCount, nextProbeCursor } = selectCandidates(workspace, retries, batchLimit);
      const normalizePath = (path: string) => normalizeMediaPath(path).toLowerCase();
      state = { ...state, blockedItems: unresolvedCount };
      if (ordered.length === 0 && unresolvedCount > 0) {
        throw new Error(`${unresolvedCount === 1 ? "1 bron wacht" : `${unresolvedCount} bronnen wachten`} op controle van een onzekere overdracht; geen nieuwe indiening uitgevoerd.`);
      }
      probeCursor = nextProbeCursor;
      const selected = ordered.slice(0, batchLimit);
      if (selected.length === 0) {
        state = { ...state, status: "attention", lastRunAt: now(), lastError: "Goedgekeurde bronnen konden niet aan actuele niet-AV1 bibliotheekitems worden gekoppeld.", lastErrorCode: null };
        return { ...state };
      }

      const reserves = ordered.map(sourceReserveBytes).filter(Number.isFinite);
      const hasStorageEligibleCandidate = reserves.some(reserve => storage.availableBytes >= minimumFreeBytes + reserve);
      if (!hasStorageEligibleCandidate) {
        if (reserves.length === 0) throw new Error("Automatische overdracht wacht op een betrouwbare brongrootte.");
        const requiredReserveBytes = reserves[0]!;
        const availableGiB = Math.round(storage.availableBytes / (1024 ** 3));
        const requiredGiB = Math.round((minimumFreeBytes + requiredReserveBytes) / (1024 ** 3));
        state = { ...state, storage: { ...state.storage, reservedForBatchBytes: requiredReserveBytes, safe: false } };
        throw new Error(`Automatische overdracht gepauzeerd: ${availableGiB} GiB vrij, minimaal ${requiredGiB} GiB nodig inclusief batchreserve.`);
      }

      // Count manually started native jobs too. Match known paths so a tracked
      // processing job is not counted twice; unknown native paths stay conservative.
      const isHealthcheck = (type: string | undefined) => typeof type === "string" && type.startsWith("healthcheck");
      const nativePaths = new Set(connection.nodes.flatMap(node => node.active?.filter(worker => !isHealthcheck(worker.type)) ?? [])
        .flatMap(worker => worker.file ? [worker.file.replaceAll("\\", "/")] : []));
      // Healthcheck workers have their own Tdarr pool. Counting them against
      // maxActive would starve a one-slot transcode buffer indefinitely.
      // Unknown workers remain counted so incomplete telemetry fails closed.
      const nativeActive = connection.nodes.reduce((sum, node) => sum
        + (node.active ? node.active.filter(worker => !isHealthcheck(worker.type)).length
          + Math.max(0, node.activeWorkers - node.active.length) : node.activeWorkers), 0);
      const activeCollectionCounts = new Map<string, number>();
      for (const nativePath of nativePaths) {
        const key = collectionKey(nativePath);
        activeCollectionCounts.set(key, (activeCollectionCounts.get(key) ?? 0) + 1);
      }
      for (const item of trackedActive) {
        const normalizedTdarrPath = item.tdarrPath?.replaceAll("\\", "/");
        if (normalizedTdarrPath && nativePaths.has(normalizedTdarrPath)) continue;
        if (!item.sourcePath) continue;
        const key = collectionKey(item.sourcePath);
        activeCollectionCounts.set(key, (activeCollectionCounts.get(key) ?? 0) + 1);
      }
      active = nativeActive + trackedActive.filter(item => !nativePaths.has(item.tdarrPath?.replaceAll("\\", "/"))).length;
      state = { ...state, active };
      const admissionLimit = Math.min(batchLimit, Math.max(0, maxActiveJobs(settings.maxActive) - active));
      if (admissionLimit === 0) {
        state = { ...state, status: "idle", lastRunAt: now(), lastError: null, lastErrorCode: null };
        return { ...state };
      }
      const checked: { targets: TdarrQueueTarget[]; blocked: string[] } = {
        targets: [], blocked: unresolvedCount > 0 ? [`${countWords(unresolvedCount, "bron", "bronnen")} uitgesloten wegens onzekere overdracht`] : [],
      };
      const blockedCount = () => unresolvedCount + checked.blocked.length - (unresolvedCount > 0 ? 1 : 0);
      const selectedById = new Map(ordered.map((item) => [item.id, item]));
      for (let offset = 0; offset < ordered.length && checked.targets.length < admissionLimit;) {
        refreshStateSettings();
        if (!settings.enabled || !state.maintenanceActive) break;
        // Collection slots belong to the whole accepted batch, not to each
        // priority tier or scheduler tick. A failed preflight does not consume a new slot.
        const collectionCounts = new Map(activeCollectionCounts);
        for (const target of checked.targets) {
          const key = collectionKey(selectedById.get(target.id)!.path);
          collectionCounts.set(key, (collectionCounts.get(key) ?? 0) + 1);
        }
        const next: MediaItem[] = [];
        while (offset < ordered.length && next.length === 0) {
          const candidate = ordered[offset++]!;
          if (!Number.isFinite(sourceReserveBytes(candidate))) continue;
          const key = collectionKey(candidate.path);
          const count = collectionCounts.get(key) ?? 0;
          if (count >= settings.perCollectionLimit) continue;
          next.push(candidate);
          collectionCounts.set(key, count + 1);
        }
        if (next.length === 0) break;
        const reserve = [...checked.targets.map(target => selectedById.get(target.id)!), ...next]
          .reduce((sum, item) => sum + sourceReserveBytes(item), 0);
        // Re-measure for replacement candidates: the later file may be larger.
        state = { ...state, storage: { ...state.storage, safe: false, availableBytes: null, reservedForBatchBytes: reserve } };
        let currentStorage;
        try { currentStorage = deps.getStorageCapacity?.(); }
        catch { throw new Error("Doelopslag kon niet worden gemeten; controleer TDARR_STORAGE_PATH en de read-only mount."); }
        if (!currentStorage || !Number.isFinite(currentStorage.availableBytes) || !Number.isFinite(currentStorage.totalBytes)
          || currentStorage.availableBytes < 0 || currentStorage.totalBytes <= 0 || currentStorage.availableBytes > currentStorage.totalBytes) {
          throw new Error("Geen geldige opslagmeting tijdens automatische Tdarr-voorcontrole.");
        }
        const floorSafe = currentStorage.availableBytes >= minimumFreeBytes;
        const safe = floorSafe && currentStorage.availableBytes >= minimumFreeBytes + reserve;
        state = { ...state, storage: { ...state.storage, availableBytes: currentStorage.availableBytes, safe } };
        if (!floorSafe) throw new Error("Automatische overdracht gepauzeerd: vrije opslag ligt onder de minimumreserve.");
        if (!safe) {
          checked.blocked.push(`${next[0]!.title}: onvoldoende vrije opslag inclusief batchreserve`);
          continue;
        }
        const result = await preflight(next.map(({ id, title, path }) => ({ id, title, path })));
        for (const target of result.targets) {
          if (unresolved.tdarrPaths.has(normalizePath(target.tdarrPath))) {
            checked.blocked.push(`${target.title}: doelpad heeft een onzekere overdracht`);
          } else checked.targets.push(target);
        }
        checked.blocked.push(...result.blocked);
      }
      const acceptedItems = checked.targets.map((target) => selectedById.get(target.id)!).filter(Boolean);
      // No await follows this final admission check before local claiming. A
      // pause during preflight therefore leaves the retry pending, unclaimed.
      refreshStateSettings();
      if (!settings.enabled || !state.maintenanceActive) {
        state = { ...state, status: settings.enabled ? "idle" : "disabled", lastRunAt: now(), lastError: null, lastErrorCode: null };
        return { ...state };
      }
      if (checked.targets.length === 0) {
        const message = checked.blocked.slice(0, 3).join(" | ") || "Geen enkel Tdarr-doel doorstond de voorcontrole";
        deps.operationsRepository.addIntegrationAudit({ integration: "tdarr-auto", action: "preflight", itemCount: selected.length, status: "failed", createdAt: now(), detail: message });
        auditFailureRecorded = true;
        state = { ...state, blockedItems: blockedCount() };
        throw new Error(message);
      }

      const batchId = createBatchId();
      const createdAt = now();
      const canonicalPayload = payloadJson(batchId, createdAt, acceptedItems, checked.targets);
      const batch = deps.operationsRepository.getOrCreateConversionBatch({
        batchId,
        selectionHash: createHash("sha256").update(selectionHash(acceptedItems, checked.targets)
          + JSON.stringify(acceptedItems.map(item => {
            const retry = retryById.get(item.id) as { external_run_id: string; handoffKey?: string } | undefined;
            return retry?.handoffKey ?? retry?.external_run_id ?? null;
          }))).digest("hex"),
        mediaIds: acceptedItems.map((item) => item.id).sort((left, right) => left - right),
        status: "previewed",
        createdAt,
        payloadJson: canonicalPayload,
        detail: "Automatisch door Media Fidelity Control voorbereid",
      });
      if (batch.status === "submitted" || batch.status === "submitting" || batch.status === "indeterminate") {
        throw new Error(`Automatische batch ${batch.batchId} heeft al status ${batch.status}; controleer de overdracht.`);
      }

      const selectedRetries = acceptedItems.flatMap(item => {
        const retry = retryById.get(item.id);
        return retry ? [{ item, retry }] : [];
      });
      if (selectedRetries.length > 0) {
        // A claimed batch is itself visible as unresolved. Recheck eligibility
        // before that claim, then use the exclusive retry transition below.
        const currentRetries = new Set(deps.qualityRetries?.candidates().map(candidate => candidate.external_run_id));
        if (selectedRetries.some(({ retry }) => !currentRetries.has(retry.external_run_id))) {
          throw new Error("Kwaliteitspoging is niet meer actueel of al geclaimd; er is nog geen Tdarr-write uitgevoerd.");
        }
      }

      // Preflight and connection checks can take long enough for destination
      // capacity to change. Re-measure directly before claiming the batch so a
      // stale green measurement can never authorize a queue mutation.
      const finalReserve = acceptedItems.reduce((sum, item) => sum + sourceReserveBytes(item), 0);
      state = { ...state, storage: { ...state.storage, safe: false, availableBytes: null, reservedForBatchBytes: finalReserve } };
      let finalStorage;
      try { finalStorage = deps.getStorageCapacity?.(); }
      catch { throw new Error("Doelopslag kon vlak voor Tdarr-overdracht niet opnieuw worden gemeten."); }
      if (!finalStorage || !Number.isFinite(finalStorage.availableBytes) || !Number.isFinite(finalStorage.totalBytes)
        || finalStorage.availableBytes < 0 || finalStorage.totalBytes <= 0 || finalStorage.availableBytes > finalStorage.totalBytes) {
        throw new Error("Geen geldige laatste opslagmeting; automatische Tdarr-overdracht is gestopt vóór batchclaim.");
      }
      const finalStorageSafe = finalStorage.availableBytes >= minimumFreeBytes + finalReserve;
      state = { ...state, storage: { ...state.storage, availableBytes: finalStorage.availableBytes, safe: finalStorageSafe } };
      if (!finalStorageSafe) throw new Error("Automatische overdracht gepauzeerd: vrije opslag veranderde tijdens de voorcontrole.");
      // Preflight awaited Tdarr; a disk that dropped meanwhile must not authorize this claim.
      assertArrayAdmits();

      // A manual handoff may have become uncertain while remote preflight was
      // awaiting. Re-read immediately before the synchronous local claim.
      const latestUnresolved = deps.operationsRepository.getUnresolvedConversionTargets();
      const newlyUnresolved = checked.targets.filter(target => latestUnresolved.mediaIds.has(target.id)
        || latestUnresolved.sourcePaths.has(normalizePath(selectedById.get(target.id)!.path))
        || latestUnresolved.tdarrPaths.has(normalizePath(target.tdarrPath)));
      if (newlyUnresolved.length > 0) {
        state = { ...state, blockedItems: blockedCount() + newlyUnresolved.length };
        throw new Error("Een geselecteerde bron kreeg tijdens de voorcontrole een onzekere overdracht; geen nieuwe indiening uitgevoerd.");
      }

      const claimed = deps.operationsRepository.claimConversionBatch(batch.batchId, createdAt, canonicalPayload);
      if (!claimed) throw new Error(`Automatische batch ${batch.batchId} kon niet exclusief worden geclaimd.`);

      const dispatchedRetryIds: string[] = [];
      try {
        for (const { item, retry } of selectedRetries) {
          if (!deps.qualityRetries?.dispatch(retry.external_run_id)) {
            throw new Error("Kwaliteitspoging is niet meer actueel of al geclaimd");
          }
          dispatchedRetryIds.push(retry.external_run_id);
          // Persist only after the exclusive claim. Binding itself is not
          // delivery evidence; native queue/terminal records determine progress.
          deps.recoveryProgress?.bind(retry.external_run_id, `tdarr:${batch.batchId}:${item.id}`);
        }
      } catch (error) {
        for (const runId of dispatchedRetryIds) deps.qualityRetries?.releaseDispatch(runId);
        const detail = `${error instanceof Error ? error.message : "Kwaliteitspoging kon niet worden geclaimd"}; er is nog geen Tdarr-write uitgevoerd.`;
        deps.operationsRepository.finishConversionBatchAttempt(batch.batchId, "failed", now(), detail);
        throw new Error(detail, { cause: error });
      }

      let recoveredDeliveryDetail: string | null = null;
      let queueCallStarted = false;
      try {
        queueCallStarted = true;
        await deps.client.queue(checked.targets);
        for (const item of acceptedItems) {
          const retry = retryById.get(item.id);
          if (retry) deps.qualityRetries?.delivery(retry.external_run_id, "submitted");
        }
        deps.queueService.recordSubmission(
          batch.batchId,
          checked.targets,
          new Map(acceptedItems.map((item) => [item.id, item.sizeBytes ?? null])),
          new Map(acceptedItems.map((item) => [item.id, item.codecNormalized ?? null])),
          new Map(acceptedItems.map((item) => [item.id, item.lastImportedAt ?? null])),
          createdAt,
        );
        deps.operationsRepository.finishConversionBatchAttempt(batch.batchId, "submitted", now());
      } catch (error) {
        const definitelyNotSubmitted = !queueCallStarted
          || (error instanceof TdarrQueueHandoffError && error.deliveryState === "not-submitted");
        if (definitelyNotSubmitted) {
          for (const runId of dispatchedRetryIds) deps.qualityRetries?.releaseDispatch(runId);
          const detail = `${error instanceof Error ? error.message : "Automatische Tdarr-overdracht is mislukt"}; er is geen Tdarr-mutatie door deze overdracht gestart.`;
          deps.operationsRepository.finishConversionBatchAttempt(batch.batchId, "failed", now(), detail);
          throw new Error(detail, { cause: error });
        }

        const probe = await deps.queueService.probeDelivery!(checked.targets);
        const confirmedIds = new Set(probe.confirmed.map((target) => target.id));
        const confirmedItems = acceptedItems.filter((item) => confirmedIds.has(item.id));
        if (probe.confirmed.length > 0) {
          deps.queueService.recordSubmission(
            batch.batchId,
            probe.confirmed,
            new Map(confirmedItems.map((item) => [item.id, item.sizeBytes ?? null])),
            new Map(confirmedItems.map((item) => [item.id, item.codecNormalized ?? null])),
            new Map(confirmedItems.map((item) => [item.id, item.lastImportedAt ?? null])),
            createdAt,
          );
        }
        for (const item of acceptedItems) {
          const retry = retryById.get(item.id);
          if (retry) deps.qualityRetries?.delivery(retry.external_run_id, confirmedIds.has(item.id) ? "submitted" : "indeterminate");
        }
        if (probe.confirmed.length === checked.targets.length) {
          recoveredDeliveryDetail = recoveredDeliveryText(probe.confirmed.length);
          deps.operationsRepository.finishConversionBatchAttempt(batch.batchId, "submitted", now(), recoveredDeliveryDetail);
        } else {
          const unresolved = probe.unresolved.slice(0, 3).map((item) => `${item.target.title}: ${item.status}`).join(" | ");
          const detail = `${error instanceof Error ? error.message : "Automatische Tdarr-overdracht is mislukt"}; ${probe.confirmed.length}/${checked.targets.length} ${checked.targets.length === 1 ? "doel" : "doelen"} ${probe.confirmed.length === 1 ? "kon" : "konden"} als queued/processing worden bevestigd${unresolved ? `; onduidelijk: ${unresolved}` : ""}. Niet opnieuw indienen zonder reconciliatie.`;
          deps.operationsRepository.finishConversionBatchAttempt(batch.batchId, "indeterminate", now(), detail);
          throw new Error(detail, { cause: error });
        }
      }

      deps.operationsRepository.addIntegrationAudit({
        integration: "tdarr-auto",
        action: "queue",
        itemCount: checked.targets.length,
        status: "submitted",
        createdAt,
        detail: recoveredDeliveryDetail ?? (blockedCount() > 0 ? `${blockedCount() === 1 ? "1 ander bestand" : `${blockedCount()} andere bestanden`} geblokkeerd tijdens voorcontrole` : undefined),
      });
      state = {
        ...state,
        status: checked.blocked.length > 0 ? "attention" : "idle",
        active: active + checked.targets.length,
        pendingReady: Math.max(0, pendingReady - checked.targets.length),
        blockedItems: blockedCount(),
        lastRunAt: now(),
        lastSubmitted: checked.targets.length,
        lastBatchId: batch.batchId,
        lastError: checked.blocked.length > 0 ? checked.blocked.slice(0, 3).join(" | ") : null,
        lastErrorCode: null,
      };
      return { ...state };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Automatische Tdarr-doorstroming is mislukt";
      if (!auditFailureRecorded && message !== previousError) {
        deps.operationsRepository.addIntegrationAudit({ integration: "tdarr-auto", action: "queue", itemCount: 0, status: "failed", createdAt: now(), detail: message });
      }
      state = { ...state, status: "attention", lastRunAt: now(), lastError: message, lastErrorCode: error instanceof ArrayAdmissionRefusal ? "array" : null };
      return { ...state };
    } finally {
      running = false;
    }
  }

  return {
    async getCandidatePreview() {
      // Read only: no reconciliation, cursor advance, queue claim or native write.
      const workspace = await (deps.getQualityWorkspace?.() ?? deps.qualityControlRepository.getWorkspace());
      if ("cache" in workspace && (workspace.cache as { stale?: boolean } | undefined)?.stale) {
        throw new Error("De kwaliteitswerkvoorraad wordt vernieuwd; de kandidaten zijn nog niet actueel.");
      }
      const currentSettings = deps.operationsRepository.getTdarrAutomationSettings(defaults);
      const maxActive = maxActiveJobs(currentSettings.maxActive);
      const trackedActive = deps.operationsRepository.listActiveTdarrQueueItems(maxActive + 1);
      // While the buffer is full, show the next probe as if one slot becomes free.
      const batchLimit = Math.max(1, Math.min(currentSettings.batchSize, maxActive - trackedActive.length));
      const selection = selectCandidates(workspace, deps.qualityRetries?.candidates({ readOnly: true }) ?? [], batchLimit, currentSettings);
      return {
        checkedAt: now(), selectionStrategy: "quality-yield", totalEligible: selection.eligible.length,
        excludedUncertain: selection.unresolvedCount,
        items: selection.ordered.slice(0, 5).map((item, index) => ({
          mediaId: item.id, title: item.title, secondaryTitle: item.secondaryTitle ?? null, codec: item.codecNormalized,
          sourceTier: selection.candidatesByMediaId.get(item.id)?.sourceTier || "Onbekend",
          sizeBytes: item.sizeBytes ?? null, rank: index + 1,
          reason: "Eerst codecprioriteit (H.264), daarna verwachte winst uit bronklasse en omvang. Bij gelijke winst volgen herstel, importdatum en identiteit.",
        })),
      };
    },
    getState: () => { refreshDisabledStorageSnapshot(); refreshStateForecast(); return { ...state }; },
    // Webhook admission must never inherit dashboard metric refresh latency or
    // SQLite lock contention. Settings are kept current by run/updateSettings;
    // only the time-dependent maintenance calculation is performed here.
    getAdmissionState: () => ({ enabled: settings.enabled, maintenanceActive: inMaintenanceWindow(settings) }),
    run,
    async startConservatively() {
      refreshStateSettings();
      if (settings.enabled) return run();
      if (running) throw new Error("Een automatische Tdarr-controle loopt al; probeer opnieuw na de statusverversing.");
      const startRevision = settingsRevision;
      const startSettings = JSON.stringify(settings);
      const nextSettings = { ...settings, enabled: true, batchSize: 1, maxActive: 1, perCollectionLimit: 1 };
      if (!inMaintenanceWindow(nextSettings)) throw new Error("Het ingestelde verwerkingstijdvenster is nu gesloten.");
      assertArrayAdmits();
      let storage;
      try { storage = deps.getStorageCapacity?.(); }
      catch { throw new Error("Doelopslag kon niet worden gemeten; controleer de read-only opslagmount."); }
      const floor = deps.minimumFreeBytes ?? 0;
      if (!storage || !Number.isFinite(storage.availableBytes) || !Number.isFinite(storage.totalBytes)
        || storage.availableBytes < 0 || storage.totalBytes <= 0 || storage.availableBytes > storage.totalBytes) {
        throw new Error("Geen geldige opslagmeting; automatische omzettingen blijven uit.");
      }
      if (storage.availableBytes < floor) {
        throw new Error(`Omzettingen blijven uit: ${Math.round(storage.availableBytes / (1024 ** 3))} GiB vrij, minimaal ${Math.round(floor / (1024 ** 3))} GiB vereist.`);
      }
      const connection = await deps.client.checkConnection();
      if (!connection.reachable) throw new Error(connection.error ?? "Tdarr is niet bereikbaar.");
      if (!connection.qualityReporting.ready) throw new Error(connection.qualityReporting.error ?? "De Tdarr-kwaliteitsflows zijn niet gereed.");
      if (!connection.nodes.some(node => !node.paused && node.workers > 0)) throw new Error("Hervat eerst een Tdarr-node met een verwerkingsworker.");
      refreshStateSettings();
      if (settingsRevision !== startRevision || JSON.stringify(settings) !== startSettings) {
        throw new Error("De verwerkingsinstellingen zijn tijdens de startcontrole gewijzigd; de laatste instelling blijft gelden.");
      }
      // Persist the operator's intent independently of immediate admission. The
      // scheduler rechecks every gate when quality evidence or capacity changes.
      synchronizeSettingsState(deps.operationsRepository.saveTdarrAutomationSettings(nextSettings, now()));
      return run();
    },
    async updateSettings(nextSettings) {
      settingsRevision += 1;
      synchronizeSettingsState(deps.operationsRepository.saveTdarrAutomationSettings(nextSettings, now()));
      refreshStateForecast();
      state = { ...state, status: settings.enabled ? "idle" : "disabled", lastError: null, lastErrorCode: null };
      return settings.enabled ? run() : { ...state };
    },
  };
}
