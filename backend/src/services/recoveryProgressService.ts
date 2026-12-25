import type { DatabaseConnection } from "../db/connection";
import { createTableWriteRevision } from "../db/tableWriteRevision";
import { isPreservedRun, type createQualityControlRepository } from "../repositories/qualityControlRepository";
import type { PreservationReasonCode } from "../domain/preservation";

export type RecoveryOutcome = "pending" | "dispatching" | "submitted" | "processing" | "verifying" | "completed" | "retained" | "failed" | "indeterminate" | "superseded" | "unknown";
type Request = { external_run_id: string; failed_run_id: string; result_run_id: string | null; media_id: number | null; source_path: string; source_size_bytes: number; source_imported_at: string | null; status: string; created_at: string };
type Attempt = { external_run_id: string; media_id: number | null; source_path: string; source_size_bytes: number; source_imported_at: string | null; source_fingerprint: string; attempt: number; status: string };
type Run = { external_run_id: string; media_id: number | null; source_path: string; output_path: string | null; source_size_bytes: number | null; source_imported_at: string | null; output_size_bytes: number | null; state: string; error: string | null; preservation_reason: PreservationReasonCode | null; created_at: string };
type Media = { id: number; path: string; size_bytes: number | null; last_imported_at: string | null; title: string };
type Queue = { external_run_id: string; status: string; media_id: number; source_path: string; source_size_bytes: number | null; submitted_at: string };
export type RecoveryProgressItem = { requestId: string; mediaId: number | null; title: string; sourcePath: string; createdAt: string; outcome: RecoveryOutcome; runId: string | null };
const outcomes: RecoveryOutcome[] = ["pending", "dispatching", "submitted", "processing", "verifying", "completed", "retained", "failed", "indeterminate", "superseded", "unknown"];

