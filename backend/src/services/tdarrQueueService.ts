import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import { FAILURE_CLASSIFIER_VERSION } from "../integrations/tdarrClient";
import { preservationMessage } from "../domain/preservation";
import type { createOperationsRepository, TdarrQueueItem } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";

type OperationsRepository = ReturnType<typeof createOperationsRepository>;

export type TdarrDeliveryProbe = {
  confirmed: TdarrQueueTarget[];
  unresolved: Array<{ target: TdarrQueueTarget; status: string; detail: string }>;
  failedChecks: number;
};

export type TdarrQueueReconciliationState = {
  status: "healthy" | "degraded" | "action-required";
  active: number;
  stale: number;
  unknown: number;
  failedChecks: number;
  oldestActiveAt: string | null;
  blockers: string[];
  checkedAt: string | null;
};

export type TdarrQueueService = {
  recordSubmission: (
    batchId: string,
    targets: TdarrQueueTarget[],
    sourceSizes: Map<number, number | null>,
    sourceCodecs?: Map<number, string | null>,
    sourceImportedAt?: Map<number, string | null>,
    submittedAt?: string,
  ) => void;
  probeDelivery?: (targets: TdarrQueueTarget[]) => Promise<TdarrDeliveryProbe>;
  recoverTracking?: () => { recovered: number };
  refreshActive: () => Promise<{ checked: number; failed: number }>;
  getReconciliationState?: () => TdarrQueueReconciliationState;
  reconcileVerifiedCompletion?: (id: number, mode: "preview" | "apply") => VerifiedCompletionReconciliation;
  listVerifiedCompletionCandidates?: () => VerifiedCompletionCandidates;
  enrichFailureCauses?: (limit?: number) => Promise<{ checked: number; found: number }>;
  list: (limit?: number) => TdarrQueueItem[];
  listRecentResolved?: (limit?: number) => Array<Pick<TdarrQueueItem, "sourcePath" | "tdarrPath" | "submittedAt" | "lastCheckedAt">>;
};

type QueueRowState = Pick<TdarrQueueItem, "status" | "terminalOutcome" | "tdarrStatus">;
export type VerifiedCompletionReconciliation =
  | { result: "not-found" }
  | { result: "ineligible"; id: number; reason: string; current: QueueRowState }
  | { result: "already-reconciled"; id: number; current: QueueRowState }
  | { result: "eligible" | "applied"; id: number; reporterRunId: string; route: "import" | "same-path-sync"; before: QueueRowState; after: QueueRowState };

export type VerifiedCompletionCandidates = {
  scanned: number;
  candidates: Array<{ id: number; title: string; secondaryTitle: string | null; sourcePath: string; submittedAt: string; lastCheckedAt: string | null;
    reporterRunId: string; route: "import" | "same-path-sync" }>;
};

function completionMessage(reporterRunId: string, route: "import" | "same-path-sync", lateNativeDetail: string | null): string {
  const confirmed = route === "same-path-sync"
    ? `Geslaagde omzetting bevestigd door kwaliteitsrapport ${reporterRunId}; het bestand is op hetzelfde pad vervangen en door de bibliotheeksync als AV1 met de exacte outputgrootte waargenomen.`
    : `Geslaagde omzetting bevestigd door kwaliteitsrapport ${reporterRunId}; het oorspronkelijke bestand is vervangen.`;
  return lateNativeDetail === null ? confirmed
    : `${confirmed} Let op: Tdarr meldde daarna een fout in een afsluitende stap (${lateNativeDetail}); controleer de notificatie, niet de omzetting.`;
}

function toRunState(status: TdarrQueueItem["status"]): "queued" | "processing" | "completed" | "failed" {
  if (status === "processing") return "processing";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "queued";
}

function normalizedPath(value: string): string {
  return value.replaceAll("\\", "/").toLocaleLowerCase();
}

