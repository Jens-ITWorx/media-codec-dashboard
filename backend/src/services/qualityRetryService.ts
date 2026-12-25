import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../db/connection";
import { parsePreservationEvidence, type PreservationReasonCode } from "../domain/preservation";
import { decideQualityRetry } from "../domain/qualityRetry";
import { REPLACED_SINCE_HANDOFF_SQL } from "../repositories/operationsRepository";
import { isPreservedRun, type QualityControlRepository, type TranscodeResultInput } from "../repositories/qualityControlRepository";
import type { TdarrRecoveryFile } from "../integrations/tdarrClient";
import type { EncoderPassService } from "./encoderPassService";

const ABANDONED_RUN_MS = 24 * 60 * 60 * 1000;
/** An approved conversion costs hours of GPU time; when the replacement keeps failing, someone has to look. */
const MAX_AUTOMATIC_REPLACEMENTS = 2;
/** A full graphics card ends a job within seconds, so more attempts cost nothing; the wait gives the other program time to finish. */
const MAX_AUTOMATIC_GPU_ATTEMPTS = 6;
const GPU_MEMORY_WAIT_MS = 15 * 60_000;

export type RecoveryReviewItem = TdarrRecoveryFile & {
  mediaId: number | null; failedRunId: string | null; title: string;
  status: "eligible" | "requested" | "retained" | "converted" | "missing" | "no-video" | "stale-run" | "source-problem" | "blocked";
  reason: string; recoveryStatus: string | null;
  // The dashboard run that never reached an end state (status stale-run only).
  staleRunId?: string | null;
};

export type QualityRetryAttempt = {
  external_run_id: string; source_path: string; source_fingerprint: string; media_id: number | null;
  source_size_bytes: number; source_imported_at: string | null; attempt: number;
  metric: "vmaf" | "xpsnr" | null; cq: number | null; score: number | null; output_percent: number | null; next_cq: number | null;
  status: string; reason: string; created_at: string;
};
type MediaGeneration = { id: number; size_bytes: number; last_imported_at: string | null };
type RecoveryRequest = {
  external_run_id: string; failed_run_id: string; source_path: string; media_id: number | null;
  source_size_bytes: number; source_imported_at: string | null; parent_run_id: string | null;
  attempt: number; source_fingerprint: string | null; status: string; result_run_id: string | null; created_at: string;
};