export function createRecoveryProgressService(db: DatabaseConnection, options: Partial<Pick<ReturnType<typeof createQualityControlRepository>, "getVerifiedQueueCompletion">> = {}) {
  const sameSource = (left: Pick<Request, "media_id" | "source_path" | "source_size_bytes" | "source_imported_at">, right: Pick<Run, "media_id" | "source_path" | "source_size_bytes" | "source_imported_at">) => left.media_id !== null && left.media_id === right.media_id
    && left.source_path.toLowerCase() === right.source_path.toLowerCase() && left.source_size_bytes === right.source_size_bytes && left.source_imported_at === right.source_imported_at;
  // Prepared once: the recovery observer builds this summary every 30 s for every request.
  const allRequests = db.prepare("SELECT * FROM quality_recovery_requests ORDER BY created_at DESC,external_run_id DESC");
  const requestMedia = db.prepare("SELECT id,path,size_bytes,last_imported_at,title FROM media_items WHERE id IN (SELECT media_id FROM quality_recovery_requests)");
  const run = db.prepare("SELECT * FROM transcode_runs WHERE external_run_id=?");
  const attemptById = db.prepare("SELECT * FROM quality_retry_attempts WHERE external_run_id=?");
  const latestAttempt = db.prepare(`SELECT * FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE AND source_fingerprint=? AND media_id=? AND source_size_bytes=? AND source_imported_at IS ? AND attempt>=? ORDER BY attempt DESC LIMIT 1`);
  const queueByPlan = db.prepare(`SELECT q.external_run_id,q.status,q.media_id,q.source_path,q.source_size_bytes,q.submitted_at FROM quality_recovery_dispatches b JOIN tdarr_queue_items q ON q.external_run_id=b.queue_run_id WHERE b.plan_run_id=?`);
  const previousAttempt = db.prepare(`SELECT external_run_id FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE AND source_fingerprint=? AND media_id=? AND source_size_bytes=? AND source_imported_at IS ? AND attempt=?`);
  const failedQuality = db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM quality_comparisons WHERE external_run_id=@id AND (passed=0 OR mean_score<threshold))
    OR EXISTS (SELECT 1 FROM stream_validations WHERE external_run_id=@id
      AND (hdr_metadata_passed=0 OR audio_passed=0 OR subtitles_passed=0 OR container_passed=0))`);
  // Everything project() reads, including getVerifiedQueueCompletion. The queue poll rewrites last_checked_at and
  // tdarr_status of every active handoff every 30 s and a run refresh rewrites updated_at; nothing here reads those.
  const revision = createTableWriteRevision(db, "recovery_progress_revision", [
    "quality_recovery_requests", "quality_recovery_dispatches", "quality_retry_attempts", "media_items",
    "transcode_runs", "tdarr_queue_items", "quality_comparisons", "stream_validations",
  ], { ignoreUpdatesOf: { tdarr_queue_items: ["last_checked_at", "tdarr_status", "error"], transcode_runs: ["updated_at"] } });
  let memo: { changes: string; total: number; counts: Record<RecoveryOutcome, number>; items: RecoveryProgressItem[] } | null = null;
  return {
    bind(planRunId: string, queueRunId: string) {
      // Written only alongside the scheduler's existing exclusive dispatch claim.
      // A retry may be released before delivery, so the next claim replaces it.
      db.prepare("INSERT INTO quality_recovery_dispatches(plan_run_id,queue_run_id) VALUES (?,?) ON CONFLICT(plan_run_id) DO UPDATE SET queue_run_id=excluded.queue_run_id").run(planRunId, queueRunId);
    },
    summary(includeAllItems = false) {
      // The summary depends on stored rows alone. While the revision of what it reads stands still, the previous
      // projection is still exact; the recovery observer asks every 30 s and otherwise re-derived every request.
      // Inside a transaction a matching memo may be used (a write there moves the revision) but none is stored:
      // a rollback would undo the rows while the revision stays.
      const changes = revision();
      let current = changes !== null && memo?.changes === changes ? memo : null;
      if (!current) {
        current = { changes: changes ?? "", ...project() };
        if (changes !== null && !db.inTransaction) memo = current;
      }
      const { total, counts, items } = current;
      return { total, counts: { ...counts }, items: includeAllItems ? [...items] : items.slice(0, 50), checkedAt: new Date().toISOString() };
    },
  };

  function project(): { total: number; counts: Record<RecoveryOutcome, number>; items: RecoveryProgressItem[] } {
    const requests = allRequests.all() as Request[];
    const mediaById = new Map((requestMedia.all() as Media[]).map(row => [row.id, row]));
    const counts = Object.fromEntries(outcomes.map(status => [status, 0])) as Record<RecoveryOutcome, number>;
    const items = requests.map(request => {
      const media = request.media_id === null ? undefined : mediaById.get(request.media_id);
      const firstAttempt = request.result_run_id ? attemptById.get(request.result_run_id) as Attempt | undefined : undefined;
      const attempt = firstAttempt && sameSource(request, firstAttempt)
        ? latestAttempt.get(firstAttempt.source_path, firstAttempt.source_fingerprint, firstAttempt.media_id, firstAttempt.source_size_bytes, firstAttempt.source_imported_at, firstAttempt.attempt) as Attempt | undefined : undefined;
      const direct = !firstAttempt && request.status === "finished" && request.result_run_id && request.result_run_id !== request.failed_run_id
        ? run.get(request.result_run_id) as Run | undefined : undefined;
      // A durable direct result binding is sufficient; an unrelated older
      // failure or an inconsistent retry-chain row must never stand in for it.
      const result = attempt ? run.get(attempt.external_run_id) as Run | undefined
        : direct && Date.parse(direct.created_at) >= Date.parse(request.created_at) ? direct : undefined;
      const plan = attempt ?? request;
      const terminalAttempt = attempt && !["pending", "dispatching", "submitted", "indeterminate"].includes(attempt.status);
      const previous = terminalAttempt && firstAttempt && attempt.attempt > firstAttempt.attempt
        ? previousAttempt.get(attempt.source_path, attempt.source_fingerprint, attempt.media_id, attempt.source_size_bytes, attempt.source_imported_at, attempt.attempt - 1) as { external_run_id: string } | undefined : undefined;
      let queuePlanId: string | undefined = plan.external_run_id;
      if (terminalAttempt) queuePlanId = firstAttempt && attempt.attempt > firstAttempt.attempt ? previous?.external_run_id : request.external_run_id;
      const queue = queuePlanId ? queueByPlan.get(queuePlanId) as Queue | undefined : undefined;
      const queueRun = queue ? run.get(queue.external_run_id) as Run | undefined : undefined;
      const validQueue = queueRun && sameSource(request, queueRun) && queue?.media_id === request.media_id
        && queue.source_path.toLowerCase() === request.source_path.toLowerCase() ? queue : undefined;
      const completion = validQueue ? options.getVerifiedQueueCompletion?.({ externalRunId: validQueue.external_run_id,
        mediaId: validQueue.media_id, sourcePath: validQueue.source_path, sourceSizeBytes: validQueue.source_size_bytes, submittedAt: validQueue.submitted_at }) : null;
      const confirmedRun = completion ? run.get(completion.reporterRunId) as Run | undefined : undefined;
      const verifiedResult = confirmedRun && sameSource(request, confirmedRun)
        && (request.result_run_id === null || result?.external_run_id === confirmedRun.external_run_id) ? confirmedRun : undefined;
      const matchedResult = result && sameSource(request, result) ? result : undefined;
      const validResult = matchedResult && (matchedResult.state !== "completed" || verifiedResult?.external_run_id === matchedResult.external_run_id) ? matchedResult : verifiedResult;
      const unverifiedOutput = matchedResult?.state === "completed" && !verifiedResult;
      const sourceCurrent = media && sameSource(request, { media_id: media.id, source_path: media.path, source_size_bytes: media.size_bytes, source_imported_at: media.last_imported_at });
      // A successful replacement changes the size/path. Only the directly bound
      // completed output can represent that generation; never another path run.
      const outputCurrent = verifiedResult || (media && matchedResult?.state === "completed" && matchedResult.output_size_bytes !== null
        && media.size_bytes === matchedResult.output_size_bytes && media.last_imported_at === request.source_imported_at
        && [request.source_path, matchedResult.output_path].some(path => path?.toLowerCase() === media.path.toLowerCase()));
      let outcome: RecoveryOutcome;
      if (!sourceCurrent && !outputCurrent || request.status === "superseded") outcome = "superseded";
      else if (plan.status === "indeterminate") outcome = "indeterminate";
      else if (plan.status === "pending") outcome = "pending";
      else if (plan.status === "dispatching") outcome = "dispatching";
      else if (verifiedResult) outcome = "completed";
      else if (unverifiedOutput && failedQuality.get({ id: matchedResult.external_run_id })) outcome = "failed";
      else if (plan.status === "submitted") outcome = validQueue?.status === "processing" ? "processing"
        : validQueue?.status === "failed" ? "failed" : validQueue?.status === "completed" ? "verifying" : "submitted";
      else if (validResult && isPreservedRun({ run_state: validResult.state, error: validResult.error, preservation_reason: validResult.preservation_reason })) outcome = "retained";
      else if (unverifiedOutput && attempt) outcome = attempt.status === "review" ? "failed" : "verifying";
      else if (validResult?.state === "failed") outcome = "failed";
      else if (validResult?.state === "processing") outcome = "processing";
      else outcome = "unknown";
      counts[outcome] += 1;
      return { requestId: request.external_run_id, mediaId: request.media_id, title: media?.title ?? request.source_path.split("/").at(-1) ?? request.source_path,
        sourcePath: request.source_path, createdAt: request.created_at, outcome, runId: verifiedResult?.external_run_id ?? validQueue?.external_run_id ?? validResult?.external_run_id ?? null } satisfies RecoveryProgressItem;
    });
    return { total: items.length, counts, items };
  }
}

export type RecoveryProgressService = ReturnType<typeof createRecoveryProgressService>;