export function createTdarrQueueService(deps: {
  client: TdarrClient;
  operationsRepository: OperationsRepository;
  qualityControlRepository: QualityControlRepository;
  activeScanLimit?: number;
  staleAfterMs?: number;
  now?: () => string;
  /** Called when the settlement closed run records, so derived snapshots (statistics) can refresh. */
  onRunsSettled?: () => void;
}): TdarrQueueService {
  const now = deps.now ?? (() => new Date().toISOString());
  const staleAfterMs = deps.staleAfterMs ?? 20 * 60_000;
  let reconciliationState: TdarrQueueReconciliationState = {
    status: "healthy",
    active: 0,
    stale: 0,
    unknown: 0,
    failedChecks: 0,
    oldestActiveAt: null,
    blockers: [],
    checkedAt: null,
  };

  function recordSubmission(
    batchId: string,
    targets: TdarrQueueTarget[],
    sourceSizes: Map<number, number | null>,
    sourceCodecs = new Map<number, string | null>(),
    sourceImportedAt = new Map<number, string | null>(),
    submittedAt = now(),
  ): void {
    const items = targets.map((target) => ({
      batchId,
      mediaId: target.id,
      externalRunId: `tdarr:${batchId}:${target.id}`,
      sourcePath: target.path,
      tdarrPath: target.tdarrPath,
      tdarrLibraryId: target.libraryId,
      tdarrLibraryName: target.libraryName,
      sourceSizeBytes: sourceSizes.get(target.id) ?? null,
      sourceCodec: sourceCodecs.get(target.id) ?? null,
      submittedAt,
    }));
    deps.operationsRepository.saveTdarrQueueItems(items);
    for (const item of items) {
      deps.qualityControlRepository.recordTranscodeResult({
        externalRunId: item.externalRunId,
        mediaId: item.mediaId,
        sourcePath: item.sourcePath,
        state: "queued",
        sourceSizeBytes: sourceSizes.get(item.mediaId) ?? null,
        sourceImportedAt: sourceImportedAt.get(item.mediaId) ?? null,
        sourceCodec: sourceCodecs.get(item.mediaId) ?? null,
        outputCodec: "av1",
        pipelineVersion: "media-fidelity-2026.10",
        policyVersion: "adaptive-av1-v2",
        startedAt: submittedAt,
      });
    }
  }

  async function probeDelivery(targets: TdarrQueueTarget[]): Promise<TdarrDeliveryProbe> {
    const confirmed: TdarrQueueTarget[] = [];
    const unresolved: TdarrDeliveryProbe["unresolved"] = [];
    let failedChecks = 0;
    for (let offset = 0; offset < targets.length; offset += 8) {
      await Promise.all(targets.slice(offset, offset + 8).map(async (target) => {
        try {
          const observed = await deps.client.getFileStatus(target.tdarrPath);
          // Only current queue/worker state proves delivery without a reporter/job id.
          // A terminal FileJSONDB value may predate this handoff and must therefore
          // never be used to turn an indeterminate delivery into success.
          if (observed.status === "queued" || observed.status === "processing") {
            confirmed.push(target);
            return;
          }
          unresolved.push({ target, status: observed.status, detail: observed.detail });
        } catch (error) {
          failedChecks += 1;
          unresolved.push({
            target,
            status: "unreachable",
            detail: error instanceof Error ? error.message : "Tdarr status check failed",
          });
        }
      }));
    }
    const confirmedPaths = new Set(confirmed.map((target) => normalizedPath(target.tdarrPath)));
    confirmed.sort((left, right) => targets.findIndex((target) => normalizedPath(target.tdarrPath) === normalizedPath(left.tdarrPath))
      - targets.findIndex((target) => normalizedPath(target.tdarrPath) === normalizedPath(right.tdarrPath)));
    return {
      confirmed: confirmed.filter((target, index, rows) => rows.findIndex((row) => normalizedPath(row.tdarrPath) === normalizedPath(target.tdarrPath)) === index),
      unresolved: unresolved.filter((item) => !confirmedPaths.has(normalizedPath(item.target.tdarrPath))),
      failedChecks,
    };
  }

  function computeReconciliationState(failedChecks = reconciliationState.failedChecks): TdarrQueueReconciliationState {
    const active = deps.operationsRepository.listActiveTdarrQueueItems(deps.activeScanLimit ?? 200);
    const clock = Date.parse(now());
    const stale = active.filter((item) => {
      const observedAt = Date.parse(item.lastCheckedAt ?? item.submittedAt);
      return Number.isFinite(clock) && Number.isFinite(observedAt) && clock - observedAt > staleAfterMs;
    });
    const unknown = active.filter((item) => item.status === "unknown");
    const oldestActiveAt = active.map((item) => item.submittedAt).sort()[0] ?? null;
    const blockers: string[] = [];
    if (failedChecks > 0) blockers.push(`${failedChecks === 1 ? "1 Tdarr-statuscontrole kon" : `${failedChecks} Tdarr-statuscontroles konden`} niet worden uitgevoerd.`);
    if (unknown.length > 0) blockers.push(`${unknown.length === 1 ? "1 actieve overdracht heeft" : `${unknown.length} actieve overdrachten hebben`} een onduidelijke Tdarr-status.`);
    if (stale.length > 0) blockers.push(`${stale.length === 1 ? "1 actieve overdracht heeft" : `${stale.length} actieve overdrachten hebben`} al meer dan twintig minuten geen verse status.`);
    return {
      status: unknown.length > 0 || stale.length > 0 ? "action-required" : failedChecks > 0 ? "degraded" : "healthy",
      active: active.length,
      stale: stale.length,
      unknown: unknown.length,
      failedChecks,
      oldestActiveAt,
      blockers,
      checkedAt: now(),
    };
  }

  let refreshInFlight: Promise<{ checked: number; failed: number }> | null = null;
  async function refreshActiveOnce(): Promise<{ checked: number; failed: number }> {
      const active = deps.operationsRepository.listActiveTdarrQueueItems(deps.activeScanLimit ?? 200);
      let failed = 0;
      for (let offset = 0; offset < active.length; offset += 8) {
        await Promise.all(active.slice(offset, offset + 8).map(async (item) => {
          const checkedAt = now();
          try {
            const observed = await deps.client.getFileStatus(item.tdarrPath);
            // Successful MP4 -> MKV replacement removes the original native
            // FileJSONDB key. Its absence is not a new scan: use exact durable
            // reporter evidence, if available, to close the admitted operation.
            // A later Flow step (e.g. the Sonarr/Radarr notify) can fail natively
            // after the verified replacement was imported. The same unchanged exact
            // proof may then close transport; a retention decision never qualifies.
            const lateNativeFailure = observed.status === "failed" && !observed.preservationReason;
            const completed = observed.status === "scanning" || lateNativeFailure
              ? deps.qualityControlRepository.getVerifiedQueueCompletion?.(item) : null;
            if (completed) {
              // Close only transport admission. The reporter remains the single
              // terminal result and owner of quality/output evidence.
              deps.operationsRepository.updateTdarrQueueItem({ id: item.id, status: "completed", terminalOutcome: "completed", checkedAt,
                tdarrStatus: completionMessage(completed.reporterRunId, completed.route, lateNativeFailure ? observed.detail : null) });
              return;
            }
            const exactPreservation = observed.preservationReason
              ? deps.qualityControlRepository.getRecentPreservation(item.sourcePath, item.submittedAt)
              : null;
            const preservationReason = exactPreservation?.reason ?? observed.preservationReason ?? null;
            const preservationDetail = exactPreservation?.detail ?? null;
            const observedDetail = preservationReason
              ? exactPreservation?.error ?? preservationMessage(preservationReason, preservationDetail)
              : observed.detail;
            deps.operationsRepository.updateTdarrQueueItem({
              id: item.id,
              status: observed.status,
              tdarrStatus: observedDetail,
              checkedAt,
              terminalOutcome: preservationReason
                ? "retained"
                : observed.status === "completed" ? "completed" : observed.status === "failed" ? "failed" : null,
            });
            deps.qualityControlRepository.recordTranscodeResult({
              externalRunId: item.externalRunId,
              mediaId: item.mediaId,
              sourcePath: item.sourcePath,
              state: toRunState(observed.status),
              sourceSizeBytes: item.sourceSizeBytes,
              sourceCodec: item.sourceCodec,
              outputCodec: "av1",
              pipelineVersion: "media-fidelity-2026.10",
              policyVersion: "adaptive-av1-v2",
              startedAt: item.submittedAt,
              // A retained source is terminal too (legacy transport state: failed).
              // This is the time we observed termination, not a claimed encoder finish time.
              completedAt: observed.status === "completed" || observed.status === "failed" ? checkedAt : null,
              error: observed.status === "failed" ? observedDetail : null,
              preservationReason,
              preservationDetail,
              preservationEvidence: exactPreservation?.evidence ?? null,
            });
          } catch (error) {
            failed += 1;
            deps.operationsRepository.updateTdarrQueueItem({
              id: item.id,
              status: item.status,
              tdarrStatus: item.tdarrStatus ?? "Status check failed",
              checkedAt: item.lastCheckedAt ?? item.submittedAt,
              error: error instanceof Error ? error.message : "Tdarr status check failed",
            });
          }
        }));
      }
      reconciliationState = computeReconciliationState(failed);
      // After this pass: close the run records whose handoff closed above, or that a later run of the file superseded.
      const settled = deps.qualityControlRepository.settleStaleRuns?.();
      if (settled && (settled.superseded > 0 || settled.unconfirmed > 0)) deps.onRunsSettled?.();
      return { checked: active.length, failed };
  }

  const service: TdarrQueueService = {
    recordSubmission,
    probeDelivery,

    recoverTracking() {
      const active = deps.operationsRepository.listActiveTdarrQueueItems(deps.activeScanLimit ?? 200);
      let recovered = 0;
      for (const item of active) {
        const existingState = deps.qualityControlRepository.getTranscodeRunState(item.externalRunId);
        // A reporter can persist terminal evidence before the queue monitor has
        // updated its own row. Startup recovery must never regress that durable
        // result back to queued/processing; the next Tdarr refresh reconciles
        // the stale queue row independently.
        if (existingState === "completed" || existingState === "failed") continue;
        deps.qualityControlRepository.recordTranscodeResult({
          externalRunId: item.externalRunId,
          mediaId: item.mediaId,
          sourcePath: item.sourcePath,
          state: toRunState(item.status),
          sourceSizeBytes: item.sourceSizeBytes,
          sourceCodec: item.sourceCodec,
          outputCodec: "av1",
          pipelineVersion: "media-fidelity-2026.10",
          policyVersion: "adaptive-av1-v2",
          startedAt: item.submittedAt,
        });
        recovered += 1;
      }
      return { recovered };
    },

    refreshActive() {
      // The monitor, the automation and the manual refresh all call this. Overlapping passes would
      // check the same rows twice, and a late failure of the older pass would then write its stale
      // status over a row the newer pass just finished: join the pass already running instead.
      refreshInFlight ??= refreshActiveOnce().finally(() => { refreshInFlight = null; });
      return refreshInFlight;
    },
    // Bounded operator reconciliation for one terminal failed transport row
    // (e.g. a late notify failure after the verified replacement). It reuses
    // the exact completion proof, writes only this queue row and never the
    // reporter/transcode evidence, media, or Tdarr.
    reconcileVerifiedCompletion(id, mode) {
      const item = deps.operationsRepository.findTdarrQueueItem(id);
      if (!item) return { result: "not-found" };
      const current = { status: item.status, terminalOutcome: item.terminalOutcome, tdarrStatus: item.tdarrStatus };
      if (item.status === "completed" && item.terminalOutcome === "completed") return { result: "already-reconciled", id, current };
      if (item.status !== "failed" || item.terminalOutcome !== "failed") {
        return { result: "ineligible", id, current, reason: item.terminalOutcome === "retained"
          ? "Het bronbestand is bewust behouden; dat besluit wordt nooit overschreven."
          : "Alleen een afgesloten, mislukte overdracht kan op deze manier worden afgerond." };
      }
      const completed = deps.qualityControlRepository.getVerifiedQueueCompletion?.(item) ?? null;
      if (!completed) {
        return { result: "ineligible", id, current, reason: "Er is geen exact, eenduidig kwaliteits- en vervangingsbewijs voor deze overdracht." };
      }
      // Bind the proof to this attempt: the reporter must have finished before
      // the failure was observed, with no other handoff of the same media in
      // between. Otherwise a later successful retry would mask a real failure.
      const completedAt = Date.parse(completed.completedAt);
      const failureSeenAt = Date.parse(item.lastCheckedAt ?? "");
      if (!Number.isFinite(completedAt) || !Number.isFinite(failureSeenAt) || completedAt > failureSeenAt || item.mediaId == null
        || deps.operationsRepository.countOtherTdarrSubmissions({ id, mediaId: item.mediaId, after: item.submittedAt, until: completed.completedAt }) > 0) {
        return { result: "ineligible", id, current, reason: "Het kwaliteitsbewijs hoort bij een latere poging; deze overdracht zelf is echt mislukt en blijft zo staan." };
      }
      const after = { status: "completed" as const, terminalOutcome: "completed" as const,
        tdarrStatus: completionMessage(completed.reporterRunId, completed.route, item.tdarrStatus ?? "fout zonder detail") };
      if (mode === "apply") {
        deps.operationsRepository.updateTdarrQueueItem({ id, ...after, checkedAt: now(), error: null });
      }
      return { result: mode === "apply" ? "applied" : "eligible", id, reporterRunId: completed.reporterRunId, route: completed.route, before: current, after };
    },

    // Read-only: the same per-row preview, never an apply.
    listVerifiedCompletionCandidates() {
      const rows = deps.operationsRepository.listTerminalFailedTdarrQueueWithAv1Media();
      const candidates: VerifiedCompletionCandidates["candidates"] = [];
      for (const row of rows) {
        const preview = service.reconcileVerifiedCompletion!(row.id, "preview");
        if (preview.result !== "eligible") continue;
        const item = deps.operationsRepository.findTdarrQueueItem(row.id)!;
        // A later handoff already resolved this item; the read model shows it as history.
        if (item.laterOutcome) continue;
        candidates.push({ id: item.id, title: item.title, secondaryTitle: row.secondaryTitle, sourcePath: item.sourcePath, submittedAt: item.submittedAt,
          lastCheckedAt: item.lastCheckedAt, reporterRunId: preview.reporterRunId, route: preview.route });
      }
      return { scanned: rows.length, candidates };
    },

    // Explain failed handoffs with Tdarr's own job report, a few per tick so a
    // backlog never loads Tdarr. A lookup error leaves the row for a later tick.
    async enrichFailureCauses(limit = 5) {
      const lookup = deps.client.getFailureCause;
      if (!lookup) return { checked: 0, found: 0 };
      let checked = 0;
      let found = 0;
      let firstError: unknown = null;
      for (const row of deps.operationsRepository.listFailureCausePending(limit, FAILURE_CLASSIFIER_VERSION)) {
        try {
          const cause = await lookup(row.tdarrPath, row.submittedAt);
          deps.operationsRepository.recordFailureCause(row.id, cause && {
            reasonCode: cause.reasonCode, summary: cause.summary, detail: cause.technicalDetail, action: cause.action, jobId: cause.jobId,
          }, now(), FAILURE_CLASSIFIER_VERSION);
          checked += 1;
          if (cause) found += 1;
        } catch (error) {
          // Tdarr unreachable or slow: the row stays pending for a later tick.
          firstError ??= error;
        }
      }
      // A tick that could check nothing is worth one log line via the scheduler.
      if (checked === 0 && firstError !== null) throw firstError;
      return { checked, found };
    },

    getReconciliationState() {
      reconciliationState = computeReconciliationState(reconciliationState.failedChecks);
      return { ...reconciliationState, blockers: [...reconciliationState.blockers] };
    },

    list(limit = 100) {
      return deps.operationsRepository.listTdarrQueueItems(limit);
    },

    listRecentResolved(limit = 500) {
      return deps.operationsRepository.listRecentResolvedHandoffs(limit);
    },
  };
  return service;
}