export function createQualityRetryService(db: DatabaseConnection, quality: QualityControlRepository, passes?: EncoderPassService) {
  db.prepare("UPDATE quality_retry_attempts SET status='indeterminate', reason='Herstart tijdens overdracht; controleer Tdarr voor een nieuwe poging.' WHERE status='dispatching'").run();
  db.prepare("UPDATE quality_recovery_requests SET status='indeterminate' WHERE status='dispatching'").run();
  // Prepared once: the recovery review runs these for every Tdarr error entry.
  const settingsStatement = db.prepare("SELECT enabled, max_attempts FROM quality_retry_settings WHERE id=1");
  const currentMediaStatement = db.prepare("SELECT id, size_bytes, last_imported_at FROM media_items WHERE path=? COLLATE NOCASE ORDER BY updated_at DESC, id DESC LIMIT 1");
  const latestAttemptStatement = db.prepare("SELECT * FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE AND source_fingerprint=? ORDER BY attempt DESC LIMIT 1");
  const activeRecoveryStatement = db.prepare("SELECT * FROM quality_recovery_requests WHERE source_path=? COLLATE NOCASE AND status IN ('dispatching','submitted','indeterminate')");
  const attemptByRunStatement = db.prepare("SELECT * FROM quality_retry_attempts WHERE external_run_id=?");
  const attemptsForPathStatement = db.prepare("SELECT * FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE ORDER BY created_at DESC, attempt DESC");
  const reviewMediaStatement = db.prepare("SELECT id,path,title,size_bytes,last_imported_at,status FROM media_items WHERE path=? COLLATE NOCASE ORDER BY id DESC LIMIT 1");
  const reviewRunStatement = db.prepare("SELECT external_run_id,state,error,preservation_reason,source_size_bytes,source_imported_at,updated_at FROM transcode_runs WHERE source_path=? COLLATE NOCASE ORDER BY created_at DESC,updated_at DESC,external_run_id DESC LIMIT 1");
  const reviewRecoveryStatement = db.prepare("SELECT * FROM quality_recovery_requests WHERE source_path=? COLLATE NOCASE AND (status IN ('pending','dispatching','submitted','indeterminate') OR failed_run_id=?) ORDER BY created_at DESC LIMIT 1");
  const abandonedRunStatement = db.prepare(`SELECT external_run_id,updated_at FROM transcode_runs
      WHERE source_path=? COLLATE NOCASE AND state IN ('queued','processing') AND updated_at < ?
        AND (source_size_bytes IS NULL OR source_size_bytes=?)
        AND (source_imported_at IS NULL OR source_imported_at IS ?)
        AND NOT EXISTS (SELECT 1 FROM transcode_runs active
          WHERE active.source_path=? COLLATE NOCASE AND active.state IN ('queued','processing') AND active.updated_at >= ?
            AND (active.source_size_bytes IS NULL OR active.source_size_bytes=?)
            AND (active.source_imported_at IS NULL OR active.source_imported_at IS ?))
      ORDER BY updated_at,external_run_id LIMIT 1`);
  // The latest handoff for the library item's current file, with whether that file was replaced since (see REPLACED_SINCE_HANDOFF_SQL).
  const lastHandoffStatement = db.prepare(`SELECT q.status,q.failure_reason_code,q.failure_summary,${REPLACED_SINCE_HANDOFF_SQL} AS replaced
    FROM tdarr_queue_items q LEFT JOIN media_items m ON m.id=? WHERE q.source_path=? COLLATE NOCASE ORDER BY q.submitted_at DESC, q.id DESC LIMIT 1`);
  const settings = () => {
    const row = settingsStatement.get() as { enabled: number; max_attempts: number };
    return { enabled: row.enabled === 1, maxAttempts: row.max_attempts };
  };
  const current = (path: string) => currentMediaStatement.get(path) as MediaGeneration | undefined;
  const sourceTiersForPaths = db.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    )
    SELECT qa.path, qa.source_tier FROM json_each(?) requested
    CROSS JOIN latest_scan ls
    CROSS JOIN quality_assessments qa INDEXED BY idx_quality_assessments_scan_path
    WHERE qa.path = requested.value COLLATE NOCASE AND qa.scan_run_id = ls.id
    ORDER BY qa.id
  `);
  const sameGeneration = (row: Pick<QualityRetryAttempt, "media_id" | "source_size_bytes" | "source_imported_at">, media: MediaGeneration | undefined) => Boolean(media && media.id === row.media_id && media.size_bytes === row.source_size_bytes && media.last_imported_at === row.source_imported_at);
  const latest = (path: string, fingerprint: string) => latestAttemptStatement.get(path, fingerprint) as QualityRetryAttempt | undefined;
  const activeRecovery = (path: string) => activeRecoveryStatement.get(path) as RecoveryRequest | undefined;
  const recoveryParent = (request: RecoveryRequest) => request.parent_run_id
    ? attemptByRunStatement.get(request.parent_run_id) as QualityRetryAttempt : undefined;
  const recoveryBudget = (path: string, media: MediaGeneration) => {
    const attempts = (attemptsForPathStatement.all(path) as QualityRetryAttempt[])
      .filter(row => sameGeneration(row, media));
    const parent = attempts[0];
    const attempt = Math.max(parent?.attempt ?? 0, attempts.length) + 1;
    return { parent, attempt, allowed: attempt <= settings().maxAttempts && attempts.length < settings().maxAttempts && parent?.status !== "retained" };
  };
  const reviewRecovery = (files: TdarrRecoveryFile[]): RecoveryReviewItem[] => files.map(file => {
    const media = file.sourcePath ? reviewMediaStatement.get(file.sourcePath) as (MediaGeneration & { path: string; title: string; status: string }) | undefined : undefined;
    const run = media ? reviewRunStatement.get(media.path) as { external_run_id: string; state: string; error: string | null; preservation_reason: PreservationReasonCode | null; source_size_bytes: number | null; source_imported_at: string | null; updated_at: string } | undefined : undefined;
    const row: RecoveryReviewItem = { ...file, mediaId: media?.id ?? null, failedRunId: run?.state === "failed" ? run.external_run_id : null, title: media?.title ?? file.tdarrPath.split("/").at(-1)!, status: "blocked", reason: "Geen gekoppelde actuele mislukte platformtaak; controleer het bestandsdossier.", recoveryStatus: null };
    if (!media) {
      return file.hasVideo === false
        ? { ...row, status: "no-video", reason: "Bevat geen videostream (bijvoorbeeld een los audiobestand); er valt niets om te zetten." }
        : row;
    }
    if (media.status === "av1") return { ...row, status: "converted", reason: "Al omgezet naar AV1; Tdarr toont nog een oude foutmelding." };
    const recovery = reviewRecoveryStatement.get(media.path, row.failedRunId ?? "") as RecoveryRequest | undefined;
    if (recovery) {
      row.recoveryStatus = recovery.status;
      if (sameGeneration(recovery, media) && ["pending", "dispatching", "submitted"].includes(recovery.status)) return { ...row, status: "requested", reason: "Al opnieuw ingepland; wacht op veilige toelating of uitvoering." };
      if (recovery.status === "indeterminate") return { ...row, reason: "Overdracht onzeker; controleer Tdarr voordat je opnieuw aanbiedt." };
    }
    // A dashboard run that stayed queued/processing for a day while Tdarr reports
    // an error never got its end state; it blocks a new attempt until it is closed.
    // A later failure marker can hide an older open run. Admission checks all
    // open runs, so recovery must also inspect them all, for this generation only.
    const cutoff = new Date(Date.now() - ABANDONED_RUN_MS).toISOString();
    const abandoned = abandonedRunStatement
      .get(media.path, cutoff, media.size_bytes, media.last_imported_at,
        media.path, cutoff, media.size_bytes, media.last_imported_at) as { external_run_id: string; updated_at: string } | undefined;
    if (abandoned) {
      return { ...row, status: "stale-run", staleRunId: abandoned.external_run_id,
        reason: `Een eerdere kwaliteitsrun staat sinds ${abandoned.updated_at.slice(0, 10)} op bezig terwijl Tdarr een fout meldt. Afsluiten maakt een nieuwe poging mogelijk.` };
    }
    const budget = recoveryBudget(media.path, media);
    if (run && (run.source_size_bytes != null && run.source_size_bytes !== media.size_bytes
      || run.source_imported_at != null && run.source_imported_at !== media.last_imported_at)) return { ...row, reason: "De bron is gewijzigd sinds deze taak. Controleer de nieuwe bestandsgeneratie." };
    const lastHandoff = lastHandoffStatement
      .get(media.id, media.path) as { status: string; failure_reason_code: string | null; failure_summary: string | null; replaced: number } | undefined;
    if (lastHandoff?.status === "failed" && lastHandoff.replaced !== 1 && (lastHandoff.failure_reason_code === "source-damaged" || lastHandoff.failure_reason_code === "source-irregular")) {
      return { ...row, status: "source-problem", reason: lastHandoff.failure_summary ?? "De bron zelf is het probleem; vervang het bestand." };
    }
    if ((run && isPreservedRun({ ...run, run_state: run.state })) || budget.parent?.status === "retained") return { ...row, status: "retained", reason: "Origineel bewust behouden wegens kwaliteit, grootte of HDR. Bekijk het bestandsdossier." };
    if (recovery) return { ...row, reason: "Deze herstelpoging is afgerond of de bron is gewijzigd; controleer het actuele resultaat." };
    if (!settings().enabled) return { ...row, reason: "Kwaliteit opnieuw proberen is uitgeschakeld in de verwerkingsinstellingen." };
    if (!budget.allowed) return { ...row, reason: "Het maximale aantal kwaliteitspogingen voor deze bron is bereikt." };
    if (media.status !== "non-av1" || !row.failedRunId || !quality.getOperatorRecoveryEligibility(media.id, row.failedRunId)) return { ...row, reason: "Bron, kwaliteitsbeoordeling of taakstatus laat nog geen nieuwe poging toe. Controleer het bestandsdossier." };
    return { ...row, status: "eligible", reason: "Actuele bron goedgekeurd; nieuwe poging met verse kwaliteitsanalyse." };
  });
  // Only the dashboard's own run record changes; Tdarr and the media are untouched.
  const closeAbandonedRun = (runId: string): boolean => {
    const now = new Date().toISOString();
    const detail = "Tdarr beëindigde deze taak zonder eindresultaat; de run is afgesloten zodat een nieuwe poging mogelijk is.";
    return db.prepare(`UPDATE transcode_runs SET state='failed', error=?, failure_code='tdarr-run-abandoned', failure_stage='Tdarr',
        failure_detail=?, failure_retryable=1, completed_at=COALESCE(completed_at, ?), updated_at=?
      WHERE external_run_id=? AND state IN ('queued','processing') AND updated_at < ?`)
      .run(`Tdarr: ${detail}`, detail, now, now, runId, new Date(Date.now() - ABANDONED_RUN_MS).toISOString()).changes === 1;
  };
  const requestRecovery = db.transaction((items: { mediaId: number; failedRunId: string }[]) => items.map(({ mediaId, failedRunId }) => {
    const existing = db.prepare("SELECT * FROM quality_recovery_requests WHERE media_id=? AND failed_run_id=?").get(mediaId, failedRunId) as RecoveryRequest | undefined;
    if (existing) return existing;
    if (!settings().enabled || !quality.getOperatorRecoveryEligibility(mediaId, failedRunId)) throw new Error(`Taak ${mediaId} heeft geen actuele, goedgekeurde mislukte bron.`);
    const source = db.prepare("SELECT path FROM media_items WHERE id=? AND status='non-av1'").get(mediaId) as { path: string } | undefined;
    const media = source && current(source.path);
    if (!source || !media || media.id !== mediaId) throw new Error("Bronidentiteit is gewijzigd");
    // Historical fingerprints may each start at one. Recovery must carry the
    // total generation budget forward, rather than opening another six tries.
    const { parent, attempt, allowed } = recoveryBudget(source.path, media);
    if (!allowed) throw new Error("De begrensde kwaliteitsreeks is uitgeput of bewust behouden");
    const id = `recovery:${randomUUID()}`;
    db.prepare(`INSERT INTO quality_recovery_requests (external_run_id,failed_run_id,source_path,media_id,source_size_bytes,source_imported_at,parent_run_id,attempt,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,'pending',?)`).run(id, failedRunId, source.path, mediaId, media.size_bytes, media.last_imported_at, parent?.external_run_id ?? null, attempt, new Date().toISOString());
    return db.prepare("SELECT * FROM quality_recovery_requests WHERE external_run_id=?").get(id) as RecoveryRequest;
  }));
  // Nothing is wrong with these files: the output was approved but could not take the original's place, or a full disk
  // or a full graphics card ended the job. Only a file's last handoff counts, and only while the library still holds the same original.
  // The CROSS JOINs keep those few runs as the outer loop; the planner would walk every failed run (200 ms per tick).
  const failedReplacements = db.prepare(`
    WITH failed AS MATERIALIZED (
      SELECT external_run_id, ${MAX_AUTOMATIC_REPLACEMENTS} AS max_attempts FROM transcode_runs
      WHERE state = 'failed' AND failure_code = 'replacement-failed' AND failure_retryable = 1
      UNION
      SELECT (SELECT latest.external_run_id FROM transcode_runs latest WHERE latest.source_path = q.source_path COLLATE NOCASE
        ORDER BY latest.created_at DESC, latest.updated_at DESC, latest.external_run_id DESC LIMIT 1),
        CASE q.failure_reason_code WHEN 'gpu-memory' THEN ${MAX_AUTOMATIC_GPU_ATTEMPTS} ELSE ${MAX_AUTOMATIC_REPLACEMENTS} END
      FROM tdarr_queue_items q
      WHERE q.status = 'failed' AND (q.failure_reason_code = 'storage-full' OR (q.failure_reason_code = 'gpu-memory' AND q.last_checked_at <= ?))
        AND NOT EXISTS (SELECT 1 FROM tdarr_queue_items later WHERE later.source_path = q.source_path COLLATE NOCASE
          AND (later.submitted_at > q.submitted_at OR (later.submitted_at = q.submitted_at AND later.id > q.id)))
    )
    SELECT m.id AS mediaId, m.path, tr.external_run_id AS failedRunId
    FROM failed CROSS JOIN transcode_runs tr ON tr.external_run_id = failed.external_run_id
    CROSS JOIN media_items m ON m.path = tr.source_path COLLATE NOCASE
    WHERE tr.state = 'failed' AND m.status = 'non-av1' AND m.size_bytes = tr.source_size_bytes
      AND (tr.source_imported_at IS NULL OR tr.source_imported_at = m.last_imported_at)
      AND NOT EXISTS (SELECT 1 FROM quality_recovery_requests r WHERE r.failed_run_id = tr.external_run_id)
      AND (SELECT COUNT(*) FROM quality_recovery_requests r WHERE r.source_path = m.path COLLATE NOCASE
        AND r.source_size_bytes = m.size_bytes AND r.source_imported_at IS m.last_imported_at) < failed.max_attempts
    ORDER BY tr.updated_at, m.id DESC`);
  /** Puts them back in the ordinary recovery queue, where every admission gate still applies. Returns how many. */
  const offerFailedReplacements = (): number => {
    if (!settings().enabled) return 0;
    let offered = 0;
    for (const { mediaId, path, failedRunId } of failedReplacements.all(new Date(Date.now() - GPU_MEMORY_WAIT_MS).toISOString()) as { mediaId: number; path: string; failedRunId: string }[]) {
      const media = current(path);
      if (!media || media.id !== mediaId || activeRecovery(path) || !recoveryBudget(path, media).allowed
        || !quality.getOperatorRecoveryEligibility(mediaId, failedRunId)) continue;
      requestRecovery([{ mediaId, failedRunId }]);
      offered += 1;
    }
    return offered;
  };
  const canReassessHdr = (row: QualityRetryAttempt) => row.status === "retained" && row.attempt === 1
    && Boolean(db.prepare("SELECT 1 FROM transcode_runs WHERE external_run_id=? AND preservation_reason='dynamic-hdr-protected'").get(row.external_run_id));
  const canReassessSearch = (row: QualityRetryAttempt) => {
    if (row.status !== "retained" || row.attempt >= settings().maxAttempts) return false;
    const run = db.prepare("SELECT preservation_reason, preservation_evidence_json FROM transcode_runs WHERE external_run_id=?")
      .get(row.external_run_id) as { preservation_reason: string | null; preservation_evidence_json: string | null } | undefined;
    const evidence = parsePreservationEvidence(run?.preservation_evidence_json ?? null);
    if (run?.preservation_reason !== "quality-size-tradeoff" || !evidence || evidence.quality !== "exact"
      || evidence.decision === "actual-output-size-limit" || evidence.outputSourcePercent != null || evidence.outputSizeBytes != null
      || !["vmaf", "xpsnr"].includes(evidence.metric ?? "") || !Array.isArray(evidence.observations)
      || evidence.observations.length === 0 || !(typeof evidence.cqMin === "number" && Number.isFinite(evidence.cqMin) && evidence.cqMin >= 24
        || evidence.maximumSourcePercent === 85)) return false;
    // Only one old-search reassessment per source generation. A stale node must
    // not obtain another exception by reporting the old bounds again.
    return !db.prepare(`SELECT 1 FROM quality_retry_attempts q JOIN transcode_runs t ON t.external_run_id=q.external_run_id
      WHERE q.source_path=? COLLATE NOCASE AND q.source_fingerprint=? AND q.attempt<?
        AND t.preservation_reason='quality-size-tradeoff'`).get(row.source_path, row.source_fingerprint, row.attempt);
  };
  const canReassess = (row: QualityRetryAttempt) => row.attempt < settings().maxAttempts && (canReassessHdr(row) || canReassessSearch(row));
  const canReconcileIndeterminate = (row: QualityRetryAttempt, cq: number | null | undefined) => row.status === "indeterminate"
    && row.next_cq != null && cq === row.next_cq;
  const record = db.transaction((input: TranscodeResultInput) => {
    const retry = input.qualityRetry;
    const comparison = input.comparisons?.length === 1 ? input.comparisons[0] : null;
    const media = current(input.sourcePath);
    const recovery = retry && activeRecovery(input.sourcePath);
    const validRecovery = Boolean(recovery && sameGeneration(recovery, media) && input.sourceSizeBytes === recovery.source_size_bytes
      && recovery.source_fingerprint === retry?.sourceFingerprint && recovery.attempt === retry.attempt && recovery.parent_run_id === retry.parentRunId);
    if (recovery && !validRecovery) throw new Error("Result does not match the admitted operator recovery plan");
    // Old reporters and historical failures never become retry candidates.
    if (retry && comparison && media && input.sourceSizeBytes === media.size_bytes && input.cq != null && input.outputSizeBytes != null) {
      const duplicate = db.prepare("SELECT 1 FROM quality_retry_attempts WHERE external_run_id=?").get(input.externalRunId);
      if (!duplicate) {
        const previous = validRecovery ? recoveryParent(recovery!) : latest(input.sourcePath, retry.sourceFingerprint);
        const validChain = !previous ? retry.attempt === 1 && retry.parentRunId === null
          : sameGeneration(previous, media) && previous.external_run_id === retry.parentRunId && retry.attempt === previous.attempt + 1
            && (((["submitted", "dispatching"].includes(previous.status) || canReconcileIndeterminate(previous, input.cq))
              && input.cq === previous.next_cq) || canReassess(previous));
        if (!validRecovery && !validChain) throw new Error("Quality retry attempt does not match its recorded source generation and CQ plan");
        const validation = input.validation;
        const older = previous ? db.prepare("SELECT score FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE AND source_fingerprint=? AND attempt=?").get(input.sourcePath, retry.sourceFingerprint, previous.attempt - 1) as { score: number | null } | undefined : undefined;
        const stagnantAttempts = previous?.score != null && comparison.meanScore <= previous.score
          ? (older?.score != null && previous.score <= older.score ? 2 : 1) : 0;
        const decision = decideQualityRetry({ metric: comparison.metric, score: comparison.meanScore, cq: input.cq,
          outputPercent: 100 * input.outputSizeBytes / media.size_bytes, attempt: retry.attempt,
          stagnantAttempts,
          validationPassed: Boolean(validation?.hdrMetadataPassed && validation.audioPassed && validation.subtitlesPassed && validation.containerPassed
            && input.outputCodec === "av1" && comparison.threshold === (comparison.metric === "vmaf" ? 95 : 41)
            && comparison.evidenceScope === "sampled-aggregate" && comparison.sampleCount === 5),
        }, settings().maxAttempts);
        if (previous) db.prepare("UPDATE quality_retry_attempts SET status='finished' WHERE external_run_id=?").run(previous.external_run_id);
        db.prepare(`INSERT INTO quality_retry_attempts VALUES (@run, @path, @fingerprint, @media, @size, @imported,
          @attempt, @metric, @cq, @score, @percent, @next, @status, @reason, @created)`).run({
          run: input.externalRunId, path: input.sourcePath, fingerprint: retry.sourceFingerprint, media: media.id,
          size: media.size_bytes, imported: media.last_imported_at, attempt: retry.attempt, metric: comparison.metric,
          cq: input.cq, score: comparison.meanScore, percent: 100 * input.outputSizeBytes / media.size_bytes,
          next: decision.nextCq, status: decision.status, reason: decision.reason, created: new Date().toISOString(),
        });
      }
      const recorded = db.prepare("SELECT * FROM quality_retry_attempts WHERE external_run_id=?").get(input.externalRunId) as QualityRetryAttempt;
      if (input.state === "failed") {
        input = { ...input, failureRetryable: recorded.status === "pending", failureDetail: `${input.failureDetail ?? ""}; ${recorded.reason}` };
        if (recorded.status === "retained") {
          const qualityLimit = recorded.score != null && recorded.score < (recorded.metric === "xpsnr" ? 41 : 95)
            && recorded.output_percent != null && recorded.output_percent < 100;
          input = { ...input, preservationReason: "quality-size-tradeoff",
            preservationDetail: recorded.reason, error: `Bewust behouden: ${recorded.reason}`,
            failureCode: qualityLimit ? "quality-limit-exhausted" : input.failureCode };
        }
      }
    } else if (retry && media && (input.state === "failed" || input.state === "completed")) {
      // A size/HDR preservation or a technical failure during a retry is terminal.
      const previous = validRecovery ? recoveryParent(recovery!) : latest(input.sourcePath, retry.sourceFingerprint);
      const duplicate = db.prepare("SELECT 1 FROM quality_retry_attempts WHERE external_run_id=?").get(input.externalRunId);
      const matchesPrevious = Boolean(previous && sameGeneration(previous, media)
        && previous.external_run_id === retry.parentRunId && retry.attempt === previous.attempt + 1);
      if (!validRecovery && !duplicate && previous?.status === "indeterminate" && matchesPrevious && !canReconcileIndeterminate(previous, input.cq)) {
        throw new Error("Quality retry attempt does not match its recorded source generation and CQ plan");
      }
      if (!duplicate && (validRecovery || (!previous ? retry.attempt === 1 && retry.parentRunId === null : matchesPrevious
        && (["submitted", "dispatching"].includes(previous.status) || canReconcileIndeterminate(previous, input.cq) || canReassess(previous))))) {
        if (previous) db.prepare("UPDATE quality_retry_attempts SET status='finished' WHERE external_run_id=?").run(previous.external_run_id);
        db.prepare(`INSERT INTO quality_retry_attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?)`).run(
          input.externalRunId, input.sourcePath, retry.sourceFingerprint, media.id, media.size_bytes, media.last_imported_at, retry.attempt,
          input.preservationEvidence?.metric ?? null, input.cq ?? previous?.next_cq ?? null,
          input.preservationEvidence?.outputSourcePercent ?? null, input.preservationReason ? "retained" : "review",
          input.preservationDetail ?? input.error ?? "Poging beëindigd; controleer het taakresultaat.", new Date().toISOString());
      }
    }
    const result = quality.recordTranscodeResult(input);
    if (validRecovery && db.prepare("SELECT 1 FROM quality_retry_attempts WHERE external_run_id=?").get(input.externalRunId)) {
      db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id=? WHERE external_run_id=?").run(input.externalRunId, recovery!.external_run_id);
    }
    return result;
  });
  return {
    settings,
    saveSettings(next: { enabled: boolean; maxAttempts: number }) {
      db.prepare("UPDATE quality_retry_settings SET enabled=?, max_attempts=? WHERE id=1").run(next.enabled ? 1 : 0, next.maxAttempts);
      return settings();
    },
    list: () => db.prepare("SELECT * FROM quality_retry_attempts ORDER BY created_at DESC, attempt DESC LIMIT 100").all() as QualityRetryAttempt[],
    requestRecovery,
    offerFailedReplacements,
    reviewRecovery,
    closeAbandonedRun,
    recoverySummary: () => Object.fromEntries((db.prepare("SELECT status,COUNT(*) AS count FROM quality_recovery_requests GROUP BY status").all() as { status: string; count: number }[]).map(row => [row.status, row.count])),
    recoveries: () => db.prepare("SELECT * FROM quality_recovery_requests ORDER BY created_at DESC LIMIT 500").all() as RecoveryRequest[],
    record,
    operatorReassessment(mediaId: number): QualityRetryAttempt | null {
      if (!settings().enabled) return null;
      const row = db.prepare("SELECT * FROM quality_retry_attempts WHERE media_id=? ORDER BY created_at DESC, attempt DESC LIMIT 1")
        .get(mediaId) as QualityRetryAttempt | undefined;
      if (!row || !sameGeneration(row, current(row.source_path)) || !canReassess(row)
        || !quality.getOperatorReassessmentEligibility(mediaId, row.external_run_id)) return null;
      return row;
    },
    candidates(options: { readOnly?: boolean } = {}) {
      // A planned second pass for a kept source travels the same admission route.
      const passCandidates = (passes?.candidates(options) ?? []).map((pass): QualityRetryAttempt & { media_id: number; encoderPass?: string; encoderPassPriority?: boolean; handoffKey?: string } => ({
        external_run_id: pass.external_run_id, source_path: pass.source_path, source_fingerprint: "", media_id: pass.media_id,
        source_size_bytes: 0, source_imported_at: null, attempt: 0, metric: null, cq: null, score: null, output_percent: null, next_cq: null,
        status: "pending", reason: pass.encoderPass === "svt-av1" ? "Tweede pass: SVT-AV1 (CPU)" : "Tweede pass: GPU-meting zonder groottegrens",
        created_at: "", encoderPass: pass.encoderPass, encoderPassPriority: pass.priority, handoffKey: pass.handoffKey,
      }));
      if (!settings().enabled) return passCandidates.map(row => ({ ...row, sourceTier: "" }));
      const staleRecoveries = new Set<string>();
      const requests = db.prepare("SELECT * FROM quality_recovery_requests WHERE status='pending' ORDER BY created_at").all() as RecoveryRequest[];
      const recoveryCandidates = requests.filter((row): row is RecoveryRequest & { media_id: number } => {
        if (!sameGeneration(row, current(row.source_path))) {
          staleRecoveries.add(row.external_run_id);
          if (!options.readOnly) db.prepare("UPDATE quality_recovery_requests SET status='superseded' WHERE external_run_id=?").run(row.external_run_id);
          return false;
        }
        return row.media_id !== null && row.attempt <= settings().maxAttempts && quality.getOperatorRecoveryEligibility(row.media_id, row.failed_run_id);
      }).map(row => ({ ...row, recovery: true, source_fingerprint: row.source_fingerprint ?? "", attempt: row.attempt - 1,
        metric: null, cq: null, score: null, output_percent: null, next_cq: null, reason: "Opnieuw aangeboden met verse kwaliteitsanalyse" }));
      const recoveryPaths = new Set((db.prepare("SELECT external_run_id,source_path FROM quality_recovery_requests WHERE status IN ('pending','dispatching','submitted','indeterminate')").all() as { external_run_id: string; source_path: string }[])
        .filter(row => !staleRecoveries.has(row.external_run_id)).map(row => row.source_path.toLowerCase()));
      const rows = db.prepare("SELECT * FROM quality_retry_attempts WHERE status='pending' ORDER BY created_at").all() as QualityRetryAttempt[];
      const passPaths = new Set([...passCandidates.map(row => row.source_path.toLowerCase()), ...(passes?.activePaths() ?? [])]);
      const candidates = [...passCandidates, ...recoveryCandidates.filter(row => !passPaths.has(row.source_path.toLowerCase())), ...rows.filter((row): row is QualityRetryAttempt & { media_id: number } => {
        if (!sameGeneration(row, current(row.source_path))) {
          if (!options.readOnly) db.prepare("UPDATE quality_retry_attempts SET status='superseded', reason='Bronbestand vervangen; deze poging vervalt.' WHERE external_run_id=?").run(row.external_run_id);
          return false;
        }
        return !recoveryPaths.has(row.source_path.toLowerCase()) && !passPaths.has(row.source_path.toLowerCase()) && row.media_id !== null && row.attempt < settings().maxAttempts && quality.getQualityRetryEligibility(row.media_id);
      })];
      // Rank the complete eligible retry pool, using the same completed-scan
      // source evidence as fresh media. Native probing and admission stay bounded.
      const sourceTiers = new Map<string, string>();
      const paths = Array.from(new Set(candidates.map(row => row.source_path)));
      for (let offset = 0; offset < paths.length; offset += 50) {
        const rows = sourceTiersForPaths.all(JSON.stringify(paths.slice(offset, offset + 50))) as { path: string; source_tier: string }[];
        for (const row of rows) sourceTiers.set(row.path.toLowerCase(), row.source_tier);
      }
      return candidates.map(row => ({ ...row, sourceTier: sourceTiers.get(row.source_path.toLowerCase()) ?? "" }));
    },
    dispatch(runId: string) {
      if (passes?.isPass(runId)) return passes.dispatch(runId);
      if (runId.startsWith("recovery:")) return db.prepare("UPDATE quality_recovery_requests SET status='dispatching' WHERE external_run_id=? AND status='pending'").run(runId).changes === 1;
      return db.prepare("UPDATE quality_retry_attempts SET status='dispatching' WHERE external_run_id=? AND status='pending'").run(runId).changes === 1;
    },
    releaseDispatch(runId: string) {
      if (passes?.isPass(runId)) return passes.releaseDispatch(runId);
      if (runId.startsWith("recovery:")) return db.prepare("UPDATE quality_recovery_requests SET status='pending' WHERE external_run_id=? AND status='dispatching'").run(runId).changes === 1;
      return db.prepare("UPDATE quality_retry_attempts SET status='pending' WHERE external_run_id=? AND status='dispatching'").run(runId).changes === 1;
    },
    delivery(runId: string, status: "submitted" | "indeterminate") {
      if (passes?.isPass(runId)) { passes.delivery(runId, status); return; }
      if (runId.startsWith("recovery:")) { db.prepare("UPDATE quality_recovery_requests SET status=? WHERE external_run_id=? AND status='dispatching'").run(status, runId); return; }
      db.prepare("UPDATE quality_retry_attempts SET status=? WHERE external_run_id=? AND status='dispatching'").run(status, runId);
    },
    plan(path: string, fingerprint: string, size: number, admissionEnabled: boolean, reanalysisPolicy?: string) {
      const pass = passes?.planFor(path, size);
      if (pass) {
        if (!admissionEnabled) throw new Error("Encoder pass is paused");
        return pass;
      }
      const recovery = activeRecovery(path);
      if (recovery) {
        if (!settings().enabled || !admissionEnabled || !["submitted", "dispatching"].includes(recovery.status)
          || !sameGeneration(recovery, current(path)) || size !== recovery.source_size_bytes || recovery.attempt > settings().maxAttempts
          || recovery.source_fingerprint && recovery.source_fingerprint !== fingerprint) throw new Error("Operator recovery is paused, changed or has uncertain delivery");
        db.prepare("UPDATE quality_recovery_requests SET source_fingerprint=? WHERE external_run_id=? AND source_fingerprint IS NULL").run(fingerprint, recovery.external_run_id);
        return recovery.attempt === 1 ? { attempt: 1, parentRunId: null, cq: null }
          : { attempt: recovery.attempt, parentRunId: recovery.parent_run_id, cq: null, reanalysis: true };
      }
      const row = latest(path, fingerprint);
      if (!row) {
        const dispatched = db.prepare("SELECT * FROM quality_retry_attempts WHERE source_path=? COLLATE NOCASE AND status IN ('dispatching','submitted','indeterminate') LIMIT 1").get(path);
        if (dispatched) throw new Error("Dispatched retry fingerprint does not match the source");
        return { attempt: 1, parentRunId: null, cq: null };
      }
      if (!sameGeneration(row, current(path)) || row.source_size_bytes !== size) throw new Error("Source generation changed; a fresh assessment is required");
      // Versioned operator-triggered reassessment after a known HDR/search correction.
      // This read-only plan never queues retained media or erases its earlier evidence.
      if (settings().enabled && admissionEnabled && row.attempt < settings().maxAttempts
        && (reanalysisPolicy === "bluray-hdr10-2026.19" && canReassessHdr(row)
          || reanalysisPolicy === "quality-search-2026.22" && canReassess(row))) {
        return { attempt: row.attempt + 1, parentRunId: row.external_run_id, cq: null, reanalysis: true };
      }
      if (!settings().enabled || !admissionEnabled || !["submitted", "dispatching"].includes(row.status)
        || row.attempt >= settings().maxAttempts || row.next_cq == null) throw new Error("Quality retry is paused, terminal or has not been admitted");
      return { attempt: row.attempt + 1, parentRunId: row.external_run_id, cq: row.next_cq };
    },
  };
}
export type QualityRetryService = ReturnType<typeof createQualityRetryService>;
